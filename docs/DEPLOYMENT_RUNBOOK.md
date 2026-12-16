# Production Deployment Runbook

PaveGuard runs on Render with a hosted Supabase database. Set the project reference explicitly before applying any new remote migrations. The hosted application already has the schema it needs.

## Architecture

| Component | Platform | Notes |
| --- | --- | --- |
| Frontend (Next.js 16) | Railway or Render (full uploads), or Vercel | Railway/Render support 10 MB images and large videos. Vercel's default function body limit is 4.5 MB. |
| AI service (FastAPI + YOLO) | Railway or Render (Docker) | CPU inference is supported. Model weights are downloaded at first boot. |
| Database, Auth, Storage | Supabase (hosted) | Use the project reference for the intended environment. |
| Model weights | GitHub Release asset or object storage | `best.onnx` is gitignored; never commit it. Production inference uses ONNX Runtime on CPU. |

Before you start:

1. Keep management tokens in a private secret store. Revoke and replace any exposed credentials.
2. Confirm the GitHub repository is public if you plan to use a GitHub
   Release asset for the model. A private repository's release assets require
   authentication and cannot be downloaded by the container.
3. Have these values ready:
   - Supabase project URL and publishable/anon key
   - Supabase service-role key (server only)
   - A new `AI_SERVICE_SECRET` (generate with
     `python -c "import secrets; print(secrets.token_urlsafe(48))"`)

## 1. Publish the model weights

The repository intentionally excludes model weights. Production uses the
ONNX export of the trained detection model (`best.onnx`, about 80 MB). The
container downloads it from `AI_MODEL_URL` on first boot and runs ONNX
Runtime, so the small CPU image does not need PyTorch.

1. Export the current local model to ONNX if needed:
   `model.export(format="onnx", imgsz=640, opset=12, simplify=True, dynamic=False, device="cpu")`
2. On GitHub, open **Releases -> Draft a new release**.
3. Tag it `model-v1.0.0` and attach `ai-service/models/best.onnx`.
4. Publish the release.
5. Verify the URL is publicly downloadable:

```bash
curl -I -L https://github.com/AyushKr25/PaveGuard/releases/download/model-v1.0.0/best.onnx
```

The final response must be `200`, not `404` or a login page. If the repo is
private, upload the file to a public object-storage bucket or Hugging Face
instead and use that HTTPS URL.

Do **not** commit the weights, add them to Git LFS for deployment, or bake
them into this repository.

## 2. Deploy the AI service on Railway

1. Create a Railway project and choose **Deploy from GitHub repo**.
2. Select `AyushKr25/PaveGuard`.
3. Open the service settings:
   - **Root Directory**: `ai-service`
   - **Dockerfile Path**: `Dockerfile`
   - **Branch**: `main`
4. Add these service variables:

| Variable | Value |
| --- | --- |
| `AI_MODEL_URL` | `https://github.com/AyushKr25/PaveGuard/releases/download/model-v1.0.0/best.onnx` |
| `AI_MODEL_PATH` | `/app/models/best.onnx` |
| `AI_MODEL_PROVIDER` | `onnx` |
| `AI_MODEL_TYPE` | `detect` |
| `AI_MODEL_TASK` | `detect` |
| `AI_MODEL_VERSION` | `v1.0.0` |
| `AI_DEVICE` | `cpu` |
| `AI_HALF_PRECISION` | `false` |
| `AI_CONFIDENCE_THRESHOLD` | `0.20` |
| `AI_IOU_THRESHOLD` | `0.45` |
| `AI_IMAGE_SIZE` | `640` |
| `ENABLE_SEGMENTATION` | `false` |
| `ENABLE_TRACKING` | `true` |
| `ENABLE_DEMO_MODE` | `false` |
| `AI_ENABLE_DOCS` | `false` |
| `AI_SERVICE_SECRET` | the generated secret |
| `AI_CORS_ORIGINS` | `["https://<frontend-domain>"]` (JSON array; set after step 3) |
| `AI_HOST` | `0.0.0.0` |
| `AI_PORT` | `8000` |
| `AI_MAX_UPLOAD_SIZE` | `104857600` |
| `AI_RATE_LIMIT_ENABLED` | `true` |

5. In **Settings -> Networking**, generate a public domain. Set the target
   port to `8000`.
6. Set the healthcheck path to `/health`. The ONNX CPU backend fits a 512 MB
   free-tier instance for image inference (about 163 MB measured after
   inference); use at least 1 GB for sustained video workloads.
7. Deploy. The first boot logs should look like:

```text
[entrypoint] Model weights missing; downloading to /app/models/best.onnx
Model loaded: name='YOLO-ONNX' ...
Uvicorn running on http://0.0.0.0:8000
```

8. Verify:

```bash
curl https://<ai-service-domain>/health
# 200 {"status":"healthy","model_loaded":true,...}

curl -o /dev/null -w "%{http_code}\n" https://<ai-service-domain>/docs
# 404
```

