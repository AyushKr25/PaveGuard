-- Run atomically. Only detach empty road geometry columns. A populated
-- installation must use a non-destructive move through Supabase Support.
set local lock_timeout = '5s';
set local search_path = public, extensions, pg_catalog;
do $move$
declare
  old_version text;
begin
  select extversion into old_version from pg_extension
    where extname = 'postgis' and extnamespace = 'public'::regnamespace;
  if not found then return; end if;
  lock table public.road_scan_sessions in access exclusive mode;
  if exists (select 1 from public.road_scan_sessions
             where route_geometry is not null or bbox_geometry is not null) then
    raise exception 'Road geometry exists, move PostGIS through Supabase Support';
  end if;
  create temporary table original_srs on commit drop as table public.spatial_ref_sys;
  drop index public.idx_road_scan_sessions_route;
  alter table public.road_scan_sessions
    alter column route_geometry type text using null::text,
    alter column bbox_geometry type text using null::text;
  -- RESTRICT makes unexpected dependent objects abort the entire transaction.
  drop extension postgis restrict;
  create extension postgis with schema extensions;
  if (select extversion from pg_extension where extname='postgis') is distinct from old_version
     or exists (table original_srs except table extensions.spatial_ref_sys)
     or exists (table extensions.spatial_ref_sys except table original_srs) then
    raise exception 'PostGIS version or reference data changed, rolling back';
  end if;
  alter table public.road_scan_sessions
    alter column route_geometry type extensions.geography(linestring,4326) using null::extensions.geography,
    alter column bbox_geometry type extensions.geography(polygon,4326) using null::extensions.geography;
  create index idx_road_scan_sessions_route on public.road_scan_sessions
    using gist (route_geometry) where route_geometry is not null;
end
$move$;
-- These extensions support relocation without rebuilding their objects.
alter extension cube set schema extensions;
alter extension earthdistance set schema extensions;
alter extension pg_trgm set schema extensions;
notify pgrst, 'reload schema';
