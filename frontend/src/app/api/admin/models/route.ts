import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isAuthError, requireRole } from '@/lib/api-auth';
import { serverErrorResponse } from '@/lib/api-errors';
import { sanitizeJson } from '@/lib/safe-object';
import { modelActivationSchema, modelCreateSchema, parse } from '@/lib/validation';

// ADMIN-only model registry: list, register, and activate model versions.
export async function GET(request: NextRequest) {
  const auth = await requireRole(request, 'ADMIN');
  if (isAuthError(auth)) return auth.error;

  const { data, error } = await auth.supabase
    .from('model_versions')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) return serverErrorResponse('list model versions', error);
  return NextResponse.json({ models: data || [] });
}

export async function POST(request: NextRequest) {
  const auth = await requireRole(request, 'ADMIN');
  if (isAuthError(auth)) return auth.error;

  const body = await request.json().catch(() => null);
  const parsed = parse(modelCreateSchema, body);
  if (!parsed.ok) {
    return NextResponse.json({ error: 'name and version are required' }, { status: 400 });
  }
  const { name, version, task, weights_path, metrics_json } = parsed.data;
  const { data, error } = await auth.supabase
    .from('model_versions')
    .insert({
      name,
      version,
      task,
      weights_path: weights_path ?? null,
      metrics_json: metrics_json ? sanitizeJson(metrics_json) ?? null : null,
      is_active: false,
    })
    .select()
    .single();

  if (error) return serverErrorResponse('create model version', error);
  return NextResponse.json({ model: data }, { status: 201 });
}

export async function PATCH(request: NextRequest) {
  const auth = await requireRole(request, 'ADMIN');
  if (isAuthError(auth)) return auth.error;

  const body = await request.json().catch(() => null);
  const parsed = parse(modelActivationSchema, body);
  if (!parsed.ok) {
    return NextResponse.json({ error: 'id (UUID) and is_active (boolean) are required' }, { status: 400 });
  }
  const { id, is_active } = parsed.data;

  const { data, error } = await auth.supabase.rpc('set_model_active', {
    model_id: id, enabled: is_active,
  });
  if (error?.code === 'P0002') return NextResponse.json({ error: 'Model not found' }, { status: 404 });
  if (error) return serverErrorResponse('activate model version', error);
  return NextResponse.json({ model: data });
}
