# Large-Model Training Run — State & Resume Guide

Everything needed to stop this work at any point and resume later with zero loss.

## Current run (v2 — the "much larger model" retrain)

| Item | Value |
|---|---|
| Goal | Fix under-detection (missed potholes) in image / video / live modes |
| Model | `yolo11m.pt` (COCO-pretrained, ~20M params — ~8x the original nano) |
| Dataset | `ml/datasets/pothole-expanded.yaml` — 3707 train / 411 valid (positives ~3953, ~4.9x original; sources: raw mirror + rupesh002 + MWPD, content-hash deduped, seed 0) |
| Golden test | `ml/datasets/pothole-expanded/golden/` (100 imgs) — NEVER trained on; used only for honest before/after eval |
| Hparams | epochs 45 (early stop patience 12), batch 16, imgsz 640, CPU, workers 6, cos_lr, seed 0, save_period 2 |
| Pace | ~55–75 min/epoch on this machine → full run ≈ 1.7–2.5 days |
| Run dir | `ml/training/runs/pothole-detect-v2-xlarge/` |
| Original baseline | nano on golden split: mAP50 **0.361**, mAP50-95 **0.115**, P **0.504**, R **0.349**; image recall 91%/85%/74% @ conf 0.15/0.25/0.35 |

## Checkpoints (all under `ml/training/runs/pothole-detect-v2-xlarge/weights/`)

| File | Meaning |
|---|---|
| `last.pt` | End of the most recent completed epoch — **the resume point**, rewritten every epoch |
| `best.pt` | Best validation mAP seen so far — usable for deployment at ANY time, improves as training progresses |
| `epoch2.pt`, `epoch4.pt`, … | Milestone snapshots every 2 epochs (safety net if `last.pt` ever corrupts) |

**Resume tested end-to-end (2026-11-07):** trainer killed mid-epoch-2 → watchdog relaunched it → log shows `RESUMING from ...last.pt` → training continued at epoch 2 without restarting.

## Interim golden-split evals (never-trained golden, imgsz 640, conf sweep iou 0.45)

Baseline (original nano): mAP50 0.361 | mAP50-95 0.115 | P 0.504 | R 0.349 | image recall 91%/85%/74% @ conf 0.15/0.25/0.35

| Checkpoint | mAP50 | mAP50-95 | P | R | recall@0.15/0.25/0.35 |
|---|---|---|---|---|---|
| epoch-6 best.pt (2026-11-08) | 0.361 | 0.133 | 0.477 | 0.372 | 96% / 78% / 60% |
| epoch-10/11 best.pt (2026-11-08) | 0.401 | 0.170 | 0.495 | 0.375 | 90% / 77% / 65% |

FP on valid-split backgrounds (16 imgs, imgsz 640): nano 0/16 @0.25 (1/16 @0.10-0.20) vs
v2 2/16 @0.25, 4/16 @0.20, 6/16 @0.15, 6/16 @0.10. v2 is better-calibrated (probability
mass shifted to lower conf) -> NOT deployed at interim stage; deploy when operating-point
recall AND precision clearly dominate, then retune conf (likely 0.15-0.20) with FP re-check.

## Completed run and checkpoints

Training completed all 45 epochs on 2026-12-10. On the 411 validation images, mAP50 was 0.766 and mAP50–95 was 0.402. Precision was 0.795 and recall was 0.700.

The final checkpoint achieved 0.5483 mAP50 and 0.2576 mAP50–95 on the 100 held-out images, with 0.569 precision and 0.539 recall. The interim model scored 0.448 and 0.197 on the same two mAP metrics. See [the training results](TRAINING_RESULTS.md) for the evaluation record.

## Resuming an interrupted local run

Keep the checkpoint files and dataset outside Git. From the project root, run the training wrapper with the original settings. It resumes from the most recent completed epoch if an unfinished checkpoint exists.

```powershell
python ml/training/train_v2.py --model yolo11m.pt --data ml/datasets/pothole-expanded.yaml --epochs 45 --batch 16 --workers 6 --cache none --save-period 2
Get-Content ml/training/runs/pothole-detect-v2-xlarge/results.csv -Tail 5
Get-Content (Join-Path $env:TEMP 'opencode/train-v2.log') -Tail 5
```

Compare candidate checkpoints against the same held-out test split before deployment. Keep any rollback weights in private storage. Check exported metadata for personal folder paths before publishing a model.

## Services (independent of training)

- Frontend :3000 — `npm run dev` (frontend/)
- AI service :8000 — uvicorn `app.main:app` (ai-service/) — stays live during training; inference is slower under CPU contention but works.
- Frontend proxy: `/api/ai/*` → AI service (secret via `X-AI-Service-Secret`).

## Notes

- `ml/datasets/pothole-expanded*` is gitignored (rebuild with `python ml/scripts/build_expanded_dataset.py`; raw sources cached in `%TEMP%\opencode\dldata`).
