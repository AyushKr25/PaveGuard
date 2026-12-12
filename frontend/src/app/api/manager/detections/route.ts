import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isAuthError, requireRole } from '@/lib/api-auth';
import { serverErrorResponse } from '@/lib/api-errors';
import { detectionListQuerySchema, moderationUpdateSchema, parse } from '@/lib/validation';

// MANAGER-or-ADMIN: read all users' detections and moderate them
// (verify / flag / archive / reactivate).
export async function GET(request: NextRequest) {
  const auth = await requireRole(request, 'MANAGER');
  if (isAuthError(auth)) return auth.error;

  const statusParam = request.nextUrl.searchParams.get('status');
  const parsedQuery = parse(detectionListQuerySchema, {
    status: statusParam ?? undefined,
    limit: request.nextUrl.searchParams.get('limit') ?? undefined,
  });
  if (!parsedQuery.ok) {
    return NextResponse.json({ error: parsedQuery.error }, { status: 400 });
  }
  const { status, limit = 50 } = parsedQuery.data;
  let query = auth.supabase
    .from('detections')
    .select('id, user_id, severity_level, confidence, source, detection_type, status, latitude, longitude, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (status) {
    query = query.eq('status', status);
  }

  const { data, error } = await query;
  if (error) return serverErrorResponse('list detections for moderation', error);
  return NextResponse.json({ detections: data || [] });
}

export async function PATCH(request: NextRequest) {
  const auth = await requireRole(request, 'MANAGER');
  if (isAuthError(auth)) return auth.error;

  const body = await request.json().catch(() => null);
  const parsed = parse(moderationUpdateSchema, body);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: 'id (UUID) and a valid status (active|verified|flagged|archived) are required' },
      { status: 400 },
    );
  }
  const { id, status } = parsed.data;

  const { data, error } = await auth.supabase
    .from('detections')
    .update({ status })
    .eq('id', id)
    .select('id, status')
    .single();

  if (error) return serverErrorResponse('moderate detection', error);
  return NextResponse.json({ detection: data });
}
