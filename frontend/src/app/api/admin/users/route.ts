import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isAuthError, requireRole } from '@/lib/api-auth';
import { serverErrorResponse } from '@/lib/api-errors';
import { adminRoleUpdateSchema, parse } from '@/lib/validation';

// ADMIN-only user directory + role management.
export async function GET(request: NextRequest) {
  const auth = await requireRole(request, 'ADMIN');
  if (isAuthError(auth)) return auth.error;

  const { data, error } = await auth.supabase
    .from('profiles')
    .select('id, email, full_name, role, created_at')
    .order('created_at', { ascending: false })
    .limit(200);

  if (error) return serverErrorResponse('list users', error);
  return NextResponse.json({ users: data || [] });
}

export async function PATCH(request: NextRequest) {
  const auth = await requireRole(request, 'ADMIN');
  if (isAuthError(auth)) return auth.error;

  const body = await request.json().catch(() => null);
  const parsed = parse(adminRoleUpdateSchema, body);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: 'userId (UUID) and a valid role (USER|MANAGER|ADMIN) are required' },
      { status: 400 },
    );
  }
  const { userId, role } = parsed.data;
  if (userId === auth.userId) {
    return NextResponse.json({ error: 'You cannot change your own role (lockout protection).' }, { status: 400 });
  }

  // The database locks both accounts and revokes the target's sessions in
  // the same transaction. Any failure rolls back the role assignment.
  const { data, error } = await auth.supabase.rpc('change_user_role', {
    actor_id: auth.userId,
    actor_session: auth.sessionId,
    target_user_id: userId,
    new_role: role,
  });
  if (error?.code === '42501') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  if (error?.code === 'P0002') return NextResponse.json({ error: 'User not found' }, { status: 404 });
  if (error) return serverErrorResponse('update user role', error);
  return NextResponse.json({ user: data });
}
