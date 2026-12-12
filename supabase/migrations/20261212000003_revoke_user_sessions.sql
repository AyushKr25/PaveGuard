-- Revoke every session and refresh token for one user (Security check 22).
--
-- Supabase's admin SDK can only sign out a caller-supplied JWT, not "all
-- sessions for user id". Role changes therefore need a service-role-only
-- database function that removes the target's rows from the auth schema.
-- Access tokens remain valid until their short (1 hour) expiry, but every
-- refresh is rejected, and authorization always re-reads the profile role.

CREATE OR REPLACE FUNCTION public.revoke_user_sessions(target_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = auth, public, pg_temp
AS $$
DECLARE
  removed integer;
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'service role required'
      USING ERRCODE = '42501';
  END IF;

  IF target_user_id IS NULL THEN
    RAISE EXCEPTION 'target_user_id is required'
      USING ERRCODE = '22023';
  END IF;

  -- Delete refresh tokens first so an orphaned token can never be replayed
  -- even if the auth schema's foreign key does not cascade in a given version.
  DELETE FROM auth.refresh_tokens WHERE user_id = target_user_id::text;
  DELETE FROM auth.sessions WHERE user_id = target_user_id;
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_user_sessions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_user_sessions(uuid) TO service_role;
