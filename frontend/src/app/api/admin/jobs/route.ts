import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isAuthError, requireRole } from '@/lib/api-auth';
import { serverErrorResponse } from '@/lib/api-errors';

// ADMIN-only processing-job registry (all users, all statuses).
export async function GET(request: NextRequest) {
  const auth = await requireRole(request, 'ADMIN');
  if (isAuthError(auth)) return auth.error;

  const { data, error } = await auth.supabase
    .from('processing_jobs')
    .select('id, user_id, job_type, status, progress, error_message, created_at, completed_at')
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) return serverErrorResponse('list processing jobs', error);
  return NextResponse.json({ jobs: data || [] });
}