The public AI service is safe to expose: `/health` is open, but every
prediction endpoint requires the shared `X-AI-Service-Secret` header that the
frontend proxy injects.

## 3. Deploy the frontend

### Option A: Railway (recommended - full upload support)

Use this if video uploads or images larger than 4.5 MB matter.

1. In the same Railway project, add another service from the same GitHub
   repository.
2. Service settings:
   - **Root Directory**: leave at the repository root (blank/`.`)
   - **Custom Dockerfile path**: `frontend/Dockerfile`
     (set the service variable `RAILWAY_DOCKERFILE_PATH=frontend/Dockerfile`
     if your Railway UI does not expose a Dockerfile path field)
   - **Branch**: `main`
3. Add these build-time variables (the Dockerfile declares them as `ARG`s):

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://your-project.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | your Supabase publishable/anon key |
| `NEXT_PUBLIC_AI_API_URL` | `/api/ai` |
| `NEXT_PUBLIC_APP_URL` | `https://<frontend-domain>` (set after generating the domain) |
| `NEXT_PUBLIC_ENABLE_DEMO_MODE` | `false` |
| `NEXT_PUBLIC_MAP_TILE_URL` | `https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png` |

4. Add these runtime-only variables:

| Variable | Value |
| --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key |
| `AI_SERVICE_SECRET` | exactly the same value as the AI service |
| `AI_SERVICE_URL` | `https://<ai-service-domain>` |
| `TRUST_PROXY_HEADERS` | `true` |

Do **not** set `AI_ALLOW_PRIVATE_SERVICE_URL` in production. It weakens the
SSRF protection and is only for local plain-HTTP AI services.

5. Generate a public domain, target port `3000`, healthcheck path `/`.
   Railway may inject a `PORT` value; if it does, use the port shown in the
   deploy logs as the public target port instead of `3000`.
6. Set `NEXT_PUBLIC_APP_URL` to the generated `https://...` domain and
   redeploy so the public value is baked into the build.
7. Open the frontend URL and sign in.

### Option B: Vercel (simplest, but limited uploads)

1. Import the GitHub repository in Vercel.
2. Set **Root Directory** to `frontend` and framework to Next.js. Leave
   **Include files outside the root directory in the Build Step** enabled;
   Vercel needs the root `package-lock.json` and workspace definition.
3. Add `HUSKY=0` as a build variable. The repository uses Husky, and a Vercel
   checkout has no `.git` directory for the hook installer.
4. Add the same frontend variables from Option A (public and server-only).
   Set `NEXT_PUBLIC_APP_URL` to the Vercel production URL.
5. Deploy.

Vercel installs npm-workspace dependencies from the repository root
automatically. If the project does not, set the **Install Command** to
`npm install --workspace=frontend` (it runs at the repository root) and leave
the Build Command at the Next.js default.

**Upload limit:** Vercel Functions accept 4.5 MB request bodies by default.
Images above that limit and virtually all videos will fail with
`413 FUNCTION_PAYLOAD_TOO_LARGE`. Vercel Pro/Enterprise can opt into 20 MiB
with `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1` and 4 GB function memory, but that
still does not support the app's 500 MB video path. Use the Render or Railway
frontend if you need the full upload feature set.

## Alternative: Render (AI) + Vercel (frontend)

This combination works for a normal image-based deployment. The one
limitation is Vercel's request-body limit: 4.5 MB by default (20 MiB on
Pro/Enterprise with the beta opt-in), so large images and videos will fail.
If you need the full 10 MB image / 500 MB video path, deploy the frontend on
Render as well instead of Vercel. No Railway account is required.

### AI service on Render

1. Create a **Web Service** and connect the GitHub repository.
2. Settings:
   - **Root Directory**: `ai-service`
   - **Runtime**: Docker
   - **Dockerfile Path**: `Dockerfile`
   - **Health Check Path**: `/health`
   - **Instance Type**: the 512 MB free instance works for the ONNX CPU
     backend (about 163 MB measured after image inference). Use a paid
     instance for sustained video workloads.
3. Add the same AI variables from step 2, with these differences:
   - Do **not** set `AI_PORT`. Render injects `PORT` (10000 by default) and
     the app now honors it automatically.
   - `AI_MODEL_URL` still points at the public ONNX asset and
     `AI_MODEL_PROVIDER` must be `onnx`.
   - `AI_SERVICE_SECRET` must match the frontend value.
   - `AI_CORS_ORIGINS` is the Vercel production origin as a JSON array.
4. Deploy and wait for the model download. Verify:

```bash
curl https://<service>.onrender.com/health
```

5. Render's free tier spins down after inactivity. A cold start downloads the
   ONNX model again and reloads it. Use a paid always-on instance for a
   production deployment.

### Frontend on Vercel

Follow **Option B** above, replacing `AI_SERVICE_URL` with the Render URL.
Set `NEXT_PUBLIC_APP_URL` to the Vercel production URL, and add that URL to
Supabase Auth's Site URL and redirect list.

If Vercel's upload limit is a blocker, create a second Render Web Service for
the frontend instead:

