# Management Hierarchy and Access Control

PaveGuard uses a three-tier hierarchy: **USER < MANAGER < ADMIN**. The boundary
is enforced in three layers:

1. **PostgreSQL RLS** — the real security boundary.
2. **Next.js API routes** — `requireRole()` verifies the Bearer token and loads
   the caller's current database role before using the service client.
3. **UI** — navigation and page gating only; never treated as security.

## Capabilities

| Capability | USER | MANAGER | ADMIN |
|---|:---:|:---:|:---:|
| Own detections, sessions, map, reports, settings | yes | yes | yes |
| Image / video / live detection | yes | yes | yes |
| Manager console (`/manager`): platform stats, all users' detections and sessions | no | yes | yes |
| Moderate detections (verify / flag / archive / reactivate) | no | yes | yes |
| Read all profiles (owner names next to detections) | no | yes | yes |
| Admin panel (`/admin`) | no | no | yes |
| User directory and role changes | no | no | yes |
| Processing-job registry (all users) | no | no | yes |
| Model registry | no | no | yes |
| System settings | no | no | yes |

ADMIN inherits MANAGER capabilities (`frontend/src/lib/roles.ts`:
`USER=1 < MANAGER=2 < ADMIN=3`).

## Pages

- `/manager` — oversight console: Overview, Detections (moderation), Sessions.
  ADMIN can also open it.
- `/admin` — full control panel: Overview, Users & Roles, Detections, Sessions,
  Jobs, Models, Settings.
- Navigation shows Manager/Admin links and a role badge only when the account
  holds the role.

`frontend/src/middleware.ts` denies protected pages by default and enforces
ADMIN for `/admin` and MANAGER-or-higher for `/manager` on the server.

## API routes

All require `Authorization: Bearer <session>`.

| Route | Minimum role | Methods | Purpose |
|---|---|---|---|
| `/api/admin/stats` | ADMIN | GET | Platform stats and recent activity |
| `/api/admin/users` | ADMIN | GET, PATCH | User directory; change roles |
| `/api/admin/models` | ADMIN | GET, POST, PATCH | Model registry; single-active invariant |
| `/api/admin/jobs` | ADMIN | GET | All processing jobs |
| `/api/admin/settings` | ADMIN | GET, PATCH | System settings (JSON values) |
| `/api/manager/stats` | MANAGER | GET | Oversight stats |
| `/api/manager/detections` | MANAGER | GET, PATCH | All detections; moderation |
| `/api/manager/sessions` | MANAGER | GET | All sessions |

Shared guard: `frontend/src/lib/api-auth.ts`. The service-role client is only
used after the caller's role is verified.

### Role-change safety rules

- You cannot change your own role (lockout protection).
- The last ADMIN cannot be demoted.
- Roles are restricted to `USER | MANAGER | ADMIN`.
- The database independently rejects role changes from normal user JWTs
  (`guard_profile_role`, SQLSTATE `42501`) **once the migration below is
  applied**. Only the audited service-role route or a direct SQL-editor session
  may change roles. The hosted project is still vulnerable until then.
- Users cannot mark detections `verified`; only MANAGER/ADMIN moderation
  (service role) can (`guard_detection_status`) once the same migration is
  applied.

## Database migrations

### Applied to hosted Supabase

`supabase/migrations/20261210000001_management_hierarchy.sql`:

1. Adds `MANAGER` to the `profiles.role` CHECK constraint.
2. Adds `current_user_role()` and `is_manager_or_admin()` SECURITY DEFINER
   helpers.
3. Adds MANAGER read policies on operational tables, moderation UPDATE on
   `detections`, and profile read access. `model_versions` and
   `system_settings` stay ADMIN-only.

### Hosted access controls

The hosted database enforces the profile and detection guards. Ordinary authenticated users can update their own display name and avatar. The role column is excluded from that grant, and the role-change function is restricted to the server. It checks the administrator’s active session and invalidates the target account’s existing sessions when its role changes.

See [the privilege migration](../supabase/migrations/20261215175257_restrict_app_privileges.sql) for the database checks.

## Assigning roles

Use **Admin -> Users & Roles** (recommended; goes through the audited API and
works with the role trigger).

Direct SQL Editor commands also work because a direct database session has no
user JWT and is treated as trusted:

```sql
UPDATE public.profiles SET role = 'MANAGER' WHERE email = 'person@example.com';
UPDATE public.profiles SET role = 'ADMIN'   WHERE email = 'person@example.com';
```

Never run role changes through a normal user's Supabase JWT/PostgREST session;
the trigger deliberately blocks that path.
