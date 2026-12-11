import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { roleAtLeast, type Role } from '@/lib/roles';

// Deny-by-default page protection. Every matched page requires a verified
// Supabase session except the explicit public paths below. API routes are
// excluded: they authenticate themselves (session cookie or Bearer token)
// and return JSON 401/403 rather than redirects.
const PUBLIC_PATHS = new Set(['/']);

function isPublic(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname) || pathname.startsWith('/auth/');
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Missing server configuration must fail closed, never open.
  if (!supabaseUrl || !supabaseAnonKey) {
    if (isPublic(request.nextUrl.pathname)) return response;
    return NextResponse.redirect(new URL('/auth/login?error=configuration', request.url));
  }

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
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

  if (!user && !isPublic(request.nextUrl.pathname)) {
    const loginUrl = new URL('/auth/login', request.url);
    loginUrl.searchParams.set('next', request.nextUrl.pathname);
    const redirectResponse = NextResponse.redirect(loginUrl);
    // Preserve any session-cookie cleanup generated above.
    response.cookies.getAll().forEach((cookie) => {
      redirectResponse.cookies.set(cookie.name, cookie.value, cookie);
    });
    return redirectResponse;
  }

  // Administrative page authorization is also enforced server-side. The
  // profile is read through RLS using the verified user's own session.
  const pathname = request.nextUrl.pathname;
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
      return NextResponse.redirect(forbiddenUrl);
    }
  }

  return response;
}

export const config = {
  // Deny by default for pages. Static files, APIs and auth pages are public
  // or enforce their own authentication.
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\.[\\w]+$).*)'],
};
