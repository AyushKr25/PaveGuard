# PaveGuard (SmartPothole AI)

> **Production-ready AI-powered road pothole and road-damage detection platform**

[![Next.js](https://img.shields.io/badge/Next.js-16-black)](https://nextjs.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.141.1-green)](https://fastapi.tiangolo.com/)
[![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL-3ECF8E)](https://supabase.com/)
[![YOLO](https://img.shields.io/badge/YOLO-Ultralytics-00FFFF)](https://ultralytics.com/)
[![Docker](https://img.shields.io/badge/Docker-Ready-blue)](https://docker.com/)
[![Render](https://img.shields.io/badge/Render-Deployed-46E3B7)](https://render.com/)

## Overview

SmartPothole AI is a comprehensive platform for detecting, analyzing, and mapping road potholes and damage using computer vision. It supports multiple input sources including static images, uploaded videos, live camera feeds, and mobile cameras.

## Live Deployment

[Open PaveGuard](https://paveguard.onrender.com)

The browser uses this one URL for the web app and its authenticated AI proxy. Render hosts the Next.js app and ONNX CPU service. On the free plan the first visit or detection after an idle period can take about a minute.

### Key Features

- **Multi-Source Detection**: Images, videos, live webcam, mobile camera, dashcam footage
- **Real-Time Processing**: Live camera detection with configurable inference FPS
- **Object Tracking**: Persistent tracking across frames to prevent duplicate detections
- **AI Severity Estimation**: Dedicated severity engine (LOW/MODERATE/HIGH/CRITICAL)
- **GPS Integration**: Automatic location capture with privacy controls
- **Interactive Maps**: Leaflet-based mapping with clustering and filtering
- **Analytics Dashboard**: Real-time metrics, charts, and detection history
- **Report Generation**: PDF, CSV, JSON export for road authorities
- **Model Feedback Loop**: Human-in-the-loop for continuous improvement
- **Production Ready**: Auth, RLS, Docker, CI/CD, comprehensive tests

## Architecture

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│   Frontend      │────▶│   AI Service    │────▶│   YOLO Model    │
│   (Next.js)     │     │   (FastAPI)     │     │   (Ultralytics) │
└─────────────────┘     └─────────────────┘     └─────────────────┘
        │                       │
        ▼                       ▼
┌─────────────────┐     ┌─────────────────┐
│   Supabase      │     │   Object Tracker │
│   (PostgreSQL)  │     │   (BoT-SORT)     │
└─────────────────┘     └─────────────────┘
```

### Technology Stack

| Layer | Technology |
|-------|------------|
| Frontend | Next.js 16, TypeScript, Tailwind CSS, shadcn/ui |
| Backend | FastAPI, Python 3.11+, Ultralytics YOLO |
| Database | Supabase (PostgreSQL + Auth + Storage + Realtime) |
| AI/ML | YOLOv11 (Detection + Segmentation), BoT-SORT Tracking |
| Deployment | Render (Frontend + AI Service), Supabase |
| Maps | Leaflet + OpenStreetMap |
| Charts | Recharts |

## Quick Start

### Restore on a new computer

Install Git, Python 3.12 and Node.js 24. Run these commands in a new folder.

```powershell
git clone https://github.com/AyushKr25/PaveGuard.git
Set-Location PaveGuard
python scripts/restore.py --configure
```

The script verifies both model downloads before installing them. It asks for the existing Supabase project URL and API keys, then generates a local secret shared by the two services. Omit `--configure` to download only the models. Never put real keys in this repository.

Follow [the recovery guide](docs/RECOVERY.md) for the Windows startup commands, optional Docker setup, training files and verification. Reconnect to the existing hosted Supabase project to retain its accounts and data. A new checkout does not require running migrations.

### Production deployment

PaveGuard runs on Render with Supabase Auth, Postgres and Storage. The frontend uses the authenticated `/api/ai` proxy on the same origin.

1. Build the AI service from `ai-service/Dockerfile` with `ai-service` as the build context. Configure the ONNX model URL and CPU inference settings.
2. Build the frontend from `frontend/Dockerfile` with the repository root as its build context. Supply only public settings as build arguments.
3. Set the same server-only `AI_SERVICE_SECRET` on both services and set `AI_SERVICE_URL` on the frontend server. Configure the site and callback URLs in Supabase Auth.

See the [deployment runbook](docs/DEPLOYMENT_RUNBOOK.md) for configuration details. The hosted database is already migrated. Check its migration history before applying changes and never run a database reset against production.

## Project Structure

```
PaveGuard/
├── frontend/                 # Next.js Application
│   ├── src/
│   │   ├── app/             # App Router pages
│   │   ├── components/      # React components
│   │   ├── lib/             # Utilities, clients
│   │   ├── hooks/           # Custom hooks
│   │   ├── types/           # TypeScript types
│   │   └── styles/          # Global styles
│   ├── public/              # Static assets
│   └── Dockerfile
│
├── ai-service/              # FastAPI AI Service
│   ├── app/
│   │   ├── api/             # API routes
│   │   ├── inference/       # YOLO inference engine
│   │   ├── tracking/        # Object tracking
│   │   ├── severity/        # Severity estimation
│   │   ├── video/           # Video processing
│   │   ├── schemas/         # Pydantic models
│   │   └── services/        # Business logic
│   ├── models/              # Model weights (gitignored)
│   ├── config/              # Configuration files
│   ├── tests/               # Backend tests
│   └── Dockerfile
│
├── supabase/                # Supabase Configuration
│   ├── migrations/          # SQL migrations
│   ├── seed/                # Seed data
│   ├── config.toml          # Supabase config
│   └── policies/            # RLS policies
│
├── ml/                      # ML Training Pipeline
│   ├── training/            # Training scripts
│   ├── datasets/            # Dataset configs
│   ├── configs/             # Model configs
│   └── evaluation/          # Evaluation scripts
│
├── docs/                    # Documentation
├── scripts/                 # Utility scripts
├── docker-compose.yml
├── .env.example
└── README.md
```

## API Documentation

### AI Service Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Health check |
| `/ready` | GET | Readiness check (model loaded) |
| `/model` | GET | Model information |
| `/predict/image` | POST | Single image detection |
| `/predict/frame` | POST | Single frame detection (live) |
| `/predict/video` | POST | Video detection (async job) |
| `/track/frame` | POST | Frame with tracking |
| `/severity` | POST | Severity estimation |
| `/jobs/{job_id}` | GET | Job status |

### Detection Response Format

```json
{
  "detections": [
    {
      "id": "uuid",
      "class_name": "pothole",
      "confidence": 0.934,
      "bbox": {"x1": 100, "y1": 150, "x2": 400, "y2": 350},
      "segmentation": null,
      "severity": {
        "level": "HIGH",
        "score": 0.78,
        "confidence": 0.71
      }
    }
  ],
  "model": {
    "name": "YOLO11",
    "version": "v1.0.0",
    "task": "segment"
  },
  "processing": {
    "latency_ms": 82,
    "image_width": 1280,
    "image_height": 720
  }
}
```

## Configuration

### Inference Profiles

| Profile | Model | Use Case |
|---------|-------|----------|
| FAST | YOLO11n-seg | Live camera, mobile |
| BALANCED | YOLO11s-seg | General purpose |
| ACCURACY | YOLO11m-seg | Batch processing |

### Severity Configuration

Severity weights are configurable in `ai-service/config/severity_config.yaml`:

```yaml
weights:
  segmentation_area: 0.30
  bbox_area: 0.20
  aspect_ratio: 0.15
  shape_irregularity: 0.15
  confidence: 0.10
  temporal_persistence: 0.10

thresholds:
  LOW: 0.0
  MODERATE: 0.35
  HIGH: 0.65
  CRITICAL: 0.85
```

## Security

- **Row Level Security**: All Supabase tables protected with RLS policies
- **Authentication**: Supabase Auth with JWT tokens
- **API Security**: CORS, rate limiting, request validation
- **File Upload**: MIME validation, size limits, signed URLs
- **Secrets**: Never committed, managed via environment variables

## Testing

```bash
# From the repository root
npm test --workspace=frontend -- --runInBand
npm run typecheck --workspace=frontend
python scripts/security/secret_scan.py
python scripts/security/dependency_scan.py

# Backend tests
cd ai-service
python -m pytest tests
```

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Run tests and linting
5. Submit a pull request

See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

## Disclaimer

> **Severity is an AI-assisted visual estimate and should not be treated as a certified engineering measurement.**
>
> **Depth is an estimate and may be inaccurate without calibrated depth sensing.**

## Roadmap

- [ ] Mobile apps (React Native)
- [ ] Multi-model ensemble
- [ ] Depth camera support
- [ ] Municipal dashboard
- [ ] Predictive maintenance
- [ ] Fleet management integration

## Support

- Issues: [GitHub Issues](https://github.com/AyushKr25/PaveGuard/issues)
- Security: [SECURITY.md](SECURITY.md)