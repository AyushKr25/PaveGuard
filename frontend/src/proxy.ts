import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { roleAtLeast, type Role } from '@/lib/roles';
import { buildContentSecurityPolicy, generateNonce } from '@/lib/csp';
import { checkApiRequest } from '@/lib/api-request';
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

export async function proxy(request: NextRequest) {
  const nonce = generateNonce();
  const csp = buildContentSecurityPolicy({ nonce });
  const pathname = request.nextUrl.pathname;

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  let response = withCsp(NextResponse.next({ request: { headers: requestHeaders } }), csp);

  if (pathname.startsWith('/api/')) {
    const denied = checkApiRequest(request);
    return denied ? withCsp(denied, csp) : response;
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
        requestHeaders.set('cookie', request.cookies.toString());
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

  // Use the same live session and role check as the database policies.
  const requiredRole: Role | null = pathname.startsWith('/admin')
    ? 'ADMIN'
    : pathname.startsWith('/manager') ? 'MANAGER' : null;

  if (user && requiredRole) {
    const { data: role, error } = await supabase.rpc('current_user_role');
    if (error || !roleAtLeast(role, requiredRole)) {
      const forbiddenUrl = new URL('/dashboard', request.url);
      forbiddenUrl.searchParams.set('error', 'forbidden');
      return withCsp(NextResponse.redirect(forbiddenUrl), csp);
    }
  }

  return response;
}

export const config = {
  // AI requests run checkApiRequest directly in the handler. Skipping the
  // Next.js proxy for uploads lets us stream them without a second body buffer.
  matcher: ['/((?!api/ai/|_next/static|_next/image|favicon.ico|icon.svg|robots.txt|sitemap.xml).*)'],
};
