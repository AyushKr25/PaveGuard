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

  // Never demote the last remaining ADMIN.
  const { data: target } = await auth.supabase
    .from('profiles').select('role').eq('id', userId).single();
  if (!target) return NextResponse.json({ error: 'User not found' }, { status: 404 });
  if (target.role === 'ADMIN' && role !== 'ADMIN') {
    const { count } = await auth.supabase
      .from('profiles').select('*', { count: 'exact', head: true }).eq('role', 'ADMIN');
    if ((count ?? 0) <= 1) {
      return NextResponse.json({ error: 'Cannot demote the last ADMIN account.' }, { status: 400 });
    }
  }

  const { data, error } = await auth.supabase
    .from('profiles')
    .update({ role })
    .eq('id', userId)
    .select('id, email, full_name, role, created_at')
    .single();

  if (error) return serverErrorResponse('update user role', error);

  // Privilege changes invalidate the target's sessions: a USER who was just
  // granted MANAGER must re-authenticate, and a demoted account loses any
  // long-lived refresh tokens it still holds. The admin SDK only signs out a
  // JWT, so the service-role RPC revokes every session for the user id.
  const { error: revokeError } = await auth.supabase.rpc('revoke_user_sessions', {
    target_user_id: userId,
  });
  if (revokeError) {
    console.error('Failed to revoke sessions after role change');
  }

  return NextResponse.json({ user: data });
}
