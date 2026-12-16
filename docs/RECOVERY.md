# Recover PaveGuard on a new PC

The [public repository](https://github.com/AyushKr25/PaveGuard) contains the application, dependency locks, SQL migrations, model download tool and configuration templates. The [model release](https://github.com/AyushKr25/PaveGuard/releases/tag/model-v1.0.0) contains the ONNX inference model and the matching PyTorch weights. You do not need to train a new model.

## Before retiring a PC

- Verify that you can sign in to GitHub, Supabase and Render from a second device. Keep account recovery codes and your password manager available independently of this PC.
- The live database, users, uploaded images and reports remain on Supabase. They are excluded from Git. Back up the database and storage separately if you intend to delete or replace that project.
- Keep server credentials out of GitHub, including private repositories. Recover keys from the relevant provider or a password manager. Local setup generates a new shared AI secret without changing Render.

## Restore the code and weights

Use Git, Python 3.12 and Node.js 24. Run the following in PowerShell from a directory where you want the new checkout.

```powershell
git clone https://github.com/AyushKr25/PaveGuard.git
Set-Location PaveGuard
python scripts/restore.py --configure
```

The installer checks the size and SHA-256 of both model downloads. On an existing checkout it leaves different weights and existing settings untouched. Use `python scripts/restore.py` to download or verify models without setting up credentials.

When prompted, enter the URL, publishable key and server-only key for your existing Supabase project. The legacy anon and service-role pair is also supported. Only use a server key on a machine you administer. Keep `frontend/.env.local` and `ai-service/.env` private. Never put a server key in a `NEXT_PUBLIC_*` setting.

For the live project, leave the hosted database and production site URL in place. Do not reset it or replay historical migrations to set up a workstation. If testing email callbacks, configure the exact local callback URL separately.

## Run locally on Windows

In the first PowerShell window, from the repository root, run the lightweight CPU service.

```powershell
Set-Location ai-service
python -m venv venv
.\venv\Scripts\python.exe -m pip install -r requirements-production.txt
.\venv\Scripts\python.exe -m app.main
```

In a second window, from the repository root, start the frontend.

```powershell
npm ci
npm run dev --workspace=frontend
```

Open [the local app](http://localhost:3000). Confirm the dashboard loads after login, then use `test-road.jpg` on the image detection page. The AI status should show the real model online. Use an ordinary test account for sample data. Local actions still use the selected hosted database.

## Optional Docker setup

With Docker running and the installer finished, run from the project root.

```powershell
docker compose --env-file frontend/.env.local up --build
```

The local stack exposes the frontend on loopback. To mount the development sources, add `-f docker-compose.yml -f docker-compose.dev.yml` before `up`. Keep the internal Docker service address and its private-network exception confined to this local stack.

## Training files and hosting

Earlier checkpoints, source datasets, split labels, training results and evaluation images are optional for inference. Restore those from the owner's private training archive following its separate instructions. Keep original exports and local training paths out of public commits.

A PC replacement does not interrupt Render. For a new hosted service use the [deployment guide](DEPLOYMENT_RUNBOOK.md) and confirm the deployed commit in Render. Do not assume a push automatically updates services linked through a public Git URL. The current website is [PaveGuard](https://paveguard.onrender.com/).
