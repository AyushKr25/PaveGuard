import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { roleAtLeast, type Role } from '@/lib/roles';
import { buildContentSecurityPolicy, generateNonce } from '@/lib/csp';
import { checkRequestOrigin } from '@/lib/request-origin';
import { apiRateLimitRule, checkRateLimit, clientRateLimitKey } from '@/lib/rate-limit';
import { supabaseCookieOptions } from '@/lib/cookie-options';

// Deny-by-default page protection. Every matched page requires a verified
// Supabase session except the explicit public paths below. API routes
// authenticate themselves and receive a cross-origin check here instead of a
// login redirect.
const PUBLIC_PATHS = new Set(['/']);

function isPublic(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname) || pathname.startsWith('/auth/');
}

function withCsp(response: NextResponse, csp: string): NextResponse {
  response.headers.set('Content-Security-Policy', csp);
  // Every middleware-produced response is per-user and dynamically rendered;
  // never let a shared cache store it (cache-poisoning defence, check 30).
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export async function middleware(request: NextRequest) {
  const nonce = generateNonce();
  const csp = buildContentSecurityPolicy({ nonce });
  const pathname = request.nextUrl.pathname;

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);

  let response = withCsp(NextResponse.next({ request: { headers: requestHeaders } }), csp);

  // State-changing API requests must be same-origin. This covers every route
  // handler, including new ones, and runs before authentication so forged
  // requests cannot trigger cookie-authenticated side effects.
  if (pathname.startsWith('/api/')) {
    const originCheck = checkRequestOrigin({
      method: request.method,
      origin: request.headers.get('origin'),
      referer: request.headers.get('referer'),
      secFetchSite: request.headers.get('sec-fetch-site'),
      requestOrigin: request.nextUrl.origin,
    });
    if (!originCheck.allowed) {
      return withCsp(
        NextResponse.json({ error: 'Cross-origin request blocked' }, { status: 403 }),
        csp,
      );
    }

    const rule = apiRateLimitRule(request.method, pathname);
    const limit = checkRateLimit(`${rule.bucket}:${clientRateLimitKey(request)}`, {
      limit: rule.limit,
      windowMs: rule.windowMs,
    });
    if (!limit.allowed) {
      const response = NextResponse.json(
        { error: 'Too many requests. Try again shortly.' },
        {
          status: 429,
          headers: {
            'Retry-After': String(limit.retryAfterSeconds),
            'X-RateLimit-Limit': String(limit.limit),
            'X-RateLimit-Remaining': '0',
          },
        },
      );
      return withCsp(response, csp);
    }
    return response;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Missing server configuration must fail closed, never open.
  if (!supabaseUrl || !supabaseAnonKey) {
    if (isPublic(pathname)) return response;
    return withCsp(
      NextResponse.redirect(new URL('/auth/login?error=configuration', request.url)),
      csp,
    );
  }

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookieOptions: supabaseCookieOptions(),
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = withCsp(NextResponse.next({ request: { headers: requestHeaders } }), csp);
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
      },
    },
  });

  // getUser() verifies the token with Supabase Auth; it does not trust an
  // unverified cookie payload.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user && !isPublic(pathname)) {
    const loginUrl = new URL('/auth/login', request.url);
    loginUrl.searchParams.set('next', pathname);
    const redirectResponse = withCsp(NextResponse.redirect(loginUrl), csp);
    // Preserve any session-cookie cleanup generated above.
    response.cookies.getAll().forEach((cookie) => {
      redirectResponse.cookies.set(cookie.name, cookie.value, cookie);
    });
    return redirectResponse;
  }

  // Administrative page authorization is also enforced server-side. The
  // profile is read through RLS using the verified user's own session.
  const requiredRole: Role | null = pathname.startsWith('/admin')
    ? 'ADMIN'
    : pathname.startsWith('/manager')
      ? 'MANAGER'
      : null;

  if (user && requiredRole) {
    const { data: profile, error } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();

    if (error || !roleAtLeast(profile?.role, requiredRole)) {
      const forbiddenUrl = new URL('/dashboard', request.url);
      forbiddenUrl.searchParams.set('error', 'forbidden');
      return withCsp(NextResponse.redirect(forbiddenUrl), csp);
    }
  }

  return response;
}

export const config = {
  // Deny by default for pages. Static files and auth pages are public or
  // enforce their own authentication. API routes are matched so the
  // cross-origin state-change check runs before every handler.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\.[\\w]+$).*)'],
};
