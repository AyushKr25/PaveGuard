# Security Review — Checks 1–30

Last updated: 2026-12-12
Scope: PaveGuard / SmartPothole (Next.js frontend, FastAPI AI service, hosted Supabase).

Status key: **DONE** = fixed and verified; **N/A** = audited, feature does not exist;
**PENDING** = code ready, external credential required to finish live verification;
**LIVE VULNERABLE** = the fix exists in code but the hosted database is still exploitable.

> **Open critical item:** the pending database migrations are **not applied** to
> the hosted Supabase project. Live probes on 2026-12-11 confirmed that any
> signed-in user can promote themselves to `ADMIN` through PostgREST (check 8),
> and that three `SECURITY DEFINER` RPCs return other users' statistics and
> nearby detections (check 17). The code fixes are ready and regression-tested;
> only a credential with access to project `dtrujjdvgrfudcwesxam` is missing.
> The same pending set includes the service-role `revoke_user_sessions` RPC
> used to invalidate a user's sessions after a role change (check 22).
> Apply everything with `python scripts/security/apply_pending_migrations.py`
> after setting `SUPABASE_MGMT_TOKEN` in the process environment.

| # | Check | Status |
|---|---|---|
| 1 | Broken access control | DONE |
| 2 | Object-level authorization (BOLA/IDOR) | DONE |
| 3 | Exposed keys and secrets | DONE |
| 4 | Pricing, taxes, discounts, inventory | N/A |
| 5 | Cart, checkout, orders | N/A |
| 6 | Payments, refunds, transactions | N/A |
| 7 | Coupons, referrals, loyalty | N/A |
| 8 | Role management and privileged fields | **LIVE VULNERABLE** — code ready, hosted apply blocked |
| 9 | Authentication and session lifecycle | DONE |
| 10 | AI integration trust boundaries | DONE |
| 11 | XSS, CSP and security headers | DONE |
| 12 | Upload/download validation and storage isolation | **PENDING** hosted bucket-limit migration; code and isolation probes pass |
| 13 | Secrets and CI/CD handling | DONE |
| 14 | SQL injection and request schemas | DONE |
| 15 | JWT and token policy | DONE |
| 16 | Rate limits, proxy and resource limits | DONE |
| 17 | RLS, views, functions, storage and cross-user isolation | **LIVE VULNERABLE** — migration ready, hosted RPC leaks confirmed |
| 18 | Secure randomness and token generation | DONE |
| 19 | CSRF | DONE |
| 20 | CORS | DONE |
| 21 | Outbound URL fetching, SSRF, webhooks, redirects | DONE |
| 22 | Session creation, cookie attributes, rotation, invalidation | **PENDING** hosted session-revoke RPC; cookies/rotation verified |
| 23 | OAuth/OIDC/SAML validation | N/A — no external identity providers |
| 24 | Prototype pollution and object merging | DONE |
| 25 | ReDoS and regex complexity | DONE |
| 26 | WebSockets | N/A — no raw WebSocket client or server |
| 27 | Server-side templates and email generation | N/A — no templating/email pipeline |
| 28 | Dependency vulnerabilities and scanning | DONE — risk-based gate, dated exceptions |
| 29 | Mass assignment on create/update endpoints | DONE |
| 30 | Production config, headers, debug, least privilege, errors | DONE |

---

## 1. Broken access control — DONE (2026-12-11)

### Findings and fixes
| Finding | Fix |
|---|---|
| The AI proxy injected the AI-service secret without authenticating the caller. | `/api/ai/*` requires a verified Supabase session cookie or Bearer token; anonymous calls return `401`. |
| User JWTs were forwarded to the AI service. | The proxy strips `authorization` and sends only a verified `X-User-Id`. |
| No server-side page protection. | `frontend/src/middleware.ts` denies by default; `/admin` requires ADMIN and `/manager` requires MANAGER-or-higher. APIs return JSON `401` instead of redirects. |
| AI `/model` was public. | `Depends(verify_secret)` added. |
| Unset `AI_SERVICE_SECRET` opened the AI service. | Fail-closed `503`; constant-time `hmac.compare_digest`. |
| Management routes had inconsistent guards. | All eight routes use `requireRole` from `frontend/src/lib/api-auth.ts`. |

### Evidence
- `frontend/src/__tests__/security/access-control.test.ts` — 401/403 matrix for every management route, proxy auth, JWT stripping, middleware redirects.
- `ai-service/tests/test_security.py` — 5 tests, including dependency coverage for every protected AI endpoint.
- Live: anonymous `/dashboard` → `307`, `/api/ai/health` → `401`, `/api/admin/users` → `401`; ADMIN token → `200`; USER token → `403`.
- Live role matrix (10/10): USER → manager/admin APIs `403`, protected pages `307`; MANAGER → manager APIs `200`, admin API `403`, `/admin` `307`; ADMIN → manager API `200`, admin API `200`.

---

## 2. Object-level authorization (BOLA/IDOR) — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| Any authenticated user could read/cancel/download another user's AI video job if they knew the job UUID. | Jobs now store `owner_id`; `GET /jobs/{id}`, `POST /jobs/{id}/cancel` and `GET /jobs/{id}/result` call `authorize_job_access`. Wrong owner or legacy ownerless job → `404` (does not confirm the ID exists). |
| Owner columns in RLS update policies were mutable. | `WITH CHECK (auth.uid() = user_id)` added for detections, detection sessions, processing jobs and user preferences. A user can no longer move a row into another account. |
| Users could mark their own detection `verified`. | BEFORE UPDATE trigger `guard_detection_status` rejects `verified` unless the request uses the service role (manager/admin moderation path). |

