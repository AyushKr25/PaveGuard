import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isAuthError, requireRole } from '@/lib/api-auth';

const MODERATION_STATUSES = ['active', 'verified', 'flagged', 'archived'] as const;

// MANAGER-or-ADMIN: read all users' detections and moderate them
// (verify / flag / archive / reactivate).
export async function GET(request: NextRequest) {
  const auth = await requireRole(request, 'MANAGER');
  if (isAuthError(auth)) return auth.error;

  const statusParam = request.nextUrl.searchParams.get('status');
  const status = MODERATION_STATUSES.find((s) => s === statusParam);
  let query = auth.supabase
    .from('detections')
    .select('id, user_id, severity_level, confidence, source, detection_type, status, latitude, longitude, created_at')
    .order('created_at', { ascending: false })
    .limit(50);
  if (status) {
    query = query.eq('status', status);
  }

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ detections: data || [] });
}

export async function PATCH(request: NextRequest) {
  const auth = await requireRole(request, 'MANAGER');
  if (isAuthError(auth)) return auth.error;

  const body = await request.json().catch(() => null);
  const { id, status } = body || {};
  if (!id || !(MODERATION_STATUSES as readonly string[]).includes(status)) {
    return NextResponse.json(
      { error: `id and a valid status (${MODERATION_STATUSES.join('|')}) are required` },
      { status: 400 },
    );
  }

  const { data, error } = await auth.supabase
    .from('detections')
    .update({ status })
    .eq('id', id)
    .select('id, status')
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ detection: data });
}
