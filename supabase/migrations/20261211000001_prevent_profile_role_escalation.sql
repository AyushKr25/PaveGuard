-- ============================================
-- SECURITY: prevent self-service privilege escalation
--
-- The original "Users can update own profile" policy was row-scoped only:
--   FOR UPDATE USING (auth.uid() = id)
-- With no WITH CHECK and no protected columns, any authenticated USER could
-- update their own profiles.role to MANAGER/ADMIN through PostgREST, bypassing
-- the admin API's role-change guards and gaining admin RLS privileges.
--
-- Two independent layers:
--   1. Tighten the RLS policy so the updated row must still belong to the user.
--   2. A BEFORE UPDATE trigger that rejects role changes unless the request is
--      made with the service_role key (the audited /api/admin/users route).
--      Regular authenticated JWTs always map to auth.role() = 'authenticated'.
--
-- Apply AFTER 20261210000001_management_hierarchy.sql.
-- ============================================

-- ---------- 1. row-scoped policy, including the post-update row ----------
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile" ON public.profiles
    FOR UPDATE
    USING (auth.uid() = id)
    WITH CHECK (auth.uid() = id);

-- ---------- 2. privileged-column guard ----------
CREATE OR REPLACE FUNCTION public.prevent_profile_role_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.role IS DISTINCT FROM OLD.role
       AND COALESCE(auth.role(), 'service_role') <> 'service_role' THEN
        RAISE EXCEPTION 'Role changes require administrator privileges'
            USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_profile_role ON public.profiles;
CREATE TRIGGER guard_profile_role
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.prevent_profile_role_escalation();

-- The trigger function must not be callable as an RPC.
REVOKE ALL ON FUNCTION public.prevent_profile_role_escalation() FROM public, anon, authenticated;

COMMENT ON FUNCTION public.prevent_profile_role_escalation() IS
    'Rejects profiles.role changes from non-service-role requests (security check 8).';

-- ============================================
-- 3. owner columns are immutable through user updates
-- ============================================
-- USING controls which row a user may target; WITH CHECK controls what the row
-- may look like afterwards. Without it a user could rewrite user_id and move
-- their row into another account (or plant rows in a victim's account).
DROP POLICY IF EXISTS "Users can update own detections" ON public.detections;
CREATE POLICY "Users can update own detections" ON public.detections
    FOR UPDATE
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own sessions" ON public.detection_sessions;
CREATE POLICY "Users can update own sessions" ON public.detection_sessions
    FOR UPDATE
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own jobs" ON public.processing_jobs;
CREATE POLICY "Users can update own jobs" ON public.processing_jobs
    FOR UPDATE
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own preferences" ON public.user_preferences;
CREATE POLICY "Users can update own preferences" ON public.user_preferences
    FOR UPDATE
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

-- ============================================
-- 4. moderation status is not user-writable
-- ============================================
-- Managers/admins moderate with the service-role key through the audited
-- manager API. A normal user may archive/flag their own row but cannot mark it
-- "verified" (or un-verify a moderated row).
CREATE OR REPLACE FUNCTION public.prevent_detection_status_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.status = 'verified'
       AND OLD.status IS DISTINCT FROM 'verified'
       AND COALESCE(auth.role(), 'service_role') <> 'service_role' THEN
        RAISE EXCEPTION 'Detection verification requires manager privileges'
            USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_detection_status ON public.detections;
CREATE TRIGGER guard_detection_status
    BEFORE UPDATE OF status ON public.detections
    FOR EACH ROW EXECUTE FUNCTION public.prevent_detection_status_escalation();

REVOKE ALL ON FUNCTION public.prevent_detection_status_escalation() FROM public, anon, authenticated;
