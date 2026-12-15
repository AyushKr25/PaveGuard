-- The browser only needs its own profile's editable fields. Role assignment,
-- the model registry and system configuration go through the server.
revoke all on public.profiles, public.model_versions, public.system_settings,
  public.detections, public.detection_media, public.detection_frames,
  public.detection_sessions, public.road_scan_sessions, public.locations,
  public.processing_jobs, public.feedback, public.reports, public.user_preferences
  from public, anon, authenticated;

grant select on public.profiles, public.model_versions, public.system_settings to authenticated;
grant update (full_name, avatar_url) on public.profiles to authenticated;
grant select, insert, update, delete on public.detections to authenticated;
grant select, insert, delete on public.detection_media to authenticated;
grant select, insert on public.detection_frames, public.locations, public.feedback, public.reports to authenticated;
grant select, insert, update on public.detection_sessions, public.road_scan_sessions,
  public.processing_jobs, public.user_preferences to authenticated;

-- Only the server can mark a detection verified or edit a verified result.
create or replace function public.prevent_detection_status_escalation()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') and
     (new.status = 'verified' or (tg_op = 'UPDATE' and old.status = 'verified')) then
    raise exception 'Manager approval required' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists guard_detection_status on public.detections;
create trigger guard_detection_status before insert or update on public.detections
  for each row execute function public.prevent_detection_status_escalation();

-- Role helpers must avoid recursive profile RLS. Keep the only elevated
-- lookup outside the Data API. An expired or signed-out session grants no role.
create schema if not exists paveguard_private;
revoke all on schema paveguard_private from public, anon, authenticated;
grant usage on schema paveguard_private to authenticated, service_role;

create or replace function paveguard_private.session_role(actor_id uuid, actor_session uuid)
returns text language sql stable security definer set search_path = ''
as $$
  select p.role from public.profiles p
  join auth.sessions s on s.user_id = p.id
  where p.id = actor_id and s.id = actor_session
    and (s.not_after is null or s.not_after > now())
    and (
      auth.role() = 'service_role'
      or (auth.uid() = actor_id and auth.jwt()->>'session_id' = actor_session::text)
    );
$$;
revoke all on function paveguard_private.session_role(uuid,uuid) from public, anon;
grant execute on function paveguard_private.session_role(uuid,uuid) to authenticated, service_role;

create or replace function public.current_user_role()
returns text language sql stable security invoker set search_path = ''
as $$
  select paveguard_private.session_role(auth.uid(), (auth.jwt()->>'session_id')::uuid);
$$;
create or replace function public.is_admin()
returns boolean language sql stable security invoker set search_path = ''
as $$ select coalesce(public.current_user_role() = 'ADMIN', false); $$;
create or replace function public.is_manager_or_admin()
returns boolean language sql stable security invoker set search_path = ''
as $$ select coalesce(public.current_user_role() in ('MANAGER','ADMIN'), false); $$;

-- Queries for user data are always subject to the caller's RLS as well.
alter function public.get_user_detection_stats(uuid) security invoker;
alter function public.get_detections_near(numeric,numeric,integer,integer) security invoker;
alter function public.aggregate_track_severity(uuid) security invoker;

create or replace function public.management_role(actor_id uuid, actor_session uuid)
returns text language sql stable security invoker set search_path = ''
as $$ select paveguard_private.session_role(actor_id, actor_session); $$;
revoke all on function public.management_role(uuid,uuid) from public, anon, authenticated;
grant execute on function public.management_role(uuid,uuid) to service_role;

-- Lock both profiles in a stable order, then recheck the actor. The actor
-- stays ADMIN throughout, so concurrent requests cannot demote the last admin.
create or replace function public.change_user_role(
  actor_id uuid, actor_session uuid, target_user_id uuid, new_role text
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  target public.profiles%rowtype;
begin
  if current_user <> 'service_role' or actor_id = target_user_id
     or new_role is null or new_role not in ('USER','MANAGER','ADMIN') then
    raise exception 'Role change denied' using errcode = '42501';
  end if;
  perform 1 from public.profiles where id in (actor_id, target_user_id) order by id for update;
  if public.management_role(actor_id, actor_session) is distinct from 'ADMIN' then
    raise exception 'Administrator session required' using errcode = '42501';
  end if;
  select * into strict target from public.profiles where id = target_user_id;
  if target.role is distinct from new_role then
    update public.profiles set role = new_role where id = target_user_id returning * into target;
    perform public.revoke_user_sessions(target_user_id);
  end if;
  return jsonb_build_object('id',target.id,'email',target.email,'full_name',target.full_name,
                           'role',target.role,'created_at',target.created_at);
end;
$$;
revoke all on function public.change_user_role(uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.change_user_role(uuid,uuid,uuid,text) to service_role;
-- Validate the target before deactivating any other registry entry.
create or replace function public.set_model_active(model_id uuid, enabled boolean)
returns public.model_versions language plpgsql security invoker set search_path = ''
as $$
declare
  result public.model_versions%rowtype;
begin
  lock table public.model_versions in share row exclusive mode;
  select * into strict result from public.model_versions where id = model_id;
  if enabled then
    update public.model_versions set is_active = false where is_active and id <> model_id;
  end if;
  update public.model_versions set is_active = enabled where id = model_id returning * into result;
  return result;
end;
$$;
revoke all on function public.set_model_active(uuid,boolean) from public, anon, authenticated;
grant execute on function public.set_model_active(uuid,boolean) to service_role;

notify pgrst, 'reload schema';
