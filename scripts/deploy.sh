#!/bin/bash
# SmartPothole AI - Complete Deployment Script
# Secrets are read from the environment and are never written into the
# frontend directory or printed to the terminal. Configure the Vercel project
# with SUPABASE_SERVICE_ROLE_KEY, AI_SERVICE_SECRET, INTERNAL_API_SECRET and
# AI_SERVICE_URL before deploying.

set -e

echo "🚀 SmartPothole AI - Automated Deployment"
echo "========================================="

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

# Configuration - UPDATE THESE
DOCKERHUB_USERNAME="your-dockerhub-username"
DOCKERHUB_TOKEN="your-dockerhub-access-token"
VERCEL_TOKEN="your-vercel-access-token"

# These need to be provided by the user's secret manager / environment.
SUPABASE_URL="${SUPABASE_URL:-https://your-project.supabase.co}"
SUPABASE_ANON_KEY="${SUPABASE_ANON_KEY:-your-anon-key}"
SUPABASE_SERVICE_ROLE_KEY="${SUPABASE_SERVICE_ROLE_KEY:-your-service-role-key}"
AI_SERVICE_URL="${AI_SERVICE_URL:-https://your-ai-service.railway.app}"
AI_SERVICE_SECRET="${AI_SERVICE_SECRET:?Set AI_SERVICE_SECRET in the environment (never commit it)}"
INTERNAL_API_SECRET="${INTERNAL_API_SECRET:?Set INTERNAL_API_SECRET in the environment (never commit it)}"
GITHUB_REPO="${GITHUB_REPO:-your-username/smartpothole-ai}"

echo -e "${YELLOW}Configuration:${NC}"
echo "  Docker Hub: $DOCKERHUB_USERNAME"
echo "  Vercel: ✓"
echo "  Supabase: $SUPABASE_URL"
echo "  AI Service: $AI_SERVICE_URL"
echo "  GitHub Repo: $GITHUB_REPO"
echo ""

# Step 1: Login to Docker Hub
echo -e "${GREEN}Step 1: Docker Hub Login${NC}"
echo "$DOCKERHUB_TOKEN" | docker login -u "$DOCKERHUB_USERNAME" --password-stdin

# Step 2: Build and Push AI Service
echo -e "${GREEN}Step 2: Build & Push AI Service${NC}"
cd ai-service
docker build -t "$DOCKERHUB_USERNAME/smartpothole-ai-service:latest" --target production .
docker push "$DOCKERHUB_USERNAME/smartpothole-ai-service:latest"
cd ..

# Step 3: Deploy Frontend to Vercel
echo -e "${GREEN}Step 3: Deploy Frontend to Vercel${NC}"
cd frontend

# Only public configuration belongs in a local env file. Server-only secrets
# must be added in Vercel -> Project Settings -> Environment Variables.
cat > .env.production <<EOF
NEXT_PUBLIC_SUPABASE_URL=$SUPABASE_URL
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=$SUPABASE_ANON_KEY
NEXT_PUBLIC_AI_API_URL=/api/ai
NEXT_PUBLIC_MAP_TILE_URL=https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png
NEXT_PUBLIC_APP_URL=https://your-app.vercel.app
NEXT_PUBLIC_ENABLE_DEMO_MODE=false
EOF

# Deploy with Vercel CLI
npx vercel@latest --prod --token="$VERCEL_TOKEN" --yes
cd ..

# Step 4: Deploy AI Service to Railway
echo -e "${GREEN}Step 4: Deploy AI Service to Railway${NC}"
# Note: Railway deployment via CLI requires railway login first
# Alternative: Use Railway dashboard or Render/Fly.io

echo -e "${GREEN}✅ Deployment Complete!${NC}"
echo ""
echo "Next manual steps:"
echo "1. Deploy AI service to Railway/Render/Fly.io using the pushed Docker image"
echo "2. Set AI_SERVICE_URL, SUPABASE_SERVICE_ROLE_KEY, AI_SERVICE_SECRET and"
echo "   INTERNAL_API_SECRET in Vercel project environment variables"
echo "3. Run Supabase migrations:"
echo "   supabase link --project-ref YOUR_REF"
echo "   supabase db push"
echo "4. Apply storage policies from supabase/migrations/20240101000003_storage.sql"
echo ""
echo "Secrets were read from the environment and were not printed."
