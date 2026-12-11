#!/bin/bash
# One-Command Deployment for SmartPothole AI
# Usage:
#   SUPABASE_SERVICE_ROLE_KEY=... AI_SERVICE_SECRET=... INTERNAL_API_SECRET=... \
#     ./deploy-one-command.sh \
#     --supabase-url "https://xxx.supabase.co" \
#     --supabase-anon-key "eyJ..." \
#     --ai-service-url "https://your-ai.railway.app" \
#     --github-repo "aye-ai/smartpothole-ai"
#
# Secrets are accepted through the environment (never command-line arguments)
# and are never written into the frontend directory or printed. Configure
# server-only variables in Vercel.

set -e

# Parse arguments
while [[ $# -gt 0 ]]; do
  case $1 in
    --supabase-url) SUPABASE_URL="$2"; shift 2 ;;
    --supabase-anon-key) SUPABASE_ANON_KEY="$2"; shift 2 ;;
    --ai-service-url) AI_SERVICE_URL="$2"; shift 2 ;;
    --github-repo) GITHUB_REPO="$2"; shift 2 ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

# Validate required args
if [[ -z "$SUPABASE_URL" || -z "$SUPABASE_ANON_KEY" || -z "$AI_SERVICE_URL" || -z "$GITHUB_REPO" ]]; then
  echo "Usage: $0 --supabase-url <url> --supabase-anon-key <key> --ai-service-url <url> --github-repo <owner/repo>"
  exit 1
fi

: "${SUPABASE_SERVICE_ROLE_KEY:?Set SUPABASE_SERVICE_ROLE_KEY in the environment (never commit it)}"
: "${AI_SERVICE_SECRET:?Set AI_SERVICE_SECRET in the environment (never commit it)}"
: "${INTERNAL_API_SECRET:?Set INTERNAL_API_SECRET in the environment (never commit it)}"

# Configuration - UPDATE THESE (never commit real tokens)
DOCKERHUB_USERNAME="your-dockerhub-username"
DOCKERHUB_TOKEN="your-dockerhub-access-token"
VERCEL_TOKEN="your-vercel-access-token"

echo "🚀 Deploying SmartPothole AI..."
echo "================================="

# 1. Docker Hub Login
echo "📦 Docker Hub Login..."
echo "$DOCKERHUB_TOKEN" | docker login -u "$DOCKERHUB_USERNAME" --password-stdin

# 2. Build & Push AI Service
echo "🔨 Building AI Service..."
cd ai-service
docker build -t "$DOCKERHUB_USERNAME/smartpothole-ai-service:latest" --target production .
docker push "$DOCKERHUB_USERNAME/smartpothole-ai-service:latest"
cd ..

# 3. Vercel Deploy
echo "🌐 Deploying to Vercel..."
cd frontend
# Public configuration only. Vercel must already have the server-only secrets.
cat > .env.production <<EOF
NEXT_PUBLIC_SUPABASE_URL=$SUPABASE_URL
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=$SUPABASE_ANON_KEY
NEXT_PUBLIC_AI_API_URL=/api/ai
NEXT_PUBLIC_MAP_TILE_URL=https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png
NEXT_PUBLIC_APP_URL=https://your-app.vercel.app
NEXT_PUBLIC_ENABLE_DEMO_MODE=false
EOF

npx vercel@latest --prod --token="$VERCEL_TOKEN" --yes
cd ..

# 4. GitHub Secrets (if gh CLI available)
if command -v gh &> /dev/null; then
  echo "🔐 Setting GitHub Secrets..."
  gh secret set DOCKERHUB_USERNAME --repo "$GITHUB_REPO" --body "$DOCKERHUB_USERNAME"
  gh secret set DOCKERHUB_TOKEN --repo "$GITHUB_REPO" --body "$DOCKERHUB_TOKEN"
  gh secret set VERCEL_TOKEN --repo "$GITHUB_REPO" --body "$VERCEL_TOKEN"
  gh secret set NEXT_PUBLIC_SUPABASE_URL --repo "$GITHUB_REPO" --body "$SUPABASE_URL"
  gh secret set NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY --repo "$GITHUB_REPO" --body "$SUPABASE_ANON_KEY"
  gh secret set SUPABASE_SERVICE_ROLE_KEY --repo "$GITHUB_REPO" --body "$SUPABASE_SERVICE_ROLE_KEY"
  gh secret set NEXT_PUBLIC_AI_API_URL --repo "$GITHUB_REPO" --body "/api/ai"
  gh secret set AI_SERVICE_SECRET --repo "$GITHUB_REPO" --body "$AI_SERVICE_SECRET"
  gh secret set INTERNAL_API_SECRET --repo "$GITHUB_REPO" --body "$INTERNAL_API_SECRET"
  echo "✅ GitHub Secrets configured"
else
  echo "⚠️ GitHub CLI not installed. Run: winget install GitHub.cli"
fi

echo ""
echo "✅ DEPLOYMENT COMPLETE!"
echo ""
echo "🔑 Secrets were read from the environment and were not printed."
echo "   Add them in Vercel -> Project Settings -> Environment Variables:"
echo "   SUPABASE_SERVICE_ROLE_KEY, AI_SERVICE_SECRET, INTERNAL_API_SECRET, AI_SERVICE_URL"
echo ""
echo "📋 NEXT STEPS:"
echo "1. Deploy AI service to Railway/Render/Fly.io using: $DOCKERHUB_USERNAME/smartpothole-ai-service:latest"
echo "2. Update AI_SERVICE_URL in Vercel with actual AI service URL"
echo "3. Run Supabase migrations:"
echo "   supabase link --project-ref YOUR_REF && supabase db push"
echo "4. Apply storage policies from supabase/migrations/20240101000003_storage.sql"
echo ""
echo "🎉 Your app will be live at: https://your-app.vercel.app"