- **Root Directory**: repository root
- **Runtime**: Docker
- **Dockerfile Path**: `frontend/Dockerfile`
- **Health Check Path**: `/`
- Variables: all the frontend values from Option A. Render automatically
  translates service environment variables into Docker build arguments, and
  `frontend/Dockerfile` declares only the public `NEXT_PUBLIC_*` values as
  build arguments. Server-only secrets remain runtime configuration.
- Use the Render service URL as `NEXT_PUBLIC_APP_URL`, then select **Save,
  rebuild, and deploy** so the public value is baked into the image.
- Do **not** set `PORT`. Render injects it and the standalone Next.js server
  honors it automatically.

Render web services do not impose a fixed request-body limit. Practical video
limits are upload bandwidth, service disk space, and the app's five-minute
video-upload/job-result proxy timeouts; test a representative video on the
selected instance size before treating that path as production-ready.

## 4. Configure Supabase Auth

1. Open **Authentication -> URL Configuration**.
2. Set **Site URL** to the production frontend URL.
3. Add redirect URLs:
   - `https://<frontend-domain>/**`
   - `http://localhost:3000/**` (development)
   - Vercel preview wildcard only if you use preview deployments.
4. Configure custom SMTP under **Authentication -> SMTP Settings** for a real
   deployment. Supabase's built-in email sender is rate-limited and is not
   intended for production traffic.
5. Create the first administrator:
   - Sign up normally in the app and confirm the email.
   - In the Supabase SQL editor, run:

```sql
update public.profiles
set role = 'ADMIN'
where email = 'you@example.com';
```

The role-change trigger allows this from the SQL editor/service role and
still blocks self-promotion from the app.

6. Verify:

```sql
select email, role from public.profiles order by created_at;
```

## 5. Production verification

Run these checks after the first deploy:

- `GET /` returns `200` and a CSP nonce.
- Anonymous `GET /api/admin/stats` returns `401`.
- Sign-in works and the admin dashboard loads.
- Upload a real pothole image; detections are returned and saved.
- Cross-origin `POST /api/ai/predict/image` is rejected with `403`.
- `GET https://<ai-domain>/health` returns `200`.
- `GET https://<ai-domain>/docs` returns `404`.
- A large image (for example 8 MB) works on a Railway or Render frontend. On
  Vercel it may return `413`.
- The browser bundle does not contain `SUPABASE_SERVICE_ROLE_KEY` or
  `AI_SERVICE_SECRET`.

## 6. Custom domain (optional)

1. Add the domain in Railway/Vercel and create the DNS records.
2. Update `NEXT_PUBLIC_APP_URL`, `AI_CORS_ORIGINS`, and the Supabase Site URL
   and redirect list.
3. Redeploy the frontend and restart the AI service so both pick up the new
   values.

## 7. GitHub Actions (optional)

Railway and Vercel Git integrations deploy on push without GitHub Actions.
If you keep the platform tokens unset, the deploy jobs in
`.github/workflows/deploy.yml` skip cleanly.

To use the workflow instead, add repository secrets:

- `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`
- `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`
- `RAILWAY_TOKEN`

The AI image is built without model weights by design. The Railway service
still needs `AI_MODEL_URL` at runtime.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| AI container exits with "model weights are missing" | `AI_MODEL_URL` is unset or the release asset is not public. |
| `502` "AI service is unreachable" | `AI_SERVICE_URL` is wrong, the AI service is down, or it is a private URL. Use the public HTTPS domain. |
| `502` "AI service is not configured safely" | A private/IP URL was configured. Do not set `AI_ALLOW_PRIVATE_SERVICE_URL` in production. |
| `401` from the AI service | `AI_SERVICE_SECRET` differs between frontend and AI, or one side was not redeployed. |
| `413` on upload | Vercel's function body limit. Use the Render or Railway frontend or reduce file size. |
| CORS error on direct AI calls | `AI_CORS_ORIGINS` must be a JSON array with the exact frontend origin. |
| Auth email links go to localhost | Update the Supabase Site URL and redirect allow list. |
| Frontend build fails at `npm ci` | Root context/Dockerfile path is wrong, or `package-lock.json` is missing. |
| Railway build cannot find Dockerfile | Frontend: root = repo root, `RAILWAY_DOCKERFILE_PATH=frontend/Dockerfile`. AI: root = `ai-service`. |

## Security rules

- Never commit `.env`, `.env.local`, `supabase/.temp`, model weights, or
  datasets.
- `SUPABASE_SERVICE_ROLE_KEY` and `AI_SERVICE_SECRET` are server-only. Never
  prefix them with `NEXT_PUBLIC_`.
- Keep `ENABLE_DEMO_MODE=false` and `AI_ENABLE_DOCS=false`.
- Keep `AI_ALLOW_PRIVATE_SERVICE_URL` unset in production.
- Do not run `supabase db reset` against the hosted project. The migrations
  have already been applied.
- Rotate any credential that was pasted into a chat or committed by mistake.
