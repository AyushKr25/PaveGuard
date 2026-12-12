import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isAuthError, requireRole } from '@/lib/api-auth';
import { serverErrorResponse } from '@/lib/api-errors';

// MANAGER-or-ADMIN: all users' detection sessions.
export async function GET(request: NextRequest) {
  const auth = await requireRole(request, 'MANAGER');
  if (isAuthError(auth)) return auth.error;

  const { data, error } = await auth.supabase
    .from('detection_sessions')
    .select('id, user_id, session_type, status, total_frames, processed_frames, total_detections, unique_potholes, started_at, ended_at')
    .order('started_at', { ascending: false })
    .limit(50);

  if (error) return serverErrorResponse('list detection sessions', error);
  return NextResponse.json({ sessions: data || [] });
}
