# Large-Model Training Run — State & Resume Guide

Everything needed to stop this work at any point and resume later with zero loss.

## Current run (v2 — the "much larger model" retrain)

| Item | Value |
|---|---|
| Goal | Fix under-detection (missed potholes) in image / video / live modes |
| Model | `yolo11m.pt` (COCO-pretrained, ~20M params — ~8x the deployed nano) |
| Dataset | `ml/datasets/pothole-expanded.yaml` — 3707 train / 411 valid (positives ~3953, ~4.9x original; sources: raw mirror + rupesh002 + MWPD, content-hash deduped, seed 0) |
| Golden test | `ml/datasets/pothole-expanded/golden/` (100 imgs) — NEVER trained on; used only for honest before/after eval |
| Hparams | epochs 45 (early stop patience 12), batch 16, imgsz 640, CPU, workers 6, cos_lr, seed 0, save_period 2 |
| Pace | ~55–75 min/epoch on this machine → full run ≈ 1.7–2.5 days |
| Run dir | `ml/training/runs/pothole-detect-v2-xlarge/` |
| Baseline to beat | deployed nano on golden split: mAP50 **0.361**, mAP50-95 **0.115**, P **0.504**, R **0.349**; image recall 91%/85%/74% @ conf 0.15/0.25/0.35 |

## Checkpoints (all under `ml/training/runs/pothole-detect-v2-xlarge/weights/`)

| File | Meaning |
|---|---|
| `last.pt` | End of the most recent completed epoch — **the resume point**, rewritten every epoch |
| `best.pt` | Best validation mAP seen so far — usable for deployment at ANY time, improves as training progresses |
| `epoch2.pt`, `epoch4.pt`, … | Milestone snapshots every 2 epochs (safety net if `last.pt` ever corrupts) |

**Resume tested end-to-end (2026-11-07):** trainer killed mid-epoch-2 → watchdog relaunched it → log shows `RESUMING from ...last.pt` → training continued at epoch 2 without restarting.

## Interim golden-split evals (never-trained golden, imgsz 640, conf sweep iou 0.45)

Baseline (deployed nano): mAP50 0.361 | mAP50-95 0.115 | P 0.504 | R 0.349 | image recall 91%/85%/74% @ conf 0.15/0.25/0.35

| Checkpoint | mAP50 | mAP50-95 | P | R | recall@0.15/0.25/0.35 |
|---|---|---|---|---|---|
| epoch-6 best.pt (2026-11-08) | 0.361 | 0.133 | 0.477 | 0.372 | 96% / 78% / 60% |
| epoch-10/11 best.pt (2026-11-08) | 0.401 | 0.170 | 0.495 | 0.375 | 90% / 77% / 65% |

FP on valid-split backgrounds (16 imgs, imgsz 640): nano 0/16 @0.25 (1/16 @0.10-0.20) vs
v2 2/16 @0.25, 4/16 @0.20, 6/16 @0.15, 6/16 @0.10. v2 is better-calibrated (probability
mass shifted to lower conf) -> NOT deployed at interim stage; deploy when operating-point
recall AND precision clearly dominate, then retune conf (likely 0.15-0.20) with FP re-check.

## Reliability lessons (2026-11-09)

- **Keep the laptop PLUGGED IN while training runs.** Overnight holes (~11.5h) happened
  twice because the machine was unplugged: battery drain -> critical-battery hibernate
  overrides the keep-awake assertion; a second unplug event also killed processes.
- System keep-awake (SetThreadExecutionState ES_SYSTEM_REQUIRED) is asserted by the
  watchdog while training runs — it prevents idle sleep but NOT critical-battery
  hibernate, and it is cleared as soon as training completes.
- Watchdog runs detached AND as scheduled task 'PaveGuard-TrainWatchdog' (every 5 min,
  battery-allowed, unlimited runtime, lockfile single-instance). If both die, relaunch
  with the manual resume command below, or `schtasks /Run /TN PaveGuard-TrainWatchdog`.