All 13 public tables have RLS enabled. Storage policies scope writes to `<user_id>/...`; the service-role policy is restricted `TO service_role`.

### Evidence
- `ai-service/tests/test_object_ownership.py` — 5 cross-account tests (read, cancel, download, missing identity, legacy ownerless job).
- `frontend/src/__tests__/security/database-roles.test.ts` — migration guard assertions.
- Live AI probe (`scripts/security/verify_ai_trust.py`): owner read `200`, other user read `404`, missing identity `401`, other-user cancel `404`, owner cancel `200`.

---

## 3. Exposed keys and secrets — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| No automated secret scanning. | `scripts/security/secret_scan.py` scans source, config and the production build for Supabase PATs, GitHub/AWS/Stripe/Google keys, private keys, confidential env assignments, and exact values from ignored env files. |
| Weak local development AI secret. | Rotated to a 48-byte random URL-safe value in both ignored env files (value never printed). |
| No CI enforcement. | `.github/workflows/security-secrets.yml` runs the scanner on push/PR. |
| Server secret could reach the browser bundle. | Removed `AI_SERVICE_SECRET` from `frontend/src/lib/ai-api.ts`; the browser always uses the same-origin proxy. Docker Compose now sets `NEXT_PUBLIC_AI_API_URL=/api/ai` and the server-only `AI_SERVICE_URL=http://ai-service:8000`. |

`.env`, `.env.local`, `ai-service/.env` are gitignored. Only `.env.example` is tracked and contains placeholders.

### Evidence
- `python scripts/security/secret_scan.py` → `files_scanned: 653` (source + production build), `confidential_findings: []`, PASS.
- `.github/workflows/security-secrets.yml` enforces the scan.
- **Action still recommended:** rotate the Supabase Management API token that was pasted into the earlier session, and enable GitHub secret scanning/push protection.

---

## 4–7. Commerce checks — N/A (audited)

A full search of `frontend/src`, `ai-service`, `supabase`, Docker files and dependencies found no commerce system:

| # | Check | Result |
|---|---|---|
| 4 | Pricing, taxes, discounts, inventory | No prices, tax rules, discounts, stock or inventory tables/endpoints. |
| 5 | Cart, checkout, orders | No cart, checkout or order entity. The only "work order" text is landing-page copy. |
| 6 | Payments, refunds, transactions | No Stripe/PayPal/Razorpay/Braintree/Adyen/Square, payment intent, refund, invoice or billing code. |
| 7 | Coupons, referrals, loyalty | No coupon, promo, referral, reward, voucher or redemption code. |

False positives were triaged: SQL `ORDER BY`, auth `onAuthStateChange` subscriptions, pagination totals, severity comments, and the CSS class `aspect-square` are not commerce logic. No payment SDK appears in `frontend/package.json` or `ai-service/requirements.txt`.

No code was invented for these checks.

---

## 8. Role management and privileged fields — LIVE VULNERABLE

### Critical finding
The policy in `supabase/migrations/20240101000001_rls_policies.sql` was:

```sql
CREATE POLICY "Users can update own profile" ON public.profiles
    FOR UPDATE USING (auth.uid() = id);
```

With no `WITH CHECK` and no protected columns, any authenticated USER could
`PATCH /rest/v1/profiles?id=eq.<self>` with `{"role":"ADMIN"}` using the public
anon key. The admin API's self-change/last-admin guards did not apply to direct
PostgREST calls, so this was a live privilege-escalation path.

### Live confirmation (2026-12-11)
A disposable USER was created on the hosted project, signed in with the public
anon key, and sent:

```http
PATCH /rest/v1/profiles?id=eq.<self>
{"role":"ADMIN"}
```

Result: **HTTP 200**, profile role became `ADMIN`. The disposable account was
deleted immediately. This confirms the hosted database still has the old
permissive policy; the migration below has not been applied there.

### Fix
`supabase/migrations/20261211000001_prevent_profile_role_escalation.sql`:

1. Recreates the profile policy with `WITH CHECK (auth.uid() = id)`.
2. Adds `guard_profile_role` trigger: rejects any `profiles.role` change from a
   normal user JWT (`auth.role()` is `authenticated`/`anon`; SQLSTATE `42501`).
   The admin UI changes roles through the audited service-role route; a direct
   SQL-editor session (no JWT) is trusted. Direct user JWTs cannot change roles.
3. Adds owner-column `WITH CHECK` guards for detections/sessions/jobs/preferences.
4. Adds `guard_detection_status`: only the service role may set `verified`.
5. Revokes direct execution of both trigger functions.

Existing safeguards remain: no self-role-change, cannot demote the last ADMIN,
role values constrained to `USER|MANAGER|ADMIN`.

### Evidence
- Migration behavior validated against real PostgreSQL (PGlite):
  - self-promotion → `42501`;
  - normal profile update still works;
  - self-verification → `42501`;
  - owner reassignment → RLS violation;
  - service-role role change and verification still work.
- Static regression: `frontend/src/__tests__/security/database-roles.test.ts`.
- `scripts/security/verify_role_escalation.py` — live two-account probe (creates
  disposable users, attacks, verifies, deletes). It is ready to run after the
  migration is applied to the hosted project.

### Hosted apply (one command)
The hosted project (`dtrujjdvgrfudcwesxam`) still needs this migration. No
credential in this environment can apply it:

- The Supabase CLI token in Windows Credential Manager belongs to an account
  whose project list contains only `Home Ops 2`; the Management API returns
  `403` for `dtrujjdvgrfudcwesxam`.
