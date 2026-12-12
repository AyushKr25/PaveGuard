/** @jest-environment node */
/**
 * Security checks 12 and 17 — storage isolation and database privileges.
 *
 * The migrations cannot be executed without a PostgreSQL instance in CI, so
 * these are static guards that fail if the security clauses are removed. Live
 * behavior is checked by scripts/security/verify_cross_user.py when a hosted
 * database credential is available.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(process.cwd(), '..');
const STORAGE = fs.readFileSync(
  path.join(ROOT, 'supabase/migrations/20261212000001_storage_hardening.sql'),
  'utf8',
);
const FUNCTIONS = fs.readFileSync(
  path.join(ROOT, 'supabase/migrations/20261212000002_harden_database_functions.sql'),
  'utf8',
);
const CONFIG = fs.readFileSync(path.join(ROOT, 'supabase/config.toml'), 'utf8');

describe('storage upload/download isolation', () => {
  it('keeps user media private and sets server-side MIME/size limits', () => {
    for (const bucket of ['detection-images', 'detection-videos', 'annotated-results', 'reports']) {
      const block = STORAGE.match(
        new RegExp(`WHERE id = '${bucket}';[\\s\\S]*?UPDATE|WHERE id = '${bucket}';`),
      )?.[0];
      expect(block).toBeDefined();
    }
    expect(STORAGE).toMatch(/UPDATE storage\.buckets[\s\S]*public = FALSE/);
    expect(STORAGE).toMatch(/allowed_mime_types = ARRAY\['image\/jpeg', 'image\/png', 'image\/webp'\]/);
    expect(STORAGE).toMatch(/file_size_limit = 10485760/);
    expect(STORAGE).toMatch(/file_size_limit = 524288000/);
    expect(STORAGE).toMatch(/file_size_limit = 20971520/);
    // Executables and SVG must never be allowed for user uploads.
    expect(STORAGE).not.toMatch(/image\/svg/);
    expect(STORAGE).not.toMatch(/application\/x-msdownload/);
  });

  it('requires the object name to stay inside the caller folder', () => {
    expect(STORAGE).toMatch(/\(storage\.foldername\(name\)\)\[1\] = auth\.uid\(\)::text/);
    expect(STORAGE).toMatch(/name !~ '\(\^\|\/\)\\\.\\\.\?\(\/\|\$\)'/);
    expect(STORAGE).toMatch(/position\('\/\/' in name\) = 0/);
    expect(STORAGE).toMatch(/char_length\(name\) <= 512/);
    expect(STORAGE).toMatch(/\.\(jpg\|jpeg\|png\|webp\|mp4\|mov\|webm\|pdf\|json\|csv\)\$/);
  });

  it('gives managers read-only visibility and no cross-user write path', () => {
    expect(STORAGE).toMatch(/"Managers can view all files"[\s\S]*FOR SELECT/);
    expect(STORAGE).not.toMatch(/Managers can (?:update|delete|insert)/i);
  });

  it('matches the local Supabase config and uses signed URLs in the UI', () => {
    expect(CONFIG).toMatch(/detection-images = \{ public = false/);
    expect(CONFIG).toMatch(/allowed_mime_types/);
    const detail = fs.readFileSync(
      path.join(ROOT, 'frontend/src/app/detections/[id]/page.tsx'),
      'utf8',
    );
    expect(detail).toContain('getSignedUrl');
    expect(detail).not.toContain('getPublicUrl');
  });
});

describe('database function privileges and ownership checks', () => {
  it('pins search_path on privileged functions', () => {
    const definers = FUNCTIONS.match(/SECURITY DEFINER/g) ?? [];
    const pinned = FUNCTIONS.match(/SET search_path = public, extensions, pg_temp/g) ?? [];
    expect(definers.length).toBeGreaterThan(0);
    expect(pinned.length).toBeGreaterThanOrEqual(definers.length);
  });

  it('revokes implicit PUBLIC execute before granting the minimum', () => {
    for (const fn of [
      'get_user_detection_stats',
      'get_admin_detection_stats',
      'get_detections_near',
      'aggregate_track_severity',
      'cleanup_old_jobs',
      'update_road_scan_stats',
    ]) {
      expect(FUNCTIONS).toContain(`REVOKE ALL ON FUNCTION public.${fn}`);
    }
    expect(FUNCTIONS).toMatch(/REVOKE ALL ON FUNCTION public\.get_admin_detection_stats\(\) FROM PUBLIC, anon, authenticated/);
    expect(FUNCTIONS).toMatch(/GRANT EXECUTE ON FUNCTION public\.get_admin_detection_stats\(\) TO service_role/);
  });

  it('checks ownership inside definer functions instead of bypassing RLS blindly', () => {
    expect(FUNCTIONS).toMatch(/auth\.uid\(\) IS DISTINCT FROM p_user_id/);
    expect(FUNCTIONS).toMatch(/d\.user_id = auth\.uid\(\)/);
    expect(FUNCTIONS).toMatch(/d\.user_id = auth\.uid\(\) OR public\.is_manager_or_admin\(\)/);
    expect(FUNCTIONS).toMatch(/s\.user_id = auth\.uid\(\) OR public\.is_manager_or_admin\(\)/);
    expect(FUNCTIONS).toMatch(/Service role required/);
  });

  it('prevents authenticated users from rewriting owner columns', () => {
    expect(FUNCTIONS).toContain('CREATE OR REPLACE FUNCTION public.prevent_owner_change()');
    expect(FUNCTIONS).toMatch(/NEW\.user_id IS DISTINCT FROM OLD\.user_id/);
    expect(FUNCTIONS).toMatch(/BEFORE UPDATE OF user_id/);
    expect(FUNCTIONS).toMatch(/PREVENT|prevent_owner_change/);
  });
});