- Position: **TRAINING COMPLETE 2026-12-10 20:40 — all 45 epochs finished** (fourth resume,
  PID 49016, ran epoch 37 → 45 without interruption). Log: `TRAINING COMPLETE (best.pt present)`.
  Final validation (411 imgs): mAP50 0.766, mAP50-95 0.402, P 0.795, R 0.700.
  Best per-epoch val mAP50: ep43 0.77269; final best.pt = best-fitness (stripped, 38.6 MB).
  Best-mAP50 progression: ep22 0.639 → ep24 0.671 → ep30 0.716 → ep32 0.729 → ep36 0.739 → final 0.766+.
  **FINAL MODEL DEPLOYED 2026-12-10 ~21:00** → ai-service/models/best.pt (38.6 MB stripped,
  best-fitness weights). Golden (100 never-trained imgs): mAP50 **0.5483**, mAP50-95 **0.2576**,
  P 0.569, R 0.539 — beats interim (0.448/0.197/0.553/0.457) on every box metric.
  Rollback: best-v2-epoch17-interim.pt (interim) or best-nano-v1.pt (original).
  E2E verified via /predict/frame + frontend proxy after restart (2 detections on the
  consistency-test golden image: 0.769 MODERATE + 0.298 LOW).
  Full recall sweep + background FP results: %LOCALAPPDATA%\Temp\opencode\eval_final_results.json.
  `best.pt` = **epoch 36** (2026-12-10 00:51:20): val mAP50 **0.73875**, mAP50-95 **0.37526**,
  R 0.67634 (epoch 33: 0.71815; 34: 0.72095; 35: 0.73749).
  Best-checkpoint progression: ep22 0.639 → ep24 0.671 → ep30 0.716 → ep32 0.729 → **ep36 0.739**.
  9 epochs remain (37-45). Live dashboard :8899 shows STOPPED/PAUSED until resume.
  **No watchdog, no scheduled task** — resume via the manual command below.
  Deployed app model is still the epoch-17 interim; golden-eval the epoch-36 best.pt before
  any redeploy (must clearly beat interim golden 0.448 mAP50 / 0.197 mAP50-95).
  `best.pt` = **epoch 30** (2026-12-09 16:45): val mAP50 **0.71598**, mAP50-95 **0.35178**,
  R 0.64821 (epoch 29: 0.71261/0.35901; epoch 31: 0.70557/0.34347).
  Best-checkpoint progression: ep22 0.639 → ep24 0.671 → **ep30 0.716** mAP50.
  Live dashboard (read-only) still serves http://localhost:8899 and shows STOPPED/PAUSED;
  it resumes showing progress automatically when training resumes.
  **No watchdog, no scheduled task** — nothing auto-restarts; resume via manual command below.
  Deployed app model is still the epoch-17 interim; golden-eval the epoch-30 best.pt before
  any redeploy (must clearly beat interim golden 0.448 mAP50 / 0.197 mAP50-95).
  `best.pt` = **epoch 24** (val mAP50 **0.6713**, mAP50-95 **0.31646**, P 0.7297, R 0.6032;
  epoch 23: 0.6433/0.2925; epoch 25: 0.6489/0.2908). Improvement over epoch 22 (0.639/0.303).
  **No watchdog, no scheduled task** (user dislikes PowerShell pop-ups) — nothing auto-restarts.
  Resume with the same manual command below (wrapper auto-detects last.pt).
  The epoch-17 interim model is still deployed to the app; next step per plan: golden-split
  eval of the epoch-24 best.pt (deploy only if it clearly beats interim 0.448 mAP50 / 0.197 mAP50-95).
- **TO RESUME LATER** (one command — wrapper auto-detects last.pt and continues from epoch 23):
  ```powershell
  cd "C:\Users\ayush\OneDrive\Desktop\AI Pothole Detection"
  Start-Process -FilePath python -ArgumentList ('"{0}" --model yolo11m.pt --data "{1}\ml\datasets\pothole-expanded.yaml" --epochs 45 --batch 16 --workers 6 --cache none --save-period 2' -f "$PWD\ml\training\train_v2.py", $PWD) -WindowStyle Hidden
  ```
  Optionally also restore the auto-restart watchdog (it fires a PowerShell window every
  5 min — that is what annoyed you; skip it unless you want unattended resilience):
  ```powershell
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -ExecutionPolicy Bypass -File "C:\Users\ayush\AppData\Local\Temp\opencode\train-watchdog.ps1"'
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
  Register-ScheduledTask -TaskName 'PaveGuard-TrainWatchdog' -Action $action -Trigger $trigger -Settings $settings
  ```

