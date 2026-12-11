import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isAuthError, requireRole } from '@/lib/api-auth';

// MANAGER-or-ADMIN platform oversight stats (no user/model/settings data —
// those stay ADMIN-only).
export async function GET(request: NextRequest) {
  const auth = await requireRole(request, 'MANAGER');
  if (isAuthError(auth)) return auth.error;

  const [{ data: stats }, { data: recentDetections }, { count: sessionCount }] =
    await Promise.all([
      auth.supabase.rpc('get_admin_detection_stats'),
      auth.supabase
        .from('detections')
        .select('id, severity_level, confidence, source, detection_type, status, created_at')
        .order('created_at', { ascending: false })
        .limit(10),
      auth.supabase
        .from('detection_sessions')
        .select('*', { count: 'exact', head: true }),
    ]);

  return NextResponse.json({
    stats: stats || {},
    recentDetections: recentDetections || [],
    sessionCount: sessionCount ?? 0,
  });
}
