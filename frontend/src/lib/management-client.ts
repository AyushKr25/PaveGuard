import { createBrowserSupabaseClient } from '@/lib/supabase';

// Browser-side helper for management API calls: attaches the user's session
// token and normalizes the response. Role enforcement happens server-side
// (requireRole) and in Postgres RLS — this is just transport.
export async function managementFetch<T>(
  path: string,
  options?: { method?: 'GET' | 'POST' | 'PATCH'; body?: unknown },
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const supabase = createBrowserSupabaseClient();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { ok: false, status: 401, data: null };

  const res = await fetch(path, {
    method: options?.method || 'GET',
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options?.body ? { body: JSON.stringify(options.body) } : {}),
  });
  const data = (await res.json().catch(() => null)) as T | null;
  return { ok: res.ok, status: res.status, data };
}