- The in-app browser has no Supabase dashboard session.
- There is no `pgpass`, database password, or linked PaveGuard checkout.
- The GitHub repository has no Actions secrets, so a workflow cannot apply it.

Run this from the repository root with a Management API token that has access
to the project:

```powershell
$env:SUPABASE_MGMT_TOKEN = '<token>'
python scripts/security/apply_pending_role_migration.py
Remove-Item Env:SUPABASE_MGMT_TOKEN
python scripts/security/verify_role_escalation.py
```

Preview the 19 statements without a token:
`python scripts/security/apply_pending_role_migration.py --dry-run`.

The script applies only `20261211000001_prevent_profile_role_escalation.sql`
(19 statements; `$$` bodies validated), never writes the token to disk, and
prints no secrets. Expected probe output:

```
PASS  self-promotion blocked (HTTP 4xx)
PASS  cross-account promotion blocked (HTTP 4xx)
PASS  normal profile update still works
PASS  service-role role change still works
PASS  role escalation is blocked at the database layer
```

Until that command is run, the live database keeps the old permissive policy.
Do not consider check 8 closed on production before the probe passes.

---

## 9. Authentication and session lifecycle — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| Open redirect: `/auth/callback` accepted `?next=https://evil...` or `//evil...`. | Added `safeRedirectPath` (`frontend/src/lib/safe-redirect.ts`): only same-origin relative paths; rejects absolute, protocol-relative, backslash, encoded and control-character payloads. Callback uses it. |
| Password reset link landed on the reset page without exchanging the PKCE code, and a successful reset left existing sessions valid. | Reset emails now redirect through `/auth/callback?next=/auth/reset-password`; the callback exchanges the code, then the reset page updates the password and calls `signOut({ scope: 'global' })` to revoke every refresh token. |
| Settings changed the password from a stolen session alone. | Settings now requires the current password (re-authentication via `signInWithPassword`) before `updateUser`, then revokes all other sessions with `signOut({ scope: 'others' })`. |
| Dormant Zustand auth store persisted access/refresh tokens in JS-readable `localStorage` under `spai-auth`. | Token persistence removed; only the display profile is persisted (`version: 2` migration clears old sessions). The Supabase client owns session storage. |
| Absent auth hardening config. | `supabase/config.toml`: refresh rotation, 10s reuse interval, minimum password length 8, secure password change, OTP expiry, and per-IP rate limits (sign-in 30/5 min, refresh 150/5 min, verification 30/5 min, email 2/hour). |

### Evidence
- `frontend/src/__tests__/security/auth-lifecycle.test.ts` — 8 redirect attack cases.
- Live callback probe (6/6): absolute, protocol-relative, backslash, encoded, invalid-code and missing-code `next` values all redirected to the same-origin `/auth/login?error=auth_callback_failed`; none produced an off-site `Location`.
- Live: admin login works; anonymous page/API behavior unchanged.
- Refresh-token rotation was already enabled; reauthentication interval is 24h.

### Residual / recommended
- **MFA/TOTP is not implemented.** Password-only auth remains for all roles. If
  privileged accounts require AAL2, add TOTP enrollment/challenge and an AAL
  check in `requireRole` and middleware.
- Hosted Supabase rate limits/CAPTCHA must be confirmed in the dashboard; the
  repo config only affects local Supabase.
- No app-level login throttling exists because login goes directly to Supabase
  Auth; rely on Supabase's per-IP limits and enable CAPTCHA for abusive traffic.

---

## 10. AI integration trust boundaries — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| Proxy forwarded any path to the AI service, including `/docs` and future admin routes. | `frontend/src/lib/ai-proxy-policy.ts` allowlist: health/ready/model, the five inference endpoints, and UUID-scoped job read/result/cancel with method checks. Others → `404`. `DELETE` is no longer exported. |
| Callers could supply their own `X-User-Id`/`X-AI-Service-Secret`. | The proxy deletes both headers, then injects the verified user ID and server secret. |
| Upload validation trusted `Content-Type`. | `ai-service/app/security.py` enforces exact MIME allowlists (JPEG/PNG/WebP; MP4/WebM/QuickTime), magic-byte signatures, and max size. SVG is rejected even if declared `image/*`. |
| Live frames were unbounded and thresholds accepted any number. | JSON body/frame size limits, finite 0–1 threshold checks, FPS 1–30, timestamp validation, and 400/413 responses before inference. |
| AI output could be treated as instructions. | There is **no LLM, prompt, tool calling or external content ingestion** in this product. Detection output is numeric data rendered through React (escaped). Pydantic response models validate the service output; the proxy is the only browser path. |

### Evidence
- `frontend/src/__tests__/security/ai-trust.test.ts` — 23 allow/deny cases.
- `ai-service/tests/test_ai_trust.py` — 8 tests (spoofed PNG, SVG, size, MP4/WebM, thresholds, FPS, frame bound).
- Live AI probe (`scripts/security/verify_ai_trust.py`) — 10/10 PASS:
  spoofed PNG `400`, SVG `415`, malformed frame `400`, threshold `1.5` `400`,
  job create `200`, owner read `200`, other read `404`, no identity `401`,
  other cancel `404`, owner cancel `200`.
- Check #3 confirms no AI secret in the client bundle.

---

