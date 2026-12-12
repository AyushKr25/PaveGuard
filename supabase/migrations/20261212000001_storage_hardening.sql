-- ============================================
-- SECURITY CHECK 12: upload/download hardening
--
-- 1. Private, non-executable buckets with server-side MIME/size limits.
-- 2. Object names must stay inside the caller's own folder and use a known
--    media extension.
-- 3. Managers can review operational media; users can never read another
--    user's files.
--
-- Apply AFTER 20261211000001_prevent_profile_role_escalation.sql.
-- ============================================

-- ---------- 1. bucket-level type and size limits ----------
UPDATE storage.buckets
SET public = FALSE,
    file_size_limit = 10485760,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE id = 'detection-images';

UPDATE storage.buckets
SET public = FALSE,
    file_size_limit = 524288000,
    allowed_mime_types = ARRAY['video/mp4', 'video/webm', 'video/quicktime']
WHERE id = 'detection-videos';

UPDATE storage.buckets
SET public = FALSE,
    file_size_limit = 52428800,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']
WHERE id = 'annotated-results';

UPDATE storage.buckets
SET public = FALSE,
    file_size_limit = 20971520,
    allowed_mime_types = ARRAY['application/pdf', 'application/json', 'text/csv']
WHERE id = 'reports';

UPDATE storage.buckets
SET public = TRUE,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE id = 'avatars';

-- ---------- 2. user folder + safe object names ----------
DROP POLICY IF EXISTS "Users can upload to own folder" ON storage.objects;
CREATE POLICY "Users can upload to own folder" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id IN ('detection-images', 'detection-videos', 'annotated-results', 'reports')
        AND (storage.foldername(name))[1] = auth.uid()::text
        -- No path traversal, no hidden/extensionless names, no executables.
        -- Bounded object name length keeps the patterns linear (check 25).
        AND char_length(name) <= 512
        AND name ~ '^[0-9a-fA-F-]{36}/[A-Za-z0-9._/-]+\.(jpg|jpeg|png|webp|mp4|mov|webm|pdf|json|csv)$'
        AND name !~ '(^|/)\.\.?(/|$)'
        AND position('//' in name) = 0
    );

DROP POLICY IF EXISTS "Users can update own files" ON storage.objects;
CREATE POLICY "Users can update own files" ON storage.objects
    FOR UPDATE TO authenticated
    USING (
        bucket_id IN ('detection-images', 'detection-videos', 'annotated-results', 'reports')
        AND (storage.foldername(name))[1] = auth.uid()::text
    )
    WITH CHECK (
        bucket_id IN ('detection-images', 'detection-videos', 'annotated-results', 'reports')
        AND (storage.foldername(name))[1] = auth.uid()::text
        AND char_length(name) <= 512
        AND name ~ '^[0-9a-fA-F-]{36}/[A-Za-z0-9._/-]+\.(jpg|jpeg|png|webp|mp4|mov|webm|pdf|json|csv)$'
        AND name !~ '(^|/)\.\.?(/|$)'
        AND position('//' in name) = 0
    );

-- Re-create SELECT/DELETE so the private buckets can only be reached through
-- a signed URL or an authenticated owner/manager session.
DROP POLICY IF EXISTS "Users can view own files" ON storage.objects;
CREATE POLICY "Users can view own files" ON storage.objects
    FOR SELECT TO authenticated
    USING (
        bucket_id IN ('detection-images', 'detection-videos', 'annotated-results', 'reports')
        AND (storage.foldername(name))[1] = auth.uid()::text
    );

DROP POLICY IF EXISTS "Users can delete own files" ON storage.objects;
CREATE POLICY "Users can delete own files" ON storage.objects
    FOR DELETE TO authenticated
    USING (
        bucket_id IN ('detection-images', 'detection-videos', 'annotated-results', 'reports')
        AND (storage.foldername(name))[1] = auth.uid()::text
    );

-- ---------- 3. manager read-only access to operational media ----------
DROP POLICY IF EXISTS "Managers can view all files" ON storage.objects;
CREATE POLICY "Managers can view all files" ON storage.objects
    FOR SELECT TO authenticated
    USING (
        bucket_id IN ('detection-images', 'detection-videos', 'annotated-results', 'reports')
        AND public.is_manager_or_admin()
    );

-- Avatars stay public-read, owner-write. The bucket limit rejects anything
-- that is not a JPEG/PNG/WebP image.
DROP POLICY IF EXISTS "Users can manage own avatar" ON storage.objects;
CREATE POLICY "Users can manage own avatar" ON storage.objects
    FOR ALL TO authenticated
    USING (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = auth.uid()::text
    )
    WITH CHECK (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = auth.uid()::text
        AND char_length(name) <= 512
        AND name ~ '^[0-9a-fA-F-]{36}/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$'
        AND name !~ '(^|/)\.\.?(/|$)'
    );

-- Note: the bucket limits above are the server-side upload boundary. A table
-- COMMENT is intentionally omitted because hosted Supabase owns
-- storage.buckets and the migration role cannot comment on it.
