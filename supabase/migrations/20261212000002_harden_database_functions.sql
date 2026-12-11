-- ============================================
-- SECURITY CHECKS 14 and 17: function privileges, owner isolation
--
-- PostgreSQL grants EXECUTE on new functions to PUBLIC by default. Several
-- SECURITY DEFINER helpers in this project were protected only by a GRANT to
-- authenticated/service_role, which does not remove that implicit PUBLIC
-- grant. This migration makes every privileged function explicitly
-- deny-by-default, pins search_path, and adds authorization checks inside
-- helpers that previously bypassed RLS without checking the caller.
--
-- Apply AFTER 20261212000001_storage_hardening.sql.
-- ============================================

-- ---------- 1. pin search_path on every SECURITY DEFINER helper ----------
ALTER FUNCTION public.handle_new_user() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.handle_updated_at() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.is_admin() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.current_user_role() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.is_manager_or_admin() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.prevent_profile_role_escalation() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.prevent_detection_status_escalation() SET search_path = public, extensions, pg_temp;

-- ---------- 2. deny PUBLIC/anon, then grant the minimum ----------
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_updated_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_manager_or_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.prevent_profile_role_escalation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_detection_status_escalation() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.get_user_detection_stats(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_admin_detection_stats() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_detections_near(NUMERIC, NUMERIC, INTEGER, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.aggregate_track_severity(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cleanup_old_jobs(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_road_scan_stats(UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_manager_or_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_user_detection_stats(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_detections_near(NUMERIC, NUMERIC, INTEGER, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.aggregate_track_severity(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_detection_stats() TO service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_old_jobs(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_road_scan_stats(UUID) TO service_role;

-- ---------- 3. per-user stats: caller must own the id (or manage) ----------
CREATE OR REPLACE FUNCTION public.get_user_detection_stats(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    stats JSONB;
BEGIN
    IF COALESCE(auth.role(), 'service_role') <> 'service_role'
       AND auth.uid() IS DISTINCT FROM p_user_id
       AND NOT public.is_manager_or_admin() THEN
        RAISE EXCEPTION 'Not authorized to read another user''s statistics'
            USING ERRCODE = '42501';
    END IF;

    SELECT jsonb_build_object(
        'total_detections', COUNT(*),
        'by_severity', jsonb_build_object(
            'LOW', COUNT(*) FILTER (WHERE severity_level = 'LOW'),
            'MODERATE', COUNT(*) FILTER (WHERE severity_level = 'MODERATE'),
            'HIGH', COUNT(*) FILTER (WHERE severity_level = 'HIGH'),
            'CRITICAL', COUNT(*) FILTER (WHERE severity_level = 'CRITICAL')
        ),
        'by_source', jsonb_build_object(
            'camera', COUNT(*) FILTER (WHERE source = 'camera'),
            'upload', COUNT(*) FILTER (WHERE source = 'upload'),
            'dashcam', COUNT(*) FILTER (WHERE source = 'dashcam'),
            'mobile', COUNT(*) FILTER (WHERE source = 'mobile')
        ),
        'avg_confidence', ROUND(AVG(confidence)::numeric, 3),
        'avg_severity_score', ROUND(AVG(severity_score)::numeric, 3),
        'recent_count', COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days'),
        'today_count', COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 day')
    ) INTO stats
    FROM public.detections
    WHERE user_id = p_user_id AND status = 'active';

    RETURN COALESCE(stats, '{}'::jsonb);
END;
$$;

-- ---------- 4. admin stats: service role or ADMIN only ----------
CREATE OR REPLACE FUNCTION public.get_admin_detection_stats()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    stats JSONB;
BEGIN
    IF COALESCE(auth.role(), 'service_role') <> 'service_role'
       AND NOT public.is_admin() THEN
        RAISE EXCEPTION 'Administrator privileges required'
            USING ERRCODE = '42501';
    END IF;

    SELECT jsonb_build_object(
        'total_users', (SELECT COUNT(*) FROM public.profiles),
        'total_detections', COUNT(*),
        'by_severity', jsonb_build_object(
            'LOW', COUNT(*) FILTER (WHERE severity_level = 'LOW'),
            'MODERATE', COUNT(*) FILTER (WHERE severity_level = 'MODERATE'),
            'HIGH', COUNT(*) FILTER (WHERE severity_level = 'HIGH'),
            'CRITICAL', COUNT(*) FILTER (WHERE severity_level = 'CRITICAL')
        ),
        'by_source', jsonb_build_object(
            'camera', COUNT(*) FILTER (WHERE source = 'camera'),
            'upload', COUNT(*) FILTER (WHERE source = 'upload'),
            'dashcam', COUNT(*) FILTER (WHERE source = 'dashcam'),
            'mobile', COUNT(*) FILTER (WHERE source = 'mobile')
        ),
        'avg_confidence', ROUND(AVG(confidence)::numeric, 3),
        'avg_severity_score', ROUND(AVG(severity_score)::numeric, 3),
        'recent_count', COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days'),
        'today_count', COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 day'),
        'pending_jobs', (SELECT COUNT(*) FROM public.processing_jobs WHERE status IN ('queued', 'processing')),
        'failed_jobs', (SELECT COUNT(*) FROM public.processing_jobs WHERE status = 'failed' AND created_at > NOW() - INTERVAL '7 days')
    ) INTO stats
    FROM public.detections
    WHERE status = 'active';

    RETURN COALESCE(stats, '{}'::jsonb);
END;
$$;

-- ---------- 5. nearby detections: no cross-user RLS bypass ----------
CREATE OR REPLACE FUNCTION public.get_detections_near(
    p_latitude NUMERIC,
    p_longitude NUMERIC,
    p_radius_meters INTEGER DEFAULT 1000,
    p_limit INTEGER DEFAULT 100
)
RETURNS TABLE (
    id UUID,
    severity_level TEXT,
    severity_score NUMERIC,
    confidence NUMERIC,
    latitude NUMERIC,
    longitude NUMERIC,
    created_at TIMESTAMPTZ,
    source TEXT,
    detection_type TEXT,
    thumbnail_path TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_is_privileged BOOLEAN;
BEGIN
    IF p_latitude IS NULL OR p_longitude IS NULL
       OR p_latitude < -90 OR p_latitude > 90
       OR p_longitude < -180 OR p_longitude > 180 THEN
        RAISE EXCEPTION 'Invalid coordinates' USING ERRCODE = '22023';
    END IF;

    v_is_privileged := COALESCE(auth.role(), 'service_role') = 'service_role'
        OR public.is_manager_or_admin();

    RETURN QUERY
    SELECT
        d.id,
        d.severity_level,
        d.severity_score,
        d.confidence,
        d.latitude,
        d.longitude,
        d.created_at,
        d.source,
        d.detection_type,
        dm.thumbnail_path
    FROM public.detections d
    LEFT JOIN LATERAL (
        SELECT m.thumbnail_path
        FROM public.detection_media m
        WHERE m.detection_id = d.id AND m.media_type = 'thumbnail'
        LIMIT 1
    ) dm ON TRUE
    WHERE d.latitude IS NOT NULL
    AND d.longitude IS NOT NULL
    AND d.status = 'active'
    AND (v_is_privileged OR d.user_id = auth.uid())
    AND earth_distance(
        ll_to_earth(d.latitude, d.longitude),
        ll_to_earth(p_latitude, p_longitude)
    ) <= LEAST(GREATEST(COALESCE(p_radius_meters, 1000), 1), 50000)
    ORDER BY earth_distance(
        ll_to_earth(d.latitude, d.longitude),
        ll_to_earth(p_latitude, p_longitude)
    )
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
END;
$$;

-- ---------- 6. track severity: ownership check ----------
CREATE OR REPLACE FUNCTION public.aggregate_track_severity(p_detection_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    result JSONB;
    severity_scores NUMERIC[];
    severity_levels TEXT[];
BEGIN
    IF COALESCE(auth.role(), 'service_role') <> 'service_role'
       AND NOT EXISTS (
            SELECT 1 FROM public.detections d
            WHERE d.id = p_detection_id
              AND (d.user_id = auth.uid() OR public.is_manager_or_admin())
       ) THEN
        RAISE EXCEPTION 'Not authorized to read this detection'
            USING ERRCODE = '42501';
    END IF;

    SELECT
        ARRAY_AGG(severity_score ORDER BY frame_number),
        ARRAY_AGG(severity_level ORDER BY frame_number)
    INTO severity_scores, severity_levels
    FROM public.detection_frames
    WHERE detection_id = p_detection_id
    AND severity_score IS NOT NULL
    AND severity_level IS NOT NULL;

    IF severity_scores IS NULL OR array_length(severity_scores, 1) = 0 THEN
        RETURN '{"level": "LOW", "score": 0.0, "confidence": 0.0, "frame_count": 0}'::jsonb;
    END IF;

    SELECT jsonb_build_object(
        'level', MODE() WITHIN GROUP (ORDER BY severity_level),
        'score', ROUND(AVG(severity_score)::numeric, 3),
        'confidence', ROUND(
            (COUNT(*)::numeric / GREATEST(COUNT(*), 5)) *
            (AVG(severity_score)::numeric)
        , 3),
        'frame_count', COUNT(*)
    ) INTO result
    FROM unnest(severity_scores, severity_levels) AS t(score, level);

    RETURN result;
END;
$$;

-- ---------- 7. maintenance functions: service role only ----------
CREATE OR REPLACE FUNCTION public.cleanup_old_jobs(p_older_than_days INTEGER DEFAULT 30)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    deleted_count INTEGER;
BEGIN
    IF COALESCE(auth.role(), 'service_role') <> 'service_role' THEN
        RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
    END IF;

    DELETE FROM public.processing_jobs
    WHERE status IN ('completed', 'failed', 'cancelled')
    AND created_at < NOW() - (LEAST(GREATEST(p_older_than_days, 1), 3650) || ' days')::interval;

    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    RETURN deleted_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_road_scan_stats(p_session_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
    IF COALESCE(auth.role(), 'service_role') <> 'service_role'
       AND NOT EXISTS (
            SELECT 1 FROM public.road_scan_sessions s
            WHERE s.id = p_session_id
              AND (s.user_id = auth.uid() OR public.is_manager_or_admin())
       ) THEN
        RAISE EXCEPTION 'Not authorized to update this session'
            USING ERRCODE = '42501';
    END IF;

    UPDATE public.road_scan_sessions
    SET
        total_detections = (
            SELECT COUNT(*) FROM public.detections WHERE session_id = p_session_id
        ),
        unique_potholes = (
            SELECT COUNT(DISTINCT track_id)
            FROM public.detection_frames
            WHERE detection_id IN (
                SELECT id FROM public.detections WHERE session_id = p_session_id
            )
            AND track_id IS NOT NULL
        ),
        updated_at = NOW()
    WHERE id = p_session_id;
END;
$$;

-- Re-apply the least-privilege grants after CREATE OR REPLACE.
REVOKE ALL ON FUNCTION public.get_user_detection_stats(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_admin_detection_stats() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_detections_near(NUMERIC, NUMERIC, INTEGER, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.aggregate_track_severity(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cleanup_old_jobs(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_road_scan_stats(UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_user_detection_stats(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_detections_near(NUMERIC, NUMERIC, INTEGER, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.aggregate_track_severity(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_detection_stats() TO service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_old_jobs(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_road_scan_stats(UUID) TO service_role;

-- ---------- 8. owner columns are immutable for non-service requests ----------
CREATE OR REPLACE FUNCTION public.prevent_owner_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
       AND COALESCE(auth.role(), 'service_role') <> 'service_role' THEN
        RAISE EXCEPTION 'Owner columns are immutable'
            USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_owner_change() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
    table_name TEXT;
BEGIN
    FOREACH table_name IN ARRAY ARRAY[
        'detections', 'detection_sessions', 'processing_jobs', 'user_preferences',
        'road_scan_sessions', 'reports', 'feedback'
    ] LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS guard_owner_%I ON public.%I', table_name, table_name);
        EXECUTE format(
            'CREATE TRIGGER guard_owner_%I BEFORE UPDATE OF user_id ON public.%I '
            'FOR EACH ROW EXECUTE FUNCTION public.prevent_owner_change()',
            table_name, table_name
        );
    END LOOP;
END;
$$;

-- Managers may moderate status but the owner trigger still blocks moving a
-- detection to another account.
DROP POLICY IF EXISTS "Managers can moderate detections" ON public.detections;
CREATE POLICY "Managers can moderate detections" ON public.detections
    FOR UPDATE
    USING (public.is_manager_or_admin())
    WITH CHECK (public.is_manager_or_admin());

COMMENT ON FUNCTION public.prevent_owner_change() IS
    'Rejects user_id rewrites from authenticated JWTs (security checks 14/17).';
COMMENT ON FUNCTION public.get_detections_near(NUMERIC, NUMERIC, INTEGER, INTEGER) IS
    'RLS-safe nearby detections: own rows for users, all rows for managers/admins (security checks 14/17).';