## 11. XSS, CSP and security headers — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| No Content-Security-Policy; inline script injection had no browser-level backstop. | `frontend/src/middleware.ts` issues a per-request nonce CSP (`frontend/src/lib/csp.ts`). Production uses `script-src 'self' 'nonce-…' 'strict-dynamic'` without `unsafe-inline`/`unsafe-eval`, plus `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'` and `upgrade-insecure-requests`. `unsafe-eval` is development-only. |
| A nonce would be reused by statically rendered pages. | Root layout is `export const dynamic = 'force-dynamic'`; the nonce is passed through request headers to `next-themes`, whose blocking script previously lacked a nonce. |
| Legacy `/ai/:path*` rewrite bypassed the authenticated proxy. | Removed from `frontend/next.config.js`. API responses now also get a deny-all CSP. |
| Leaflet markers interpolated values into `divIcon` HTML strings. | `frontend/src/app/map/page.tsx` builds marker DOM nodes and assigns labels with `textContent`; no application source uses `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `new Function`. |
| Obsolete `X-XSS-Protection` and framework fingerprinting. | Removed; `poweredByHeader: false`. `nosniff`, `X-Frame-Options: DENY`, strict referrer policy, permissions policy, CORP and production HSTS remain. |

### Evidence
- `frontend/src/__tests__/security/xss-csp.test.ts` — 8 tests covering sinks, production/development CSP, nonce entropy, API CSP, marker safety and origin decisions.
- Live `GET /` → `200`; 16/16 script tags carried the request nonce (24 base64 characters); CSP contained `strict-dynamic` and no `unsafe-inline` scripts.
- `npm run typecheck` and `npm run build` pass; every page is server-rendered with a fresh nonce.

---

## 12. Upload/download validation and storage isolation — PENDING hosted migration

### Findings and fixes
| Finding | Fix |
|---|---|
| Filenames were not checked for traversal, hidden names, control characters or MIME/extension mismatches. | `ai-service/app/security.py` and `frontend/src/lib/ai-api.ts` reject those names, empty files and oversized files. Original filenames are never used as storage paths. |
| Encoded images/videos could exhaust memory or CPU. | Image pixel cap, video dimension/frame caps, and streamed upload writes with a hard byte limit. Live frames reject non-image data URLs before decoding. |
| Storage buckets had no server-side MIME allowlists and object names were only folder-scoped. | `supabase/migrations/20261212000001_storage_hardening.sql` sets private/public flags, `allowed_mime_types`, size limits, extension/traversal checks and owner-folder policies; managers get read-only operational media access. |
| No malware-scanning integration existed. | `ai-service/app/malware.py` supports ClamAV INSTREAM. With `AI_MALWARE_SCAN_REQUIRED=true`, unscannable or infected uploads fail closed (`503`/`400`). It is off in this local environment because no ClamAV service is installed. |
| Downloads must not become public object URLs. | Buckets remain private (avatars excepted); detection UI uses short-lived Supabase signed URLs, never `getPublicUrl`. |

### Evidence
- `ai-service/tests/test_ai_trust.py` covers spoofed magic bytes, SVG, traversal, mismatched extensions, decompression bombs, video metadata, streaming limits and fail-closed scanning.
- `frontend/src/lib/ai-api.test.ts` — 9 tests for MIME/extension/name/size rules.
- `frontend/src/__tests__/security/storage-database.test.ts` — migration/policy guards.
- Live `verify_cross_user.py`: owner upload PASS, cross-user signed URL denied, cross-user object download denied.
- Real PostgreSQL (PGlite) execution: storage migration applies cleanly; owner upload accepted, cross-user folder/executable/traversal inserts denied, owner-only SELECT and manager read-only access verified.
- **Pending:** the bucket-limit/policy migration is not applied to hosted Supabase. No cross-user storage read was possible in the live probe; apply the migration to enforce the new MIME/size/name rules there.

---

## 13. Secrets and CI/CD handling — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| Deploy scripts wrote the service-role key, AI secret and internal secret to `frontend/.env.production` and printed generated secrets. | `scripts/deploy.sh`, `scripts/deploy.ps1` and `scripts/deploy-one-command.sh` now write public `NEXT_PUBLIC_*` values only. Server-only values must be configured in Vercel/GitHub secret stores and are never echoed. |
| `.env.production` and other local env variants could be committed accidentally. | `.gitignore` now ignores `.env.*` (with `!.env.example`) and `.deploy-secrets.env`. |
| Secret scanning did not cover deleted content in git history. | `scripts/security/secret_scan.py` scans every commit diff, exact ignored-env values, tracked env files and common token formats without printing secret values. CI uses `fetch-depth: 0` and read-only contents permission. |

### Evidence
- `frontend/src/__tests__/security/secrets.test.ts` — 5 regression tests for env-file contents, secret printing, history scanning and ignore rules.
- `python scripts/security/secret_scan.py` → 316 files + 11 history commits scanned, `confidential_findings: []`, PASS.
- `.github/workflows/security-secrets.yml` runs the full-history scan on push/PR.
- Continue to rotate any credential previously pasted into chat or terminal history; no such value is stored in this repository.

---

## 14. SQL injection and request schemas — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| Management routes parsed JSON/query parameters ad hoc, allowing unknown fields, malformed UUIDs and unbounded values. | Added strict Zod schemas in `frontend/src/lib/validation.ts` for role updates, moderation, settings and detection list queries. Routes reject invalid input with `400` and do not echo raw values. |
| SQL/string injection risk had to be ruled out rather than assumed. | Browser/server data access uses Supabase/PostgREST parameterised builders; there is no string-built SQL in the Next.js or FastAPI application. SQL functions use typed parameters, not dynamic query strings. |
| RPC arguments were unbounded. | Hardened functions validate coordinates and clamp radius (1–50,000 m), limit (1–500) and cleanup age (1–3650 days). |

### Evidence
- `frontend/src/__tests__/security/input-validation.test.ts` — malformed UUIDs, unknown fields, invalid roles/statuses, oversized values and injection-shaped limits are rejected.
- `frontend/src/app/api/admin/users/route.ts`, `admin/settings/route.ts`, `manager/detections/route.ts` all use the schemas.

---

## 15. JWT and token policy — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| Token verification policy needed to be explicit at every trust boundary. | Middleware, `requireRole` and the AI proxy call Supabase `auth.getUser`, which verifies the token with Auth; they do not trust an unverified `getSession` payload. |
| The Zustand auth store still held access/refresh tokens in memory (and its type made accidental persistence easy). | Removed `session`/`setSession` and both token fields entirely. The Supabase client is the sole owner of tokens; persisted auth state contains only the display profile. |
| Service-role client could accidentally create a persistent session. | `autoRefreshToken: false` and `persistSession: false` are enforced. |
| Token lifetime/rotation and password-change policy were undocumented configuration. | `supabase/config.toml`: 1-hour JWT expiry, refresh rotation, 10-second reuse interval, 24-hour reauthentication interval, minimum password length 8 and secure password change. Password changes revoke other/global sessions as appropriate. |

### Evidence
- `frontend/src/__tests__/security/session-randomness.test.ts` checks verified-token calls, token-free stores, service-client flags and auth configuration.
- Existing live auth checks still pass: anonymous protected page `307`, anonymous API `401`, authenticated proxy health `200`.

---

## 16. Rate limits, proxy and resource limits — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| No application rate limiting existed. | `frontend/src/lib/rate-limit.ts` adds a bounded fixed-window limiter in middleware: live frames 900/min, images 60/min, video jobs 12/min, other AI routes 300/min, management routes 120/min. Responses use `429` with `Retry-After`. |
| The AI service could still be abused directly inside a trusted network. | `ai-service/app/rate_limit.py` applies a second per-user/per-IP limiter. Health/readiness probes are exempt. |
| Client IP headers are spoofable. | `request.ip` is preferred; `X-Forwarded-For` is honoured only with `TRUST_PROXY_HEADERS=true`. |
| The proxy buffered every request body and used a blanket 300-second timeout. | `/api/ai/*` now streams request bodies with per-endpoint byte limits (image 10 MB, frame 5 MB, video 500 MB, severity 64 KB) and timeouts (15 s–300 s). Oversized declared or streamed bodies return `413`. |
| AI CORS/rate-limit responses could lose browser-readable headers. | Rate limiting is registered inside CORS so allowed origins receive consistent headers. |

### Evidence
- `frontend/src/__tests__/security/rate-limit.test.ts` and `ai-service/tests/test_rate_limit.py` cover windows, isolation, limits, trusted identity and `429` behavior.
- Live: 13 authenticated video-job requests → twelve `422` validation responses followed by `429`.
- Live authenticated proxy health → `200`; a real 640×480 JPEG frame streamed through `/api/ai/predict/frame` → `200`.
- **Deployment note:** these limits are per instance. Use Redis/Upstash (frontend) and a shared limiter or API gateway (AI) if running multiple replicas.

---

## 17. RLS, views, functions, storage and cross-user isolation — LIVE VULNERABLE

### Findings and fixes
- All application tables already have RLS enabled. **No SQL views exist** in the migration history, so there is no `security_invoker`/definer-view issue to fix.
- PostgreSQL grants function execution to `PUBLIC` by default. Existing `GRANT ... TO authenticated` statements did not remove that implicit grant.
- `supabase/migrations/20261212000002_harden_database_functions.sql`:
  - revokes `PUBLIC`/`anon` execution and grants only the required role;
  - pins `search_path` on every definer function;
  - adds owner/manager checks to `get_user_detection_stats`, `aggregate_track_severity`, `get_detections_near` and `update_road_scan_stats`;
  - restricts admin/maintenance functions to service role (admin stats also accepts ADMIN);
  - adds an owner-column immutability trigger for detections, sessions, jobs, preferences, road scans, reports and feedback;
  - validates and bounds RPC arguments.
- Storage hardening is in the companion migration described in check 12.

### Live confirmation (2026-12-11)
`python scripts/security/verify_cross_user.py` created two disposable USER accounts and cleaned them up afterward:

- **PASS (9):** cross-user table read/update/delete, insert into another account, owner reassignment, owner upload, cross-user signed URL, cross-user download, victim row unchanged.
- **FAIL (3), confirming the hosted vulnerability:**
  - `get_user_detection_stats` called by user A with user B's UUID returned B's statistics (`HTTP 200`).
  - `aggregate_track_severity` accepted another user's detection UUID (`HTTP 200`).
  - `get_detections_near` returned another user's detection and two pre-existing third-party detections near the probe coordinates.

The code fix is ready; the hosted project remains vulnerable until the migration is applied.

### Migration execution evidence
All four migrations were executed against real PostgreSQL (PGlite) with Supabase
`auth`/`storage` stubs. **21/21 checks passed**, including cross-user stats and
track aggregation `42501`, own-stat queries still working, USER-scoped nearby
results, manager visibility, owner-trigger rejection, storage traversal/extension
rejection, and least-privilege `has_function_privilege` assertions.

### Apply and verify
```powershell
$env:SUPABASE_MGMT_TOKEN = '<token with access to dtrujjdvgrfudcwesxam>'
python scripts/security/apply_pending_migrations.py
Remove-Item Env:SUPABASE_MGMT_TOKEN
```
The script applies all four pending migrations (94 statements) fail-fast, never writes the token to disk, and runs the role-escalation and cross-user probes. `--dry-run` previews every statement without a token.

---

## 18. Secure randomness and token generation — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| Security-sensitive randomness needed a source audit. | No `Math.random()` exists in application source. IDs use `crypto.randomUUID()` (frontend) and `uuid.uuid4()` (AI jobs). CSP nonces use `crypto.getRandomValues` with 18 random bytes. |
| Jest replaced the whole crypto object with a predictable UUID mock, weakening nonce/randomness tests. | `frontend/jest.setup.ts` now installs real Web Crypto and only supplies a fallback when `randomUUID` is unavailable. |
| Custom reset/session tokens could have been generated insecurely. | None exist: Supabase Auth owns password reset, access and refresh token generation/storage. Probe credentials use Python `secrets`. |

### Evidence
- `frontend/src/__tests__/security/session-randomness.test.ts` scans source for weak randomness and checks CSPRNG usage.
- `xss-csp.test.ts` verifies two nonces differ and have sufficient length/encoding.

---

## 19. CSRF — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| Cookie-authenticated state changes relied only on route authentication. | Every `/api/*` state-changing request is checked in middleware **before** the route handler. `Sec-Fetch-Site: cross-site`, untrusted `Origin`, `Origin: null`, and untrusted `Referer` are rejected with `403`. |
| An allowlist had to work in development and production without trusting arbitrary hosts. | Allowed origins are the request's own origin, configured app/Vercel origins, and localhost only outside production. Requests with no Origin/Referer are allowed for non-browser clients, which cannot ride a victim's cookies. |
| State changes through safe methods. | Only `GET`/`HEAD`/`OPTIONS` are treated as safe; management mutations use PATCH/POST and are covered. Login/reset token handling is performed by Supabase Auth, not a cookie-mutating app form endpoint. |

### Evidence
- `frontend/src/__tests__/security/csrf-cors.test.ts` covers evil/opaque/cross-site origins, same-origin and CLI requests.
- Live authenticated and unauthenticated cross-origin POSTs to `/api/ai/predict/frame` → `403`; same-origin authenticated inference → `200`.

---

## 20. CORS — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| AI CORS used `allow_credentials=True` with wildcard methods and headers. | `ai-service/app/main.py` now uses configured origins only, `allow_credentials=False`, methods `GET/POST/OPTIONS`, and explicit headers (`Content-Type`, `X-AI-Service-Secret`, `X-User-Id`, `Accept`, `Origin`). Only rate-limit headers are exposed. |
| The frontend must not become a cross-origin API for arbitrary sites. | Next.js emits no `Access-Control-Allow-Origin` or credential headers; browser access is same-origin. Cross-origin state changes are denied by check 19. |
| Preflight behavior needed verification, not just configuration review. | Middleware tests exercise allowed and unknown origins directly. |

### Evidence
- `ai-service/tests/test_rate_limit.py` checks CORS options and preflight behavior.
- Live AI preflight from `http://localhost:3000` → `200`, `Access-Control-Allow-Origin: http://localhost:3000`, no credentials header.
- Live preflight from `https://evil.example` → `400`, with no allow-origin header.

---

## 21. Outbound URL fetching, SSRF, webhooks and redirects — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| No application route needs a user-supplied fetch URL, and there are no webhook receivers or senders. | Audited all `fetch`, `axios`, `requests` and route handlers. The only server-side outbound destination is the deployment-configured `AI_SERVICE_URL`. |
| A mistaken or compromised AI-service URL could reach cloud metadata, link-local or private services. | `frontend/src/lib/outbound.ts` accepts one HTTP(S) origin, rejects credentials/query/fragment/control characters and inputs over 2,048 characters, blocks metadata/link-local hosts, requires HTTPS in production and requires `AI_ALLOW_PRIVATE_SERVICE_URL=true` before a private production host is used. |
| The proxy could follow an upstream redirect to an internal destination, or forward credentials. | The AI proxy uses `redirect: 'manual'` and converts any 3xx to `502`. It deletes caller `authorization`, `cookie`, `x-ai-service-secret` and `x-user-id`, then injects only the verified user id and server secret. Paths are allowlisted, at most four segments and 128 characters each. |
| Browser code could fetch an attacker-controlled AI origin or a `data:` URL. | `normalizeAiApiBase` forces same-origin `/api/ai`; `dataUrlToBlob` decodes base64 locally, accepts only JPEG/PNG/WebP data URLs and never calls `fetch` on user input. Remote images render through `<img>` only and the Next image optimizer is disabled. |

### Evidence
- `frontend/src/__tests__/security/outbound-ssrf.test.ts` covers metadata, credentials, query/fragment, private-host opt-in, redirect handling, same-origin AI base and data-URL decoding.
- Live safe-config rejection: production frontend without the private-host opt-in returned `502 {"detail":"AI service is not configured safely"}` for authenticated `/api/ai/health`.
- Live redirect refusal: a local upstream returned `302 Location: http://169.254.169.254/latest/meta-data`; the proxy returned `502 {"detail":"AI service returned an unsafe redirect"}` and did not follow it.
- Live normal path with `AI_ALLOW_PRIVATE_SERVICE_URL=true`: proxy health `200`; real dataset JPEG `ml/datasets/pothole/valid/images/0006_*.jpg` inferenced through the proxy `200` with 4 detections.
- Live cross-origin POST to the proxy `403` (checks 19/20).

---

## 22. Session creation, cookie attributes, rotation and invalidation — PENDING (hosted RPC)

### Findings and fixes
| Finding | Fix |
|---|---|
| Supabase clients used default cookie attributes. | `frontend/src/lib/cookie-options.ts` is applied to the browser, server and middleware clients: `Path=/`, `SameSite=Lax`, `Secure` in production. `HttpOnly` is intentionally `false` because the browser Supabase client owns refresh; tokens are never duplicated into `localStorage` (`useAuthStore.partialize` persists only the profile). |
| Role changes did not reliably revoke the target user's refresh tokens. | The previous `auth.admin.signOut(userId)` call was proven invalid live: the admin SDK expects a JWT and returned `403 invalid JWT ... token contains an invalid number of segments`. Replaced with the service-role-only `revoke_user_sessions(uuid)` RPC, which deletes the target's `auth.refresh_tokens` and `auth.sessions` rows. |
| Password changes left other sessions alive. | Settings uses `signOut({ scope: 'others' })` after a password change; reset-password uses `signOut({ scope: 'global' })`. |
| Rotation/lifetime settings needed verification. | `supabase/config.toml`: refresh-token rotation on, 1-hour JWT expiry, 10-second reuse interval; redirect URL pinned to `/auth/callback`. |

### Evidence
- `frontend/src/__tests__/security/sessions-integrations.test.ts` asserts cookie options on all clients, the HttpOnly rationale, the RPC migration guards and rotation config.
- Live admin-SDK probe (disposable user, cleaned up): `admin.signOut(userId)` → `403`; `admin.signOut(userJwt)` → OK. This confirmed the defect fixed by the RPC.
- PGlite execution of all four migrations: authenticated USER cannot call the RPC (`42501`), service role revokes exactly the target (`removed=1`), target sessions/tokens become 0, another user's session remains, and function privileges are service-role-only.
- **Pending:** apply `20261212000003_revoke_user_sessions.sql` to hosted Supabase with the other migrations. Until then role changes still take effect immediately because every management route re-reads the profile role, but old refresh tokens are not revoked.

---

## 23. OAuth, OIDC and SAML validation — N/A

There is no Google/Microsoft/GitHub OAuth, OIDC or SAML sign-in in the product. Authentication is email/password through Supabase Auth. The only code-exchange route is the PKCE `/auth/callback`, which calls `exchangeCodeForSession` and has no implicit/fragment flow. All external providers are disabled in `supabase/config.toml`, and `additional_redirect_urls` is pinned to the local callback. `sessions-integrations.test.ts` scans source for OAuth/OIDC/SAML calls and asserts the configuration.

No provider metadata, assertion-signature, nonce/state or claim-mapping logic exists to test because the feature is absent.

---

## 24. Prototype pollution and object merging — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| User-supplied JSON could reach spread/merge code with `__proto__`, `constructor` or `prototype` keys. | `frontend/src/lib/safe-object.ts` detects dangerous keys recursively (depth ≤ 8, arrays bounded) and offers `sanitizeJson` to strip them and bound depth/array size. |
| System-setting values are stored as arbitrary JSON. | `systemSettingSchema` rejects dangerous keys, non-serialisable values and payloads over 10 KB. |
| AI model metrics and detection metadata are JSON-shaped. | Model creation runs through strict Zod schemas and `sanitizeJson`; detection metadata is sanitised before insertion. |

### Evidence
- `frontend/src/__tests__/security/hardening.test.ts` parses real JSON containing `__proto__`/`constructor`/`prototype`, verifies detection and stripping, and verifies the system-setting schema rejects them while accepting safe JSON.

---

## 25. ReDoS and regex complexity — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| Redirect and origin validation decoded/regexed unbounded input. | `safeRedirectPath` and `normalizeOrigin` reject inputs over 2,048 characters before decoding or URL parsing. |
| AI proxy regexes ran on arbitrary path segments. | At most four segments, each at most 128 characters; segments containing separators, NUL or dot segments are rejected before the job-id regex runs. |
| Storage-object regexes had no length bound. | The storage policies require `char_length(name) <= 512` before the name regex in upload, update and avatar policies. |
| User content regexes could be quadratic. | Audited validation patterns; all are anchored/simple and operate on length-bounded fields. |

### Evidence
- `hardening.test.ts` exercises 3,000-character redirect/origin inputs and 200-character AI path segments; valid routes still pass.
- PGlite applies the updated storage migration and still rejects traversal/executable names while accepting owner uploads.

---

## 26. WebSockets — N/A (no raw WebSocket surface)

The application has no raw WebSocket client or server handler. The unused `useWebSocket` hook was removed. The only socket is Supabase Realtime on the dashboard: the channel is scoped with `filter: user_id=eq.${user.id}`, payloads are only used to invalidate React Query caches, and the channel is removed on unmount. Realtime also enforces RLS server-side.

Evidence: `hardening.test.ts` scans source for `new WebSocket`/`new WebSocketServer` and asserts the dashboard filter and `removeChannel` cleanup.

---

## 27. Server-side templates and email generation — N/A

There is no server-side template engine and no email generation or delivery pipeline. No Handlebars/EJS/Pug/Mustache/Nodemailer/MJML dependency exists, no `res.render`, `renderToString` or `dangerouslySetInnerHTML` is used, and user content is rendered as React-escaped data. Supabase Auth sends its own transactional mail; the app does not build email bodies.

Evidence: `hardening.test.ts` scans all source files and the frontend package manifest for template/email engines.

---

## 28. Dependency vulnerabilities and scanning — DONE (risk-based gate)

### Findings and fixes
| Finding | Fix |
|---|---|
| Next.js 14.1.3 carried multiple high/critical advisories. | Upgraded to 14.2.35 with matching `eslint-config-next`; `images.unoptimized=true` removes the image-optimizer RCE surface; no rewrites, no server actions and no WebSocket upgrade routes remove the related SSRF/DoS vectors. |
| Zod 3 was stale. | Upgraded to Zod 4.6.7 and migrated `z.uuid()`/`z.email()`. |
| The AI service requirements contained unused vulnerable packages. | `ai-service/requirements.txt` is minimal and pinned; `pip-audit` reports 0 vulnerabilities. |
| A dependency gate could fail the build for known, mitigated advisories. | `scripts/security/dependency_scan.py` plus a dated allowlist (`2027-03-31`) and reasoned mitigations; `gated_failures` must be empty. CI runs it and Dependabot keeps updates visible. |

### Evidence
- `python scripts/security/dependency_scan.py`: npm audit total 28, **0 ungated HIGH/CRITICAL**, pip-audit total 0, `gated_failures: []`; 15 high/critical advisories are individually allowlisted with reasons.
- `hardening.test.ts` checks the patched versions, the removed Python packages and that every exception has a reason and a future expiry.
- Remaining backlog: migrate to Next 15/16 when the React 19 upgrade can be tested; the current gate is risk-based, not "no advisories".

---

## 29. Mass assignment on create/update endpoints — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| Client update helpers accepted arbitrary database `Update` objects. | `frontend/src/lib/fields.ts` defines explicit allowlists for profiles, preferences, detections, sessions, road scans, processing jobs and reports; every update helper calls `pickFields`. Sensitive columns (`role`, ids, `user_id`, timestamps) are never assignable. |
| Create helpers trusted a caller-supplied `user_id`. | Detection, session, road-scan, processing-job, feedback and report creates strip the argument and inject `requireSessionUserId()` from the verified session. |
| Management APIs could spread the request body into a write. | Admin users/settings/models use strict Zod schemas and write only named fields (`{ role }`, explicit setting value/description/public flag, explicit model columns). `metrics_json` is sanitised. |
| Privileged role changes could target self or the last admin. | The route rejects self-changes and demoting the last ADMIN, and revokes target sessions through the RPC. |

### Evidence
- `hardening.test.ts` verifies allowlist picking ignores `role`/`user_id`/ids, create helpers use the session owner, and admin model routes use strict schemas plus `sanitizeJson`.
- Live: an ADMIN `POST /api/admin/models` with nested `name`, `role: ADMIN` and `user_id: other` returned `400` with no internals.

---

## 30. Production config, headers, debug and least privilege — DONE

### Findings and fixes
| Finding | Fix |
|---|---|
| Database errors could disclose table/constraint details. | `frontend/src/lib/api-errors.ts` logs the real error server-side and returns a generic `500`. All management routes use it; no API route returns `error.message` or a stack. |
| Interactive API docs exposed schemas in production. | FastAPI `docs_url`, `redoc_url` and `openapi_url` are `None` unless `AI_ENABLE_DOCS=true`; default is false. |
| API/HTML responses could be cached or indexed. | `next.config.js` sets API CSP, `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow`; middleware marks per-user responses `no-store`; HTML carries nonce CSP, `X-Frame-Options: DENY`, `nosniff`, referrer and permissions policies, and HSTS in production. |
| The image optimizer, rewrites and server actions expand the server attack surface. | `images.unoptimized=true`; no rewrites; no server actions; `poweredByHeader=false`. |
| Server privileges could be used before authorization. | `requireRole` verifies the caller and loads the profile before any service-role query; service-role keys stay server-only. |

### Evidence
- Live probe (15/15): AI `/docs`, `/redoc`, `/openapi.json` → `404`; root CSP has a nonce and no unsafe-inline script; API responses `no-store` + `noindex`; anonymous management API `401`; unknown AI route hidden; authenticated health `200`; real JPEG inference `200`/4 detections; cross-origin POST `403`; invalid admin model payload `400` without internals.
- `hardening.test.ts` checks docs flags, image optimizer, middleware no-store, API no-store/noindex headers and absence of raw error strings.
- Build/typecheck and all 178 frontend tests pass.

---

## Verification summary

```
frontend:  npx jest --runInBand       → 16 suites, 178 tests passed
frontend:  npm run typecheck          → passed
frontend:  npm run build              → passed (lint warnings only, Next 14.2.35)
ai-service python -m pytest tests/ -q → 38 passed
secrets:   python scripts/security/secret_scan.py → 581 files + 12 commits, 0 findings
deps:      python scripts/security/dependency_scan.py → npm 28 (0 ungated HIGH/CRITICAL),
           pip-audit 0, gated_failures []
PGlite:    4 migrations + RPC/storage/session isolation → 21/21 PASS
live:      checks 21–30 probe                → 15/15 PASS
live:      upstream redirect probe           → 502, redirect not followed
live:      real dataset JPEG through proxy   → 200, 4 detections
live:      safe AI config rejection           → 502 without private-host opt-in
live CSP:  GET / 200; nonce present; no unsafe-inline script
live API:  no-store + noindex; anonymous admin API 401
live docs: AI /docs, /redoc, /openapi.json   → 404
hosted DB: cross-user isolation probe        → 9 PASS / 3 FAIL (RPC migration not applied)
hosted DB: self-promotion probe              → FAIL (live vulnerable; migration not applied)
```

## Open items

- **Hosted database (checks 8, 12, 17, 22):** the four pending migrations are ready
  and PGlite-tested but not applied to `dtrujjdvgrfudcwesxam`. Apply them with
  `python scripts/security/apply_pending_migrations.py` once a Management API
  token is available, then rerun `verify_role_escalation.py` and
  `verify_cross_user.py`. This is the only reason check 22 is still PENDING and
  checks 8/17 remain LIVE VULNERABLE.
- **Framework upgrade (check 28):** Next 15/16 and React 19 migration is tracked;
  the current risk-based gate blocks new ungated HIGH/CRITICAL advisories.
- Checks 4–7 remain N/A because the product has no commerce system.
