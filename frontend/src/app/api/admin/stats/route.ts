import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isAuthError, requireRole } from '@/lib/api-auth';

// Server-side admin endpoint: verifies the caller is authenticated AND has
// the ADMIN role server-side before returning platform-wide statistics.
export async function GET(request: NextRequest) {
  const auth = await requireRole(request, 'ADMIN');
  if (isAuthError(auth)) return auth.error;

  const supabase = auth.supabase;
  const [{ data: stats }, { data: users }, { data: failedJobs }, { data: recentDetections }] =
    await Promise.all([
      supabase.rpc('get_admin_detection_stats'),
      supabase.from('profiles').select('id, email, full_name, role, created_at').order('created_at', { ascending: false }).limit(20),
      supabase.from('processing_jobs').select('*').eq('status', 'failed').order('created_at', { ascending: false }).limit(10),
      supabase.from('detections').select('id, severity_level, confidence, source, detection_type, created_at').order('created_at', { ascending: false }).limit(10),
    ]);

  const { count: modelCount } = await supabase
    .from('model_versions')
    .select('*', { count: 'exact', head: true });

  return NextResponse.json({
    stats: stats || {},
    users: users || [],
    failedJobs: failedJobs || [],
    recentDetections: recentDetections || [],
    modelCount: modelCount ?? 0,
  });
}
