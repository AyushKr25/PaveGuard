// Shared Supabase cookie attributes (Security check 22).
//
// - SameSite=Lax keeps cookie-authenticated navigation safe and blocks most
//   CSRF preconditions (route handlers additionally reject cross-origin state
//   changes).
// - Secure is enforced in production over HTTPS.
// - httpOnly must remain false: the browser Supabase client owns token
//   refresh through these cookies. Tokens are never duplicated into
//   localStorage, CSP blocks third-party script, and CSRF is handled server-side.

import type { CookieOptions } from '@supabase/ssr';

export function supabaseCookieOptions(): CookieOptions {
  return {
    path: '/',
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    httpOnly: false,
  };
}
