import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase-server';
import { safeRedirectPath } from '@/lib/safe-redirect';

// Exchanges the Supabase auth code (from confirmation / recovery links)
// for a session, then redirects the user.
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  // Never trust `next` for an off-site redirect (open-redirect / phishing).
  const next = safeRedirectPath(searchParams.get('next'));

  if (code) {
    const supabase = createServerSupabaseClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  return NextResponse.redirect(`${origin}/auth/login?error=auth_callback_failed`);
}
