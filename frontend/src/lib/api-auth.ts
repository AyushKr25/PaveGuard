import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { createServiceSupabaseClient } from '@/lib/supabase-server';
import { isRole, roleAtLeast, type Role } from '@/lib/roles';

// Shared server-side guard for management API routes. Verifies the Bearer
// token, loads the caller's profile role, and enforces the minimum role.
// Return the server client to handlers only after verifying the caller's role.

type ServiceClient = ReturnType<typeof createServiceSupabaseClient>;

export type AuthSuccess = { supabase: ServiceClient; userId: string; sessionId: string; role: Role };
export type AuthResult = AuthSuccess | { error: NextResponse };

export async function requireRole(request: NextRequest, minimum: Role): Promise<AuthResult> {
  const token = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }

  const supabase = createServiceSupabaseClient();
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }

  // Only inspect the session claim after Auth has verified this exact token.
  // The database binds it to the verified user and checks it is still active.
  let sessionId: unknown;
  try {
    sessionId = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).session_id;
  } catch {
    sessionId = null;
  }
  if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(sessionId)) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }
  const { data: role, error: roleError } = await supabase.rpc('management_role', {
    actor_id: user.id,
    actor_session: sessionId,
  });
  if (roleError || !isRole(role) || !roleAtLeast(role, minimum)) {
    return {
      error: NextResponse.json(
        { error: 'Forbidden', detail: `Requires ${minimum} role or higher.` },
        { status: 403 },
      ),
    };
  }

  return { supabase, userId: user.id, sessionId, role };
}

export function isAuthError(result: AuthResult): result is { error: NextResponse } {
  return 'error' in result;
}
