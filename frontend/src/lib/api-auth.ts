import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { createServiceSupabaseClient } from '@/lib/supabase-server';
import { roleAtLeast, type Role } from '@/lib/roles';

// Shared server-side guard for management API routes. Verifies the Bearer
// token, loads the caller's profile role, and enforces the minimum role.
// The service client is only used AFTER the caller's own role is checked,
// mirroring what RLS would enforce (is_admin / is_manager_or_admin).

type ServiceClient = ReturnType<typeof createServiceSupabaseClient>;

export type AuthSuccess = { supabase: ServiceClient; userId: string; role: Role };
export type AuthResult = AuthSuccess | { error: NextResponse };

export async function requireRole(request: NextRequest, minimum: Role): Promise<AuthResult> {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }

  const supabase = createServiceSupabaseClient();
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (!roleAtLeast(profile?.role, minimum)) {
    return {
      error: NextResponse.json(
        { error: 'Forbidden', detail: `Requires ${minimum} role or higher.` },
        { status: 403 },
      ),
    };
  }

  return { supabase, userId: user.id, role: (profile?.role ?? 'USER') as Role };
}

export function isAuthError(result: AuthResult): result is { error: NextResponse } {
  return 'error' in result;
}