Deploy only when the operating-point numbers (recall @0.25 with acceptable precision) clearly beat baseline.

## How to resume (3 options)

1. **Do nothing** — the watchdog (`train-watchdog.ps1`, launched detached) relaunches training automatically within ~5 min if the process dies, resuming from `last.pt`. It exits itself once training completes (`best.pt` final + `train()` returned).
2. **Manual resume** (after killing everything, reboot, etc.):
   ```powershell
   cd "C:\Users\ayush\OneDrive\Desktop\AI Pothole Detection"
   Start-Process -FilePath python -ArgumentList ('"{0}" --model yolo11m.pt --data "{1}\ml\datasets\pothole-expanded.yaml" --epochs 45 --batch 16 --workers 6 --cache none --save-period 2' -f "$PWD\ml\training\train_v2.py", $PWD) -WindowStyle Hidden
   ```
   The wrapper detects `weights/last.pt` and calls `YOLO(last.pt).train(resume=True)` — continues at the exact epoch it stopped.
3. **Watchdog restart**:
   ```powershell
   Start-Process powershell -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','C:\Users\ayush\AppData\Local\Temp\opencode\train-watchdog.ps1' -WindowStyle Hidden
   ```

## How to check progress

```powershell
Get-Content ml\training\runs\pothole-detect-v2-xlarge\results.csv -Tail 5   # per-epoch metrics
Get-Content C:\Users\ayush\AppData\Local\Temp\opencode\train-v2-out.log -Tail 3
Get-Content C:\Users\ayush\AppData\Local\Temp\opencode\train-v2.log         # launcher/resume history
Get-Content C:\Users\ayush\AppData\Local\Temp\opencode\watchdog.log -Tail 5 # auto-restart history
```

## How to stop everything cleanly (safe anytime)

```powershell
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*train-watchdog*' } | Stop-Process -Force
Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -like '*train_v2*' } | Stop-Process -Force
```
Killing mid-epoch loses only the in-flight epoch (at most ~1h); `last.pt` from the previous epoch is intact.

## After training (or anytime best.pt beats baseline) — evaluation & deployment

1. Evaluate vs baseline (golden split, same protocol):
   ```powershell
   cd "C:\Users\ayush\OneDrive\Desktop\AI Pothole Detection"
   python C:\Users\ayush\AppData\Local\Temp\opencode\eval_candidate.py --model ml\training\runs\pothole-detect-v2-xlarge\weights\best.pt
   ```
   (eval script also at pattern in temp dir; compares against baseline numbers above)
2. If better: back up old weights → deploy → restart service:
   ```powershell
   Copy-Item ai-service\models\best.pt ai-service\models\best-nano-v1.pt
   Copy-Item ml\training\runs\pothole-detect-v2-xlarge\weights\best.pt ai-service\models\best.pt -Force
   # restart AI service (uvicorn on :8000), then verify /api/ai/health + image/video/live e2e
   ```
3. Retune operating points from the golden P/R sweep (conf default in `ai-service/.env` → `AI_CONFIDENCE_THRESHOLD`), considering TTA / larger inference imgsz for small potholes; re-verify e2e.
4. Update `ml/TRAINING_RESULTS.md` with v2 honest numbers; commit scripts + docs (dataset itself stays local, gitignored).

## Services (independent of training)

- Frontend :3000 — `npm run dev` (frontend/)
- AI service :8000 — uvicorn `app.main:app` (ai-service/) — stays live during training; inference is slower under CPU contention but works.
- Frontend proxy: `/api/ai/*` → AI service (secret via `X-AI-Service-Secret`).

## Notes

- `ml/datasets/pothole-expanded*` is gitignored (rebuild with `python ml/scripts/build_expanded_dataset.py`; raw sources cached in `%TEMP%\opencode\dldata`).
- Nothing about this run blocks normal app usage; the deployed nano keeps serving until the new model is evaluated and swapped in.
