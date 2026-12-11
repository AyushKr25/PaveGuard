# Security Review — Checks 1–10

Last updated: 2026-12-11
Scope: PaveGuard / SmartPothole (Next.js frontend, FastAPI AI service, hosted Supabase).

Status key: **DONE** = fixed and verified; **N/A** = audited, feature does not exist;
**PENDING** = code ready, external credential required to finish live verification;
**LIVE VULNERABLE** = the fix exists in code but the hosted database is still exploitable.

> **Open critical item:** Check 8’s database migration is **not applied** to the
> hosted Supabase project. A live probe on 2026-12-11 confirmed that any signed-in
> user can promote themselves to `ADMIN` through PostgREST. The code fix is ready
> and validated; only a credential with access to project `dtrujjdvgrfudcwesxam`
> is missing. See [section 8](#8-role-management-and-privileged-fields--live-vulnerable).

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

## Verification summary

```
frontend:  npm test -- --runInBand   → 6 suites, 94 tests passed
frontend:  npm run typecheck         → passed
frontend:  npm run build             → passed (lint warnings only)
ai-service python -m pytest tests/ -q → 26 passed
secrets:   python scripts/security/secret_scan.py → PASS (0 findings)
live AI:   scripts/security/verify_ai_trust.py    → 10/10 PASS
live HTTP: proxy 401/200/404, admin 401/200/403, dashboard 307, landing 200
live roles: USER/MANAGER/ADMIN guard matrix     → 10/10 PASS
live auth:  callback open-redirect matrix       → 6/6 PASS
PGlite:    role/status/owner guards             → 7/7 PASS
hosted DB: self-promotion probe                 → FAIL (live vulnerable; migration not applied)
```

## Remaining 30-check backlog (not part of this pass)

Checks 11–30 from the broader checklist (XSS, CSRF, CORS, security headers/CSP,
upload/storage hardening, rate limiting, resource exhaustion, schema validation,
error disclosure, audit logging, privacy/GPS, retention/deletion, SSRF,
dependencies, Docker/deploy config, TLS, method validation, camera/location
permissions, backup/recovery) are **not yet reviewed** and are not claimed as
complete here.
