import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isAuthError, requireRole } from '@/lib/api-auth';
import { serverErrorResponse } from '@/lib/api-errors';
import { parse, systemSettingSchema } from '@/lib/validation';

// ADMIN-only platform settings (system_settings key/value store).
export async function GET(request: NextRequest) {
  const auth = await requireRole(request, 'ADMIN');
  if (isAuthError(auth)) return auth.error;

  const { data, error } = await auth.supabase
    .from('system_settings')
    .select('id, key, value, description, is_public, updated_at')
    .order('key');

  if (error) return serverErrorResponse('list system settings', error);
  return NextResponse.json({ settings: data || [] });
}

export async function PATCH(request: NextRequest) {
  const auth = await requireRole(request, 'ADMIN');
  if (isAuthError(auth)) return auth.error;

  const body = await request.json().catch(() => null);
  const parsed = parse(systemSettingSchema, body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const { key, value, description, is_public } = parsed.data;

  const { data, error } = await auth.supabase
    .from('system_settings')
    .upsert(
      {
        key,
        value,
        ...(description !== undefined ? { description } : {}),
        ...(is_public !== undefined ? { is_public } : {}),
        // updated_at is maintained by the handle_updated_at() trigger.
      },
      { onConflict: 'key' },
    )
    .select()
    .single();

  if (error) return serverErrorResponse('update system setting', error);
  return NextResponse.json({ setting: data });
}
