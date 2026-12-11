# Pothole Detection Model — Training Results (v1, 2026-10-15)

The first real trained model for SmartPothole AI. Replaces the DEMO mock
detector (which faked one pothole in every frame — the reason clean roads
showed detections).

## Data

| Split | Positive (pothole) | Negative (clean road, empty labels) | Total |
|-------|-------------------:|------------------------------------:|------:|
| train | 100 | 100 | 200 |
| valid | 100 | 65 | 165 |

Sources (both CC BY 4.0, Roboflow Universe exports):
- Positives: `Ryukijano/Pothole-detection-Yolov8` (Hugging Face mirror of
  universe.roboflow.com/project-ssayl/potholes-detection-d4rma v1)
- Negatives: `taroii/pothole-detection` "no pothole" splits (Hugging Face)

Raw copies: `ml/datasets/raw/` (gitignored). Assembled YOLO dataset:
`ml/datasets/pothole/` with config `ml/datasets/pothole-dataset.yaml`.

## Training

- Model: `yolo11n.pt` (COCO-pretrained, transfer learning, detect task)
- 119 epochs (early stopping, patience 25), batch 8, imgsz 640, CPU
  (AMD Ryzen AI 9 465), ~1.85 h wall time
- Command: `python ml/training/train.py --data ml/datasets/pothole-dataset.yaml
  --model yolo11n.pt --epochs 120 --batch 8 --device cpu --workers 8
  --patience 25 --pretrained`
- Run artifacts: `ml/training/runs/pothole-detect-v1/` (gitignored except
  this summary)

yolo11s was benchmarked at ~232 s/epoch vs ~65 s/epoch for yolo11n on this
CPU; for a 100-positive-image dataset, more epochs on the nano model was the
better accuracy-per-hour trade-off.

## Measured results (honest numbers, val split incl. 65 negatives)

| Metric | Value |
|---|---|
| Precision | 0.491 |
| Recall | 0.402 |
| mAP@0.5 | **0.409** |
| mAP@0.5:0.95 | 0.150 |
| Clean-road images falsely flagged (conf ≥ 0.25) | 1 / 65 (1.5%) |
| Pothole images with ≥1 detection (conf ≥ 0.25) | 93 / 100 |
| Inference speed (CPU) | ~29–45 ms/frame |

## Honest limitations

- mAP50 of 0.41 is moderate, not production-grade. With only 100 unique
  positive training images, rare/small/distant potholes are missed
  (recall 0.40). Bigger datasets (e.g. RDD2022, thousands of images) and a
  GPU would substantially improve this.
- Severity is an AI-estimated heuristic from bbox size/position — it is not
  a certified engineering measurement (labeled as such in the app).
- False positives are rare but not zero; raising the confidence threshold
  trades recall for precision. Defaults: conf 0.25, IoU 0.45.

## Deployment

- Weights: `ai-service/models/best.pt`
- `ai-service/.env`: `ENABLE_DEMO_MODE=false`, `AI_MODEL_TYPE=detect`,
  `ENABLE_SEGMENTATION=false`
- Verified end-to-end: clean-road video → 0 unique potholes through the full
  video pipeline; 10/10 sample pothole val images detected via `/predict/image`.

---

# v2 — large-model retrain, FINAL (2026-12-10)

Replaces both v1 (nano) and the interim v2 checkpoint (epoch 17) in production.
Motivation: v1 missed small/distant potholes (100 unique positives was far too
little data), so a much larger model was trained on a much larger dataset.

## Data (expanded dataset, `ml/datasets/pothole-expanded.yaml`)

- Sources merged + content-hash deduped: Roboflow mirror A, rupesh002
  (715 imgs), MWPD (3139 imgs) → 3953 unique positives + background negatives.
- 3707 train / 411 valid (deterministic 90/10, seed 0).
- **Golden test: 100 images — the ORIGINAL v1 test split, never trained on.**
  All before/after claims below are measured on this split only.

## Training

- `yolo11m.pt` (COCO-pretrained; 20.03M params, 67.8 GFLOPs — ~8x nano).
- 45 epochs completed (no early stop), batch 16, imgsz 640, cos_lr, seed 0,
  save_period 2, early-stop patience 12 (never triggered), CPU-only.
- Run 2026-11-07 → 2026-12-10 with 4 user-requested pause/resume cycles
  (resumable launcher `ml/training/train_v2.py`, `last.pt` every epoch).
- Final validation (411 imgs): **mAP50 0.766 · mAP50-95 0.402 · P 0.795 · R 0.700**.
- `best.pt` = best-fitness weights, stripped for inference (38.6 MB).

## Golden-test results (100 never-trained images, imgsz 640)

| Metric | nano v1 | interim v2 (ep17) | **final v2 (deployed)** |
|---|---|---|---|
| mAP@0.5 | 0.361 | 0.448 | **0.5483** (+52% vs nano) |
| mAP@0.5:0.95 | 0.115 | 0.197 | **0.2576** (+124% vs nano) |
| Precision | 0.504 | 0.553 | **0.569** |
| Recall | 0.349 | 0.457 | **0.539** (+54% vs nano) |

### Image-level recall (fraction of 100 golden positives with ≥1 detection)

| imgsz | conf | interim v2 | **final v2** |
|---|---|---|---|
| 640 | 0.10 | 95% | **97%** |
| 640 | 0.15 | 91% | **93%** |
| 640 | 0.20 | — | **88%** |
| 640 | 0.25 | 83% | **85%** |
| 640 | 0.35 | 76% | 75% (±1 image, noise) |
| 960 | 0.10 | 97% | **99%** |
| 960 | 0.15 | 92% | **99%** |
| 960 | 0.20 | — | **93%** |
| 960 | 0.25 | 83% | **89%** |
| 960 | 0.35 | 70% | **80%** |

### Background false positives (16 clean-road valid images, imgsz 640)

| conf | interim v2 | **final v2** |
|---|---|---|
| 0.15 | 6/16 | **4/16** |
| 0.20 | 4/16 | **3/16** |
| 0.25 | 4/16 | **3/16** |

(Caveat carried from earlier evals: these negatives overlap the nano's training
set, so nano's near-zero FP rate on them is memorization-biased and not shown.)

## Deployment (2026-12-10)

- `ai-service/models/best.pt` = final v2 weights; AI service restarted, healthy.
- E2E verified after deploy: `/predict/frame` + frontend proxy; consistency-test
  golden image → main pothole at 0.769 conf with a tighter box than interim.
- Rollback weights kept: `best-v2-epoch17-interim.pt`, `best-nano-v1.pt`.
- App default confidence 0.20 (tuned during interim; kept — final model at 0.20
  gives 88% @640 / 93% @960 image recall with 3/16 background FP).
- Inference on CPU ~230–250 ms/frame at 640 idle (slower under concurrent load).

## Honest limitations (unchanged in kind, reduced in degree)

- Recall is much better but not perfect: ~7–12% of golden images still have no
  detection at conf 0.20 @640 (mostly small/distant/heavily shadowed potholes).
  960px inference recovers most of those (93–99%) at ~2x CPU cost.
- Severity remains an AI-estimated visual heuristic, not a certified measurement.
- Trained on public datasets; unusual road types/lighting may still degrade it.
