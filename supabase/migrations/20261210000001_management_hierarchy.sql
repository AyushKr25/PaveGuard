-- ============================================
-- MANAGEMENT HIERARCHY: USER < MANAGER < ADMIN
--
-- Adds the MANAGER tier between USER and ADMIN.
--   USER    -> own detections/sessions/media only (existing policies)
--   MANAGER -> read ALL operational data (detections, sessions, frames,
--              media, jobs, locations, reports, feedback) + moderate
--              detections (verify / flag / archive). Cannot manage users,
--              models, or system settings.
--   ADMIN   -> everything (existing is_admin() policies) + MANAGER tier.
--
-- Apply AFTER 20240101000004_fix_admin_rls_recursion.sql (uses the same
-- SECURITY DEFINER pattern to avoid recursive RLS on profiles).
-- ============================================

-- ---------- role helpers ----------
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT role FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.is_manager_or_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = auth.uid() AND role IN ('MANAGER', 'ADMIN')
    );
$$;

REVOKE ALL ON FUNCTION public.current_user_role() FROM public, anon;
REVOKE ALL ON FUNCTION public.is_manager_or_admin() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_manager_or_admin() TO authenticated;

-- ---------- allow MANAGER in the role CHECK ----------
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
ALTER TABLE public.profiles
    ADD CONSTRAINT profiles_role_check CHECK (role IN ('USER', 'MANAGER', 'ADMIN'));

-- ---------- MANAGER read policies (admin keeps its own policies) ----------
CREATE POLICY "Managers can view all detections" ON public.detections
    FOR SELECT USING (public.is_manager_or_admin());
CREATE POLICY "Managers can moderate detections" ON public.detections
    FOR UPDATE USING (public.is_manager_or_admin());

CREATE POLICY "Managers can view all detection media" ON public.detection_media
    FOR SELECT USING (public.is_manager_or_admin());
CREATE POLICY "Managers can view all detection frames" ON public.detection_frames
    FOR SELECT USING (public.is_manager_or_admin());
CREATE POLICY "Managers can view all sessions" ON public.detection_sessions
    FOR SELECT USING (public.is_manager_or_admin());
CREATE POLICY "Managers can view all road scans" ON public.road_scan_sessions
    FOR SELECT USING (public.is_manager_or_admin());
CREATE POLICY "Managers can view all locations" ON public.locations
    FOR SELECT USING (public.is_manager_or_admin());
CREATE POLICY "Managers can view all jobs" ON public.processing_jobs
    FOR SELECT USING (public.is_manager_or_admin());
CREATE POLICY "Managers can view all feedback" ON public.feedback
    FOR SELECT USING (public.is_manager_or_admin());
CREATE POLICY "Managers can view all reports" ON public.reports
    FOR SELECT USING (public.is_manager_or_admin());

-- Managers may read profiles (needed to show owner names/emails next to
-- detections). They can NOT insert/update/delete profiles.
CREATE POLICY "Managers can view all profiles" ON public.profiles
    FOR SELECT USING (public.is_manager_or_admin());

-- NOTE: model_versions and system_settings stay ADMIN-only by design.
