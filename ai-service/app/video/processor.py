import asyncio
import logging
import math
import shutil
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import cv2
from fastapi import HTTPException

from app.config import settings
from app.inference.engine import InferenceEngine
from app.security import save_upload_to_path, validate_video_metadata
from app.services.job_manager import JobManager
from app.severity.estimator import SeverityEstimator
from app.tracking.tracker import ObjectTracker

logger = logging.getLogger(__name__)

# A decoder holds multiple reference frames alongside the model and encoder.
MAX_VIDEO_PIXELS = 1920 * 1080
MAX_RESULTS = 5000


def _utc_now():
    return datetime.now(timezone.utc).replace(tzinfo=None).isoformat()


class VideoProcessor:
    """Process one video at a time with a tracker local to the job."""

    def __init__(
        self,
        inference_engine: InferenceEngine,
        tracker: Optional[ObjectTracker],
        severity_estimator: SeverityEstimator,
        job_manager: JobManager,
    ):
        self.inference_engine = inference_engine
        self.tracker = tracker
        self.severity_estimator = severity_estimator
        self.job_manager = job_manager

    async def process_video(
        self,
        job_id: str,
        file,
        confidence_threshold: float,
        iou_threshold: float,
        inference_fps: int,
        return_annotated: bool,
    ):
        temp_dir = Path(tempfile.mkdtemp(prefix="video_"))
        input_path = temp_dir / "input.mp4"
        output_path = temp_dir / "annotated.mp4"
        cap = writer = None
        keep_result = False
        try:
            await save_upload_to_path(file, input_path, settings.max_upload_size)
            if self.job_manager.jobs[job_id]["status"] == "cancelled":
                return
            await self.job_manager.update_job(job_id, {
                "status": "processing", "started_at": _utc_now(),
            })
            # FFmpeg's default thread count follows host cores, not container
            # limits. Each additional decoder thread can retain a full frame.
            cap = cv2.VideoCapture(
                str(input_path), cv2.CAP_FFMPEG, [cv2.CAP_PROP_N_THREADS, 1]
            )
            if not cap.isOpened():
                raise ValueError("Could not open video file")
            total_frames = max(0, int(cap.get(cv2.CAP_PROP_FRAME_COUNT)))
            fps = cap.get(cv2.CAP_PROP_FPS)
            if not math.isfinite(fps) or fps <= 0:
                fps = 30
            width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
            height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
            validate_video_metadata(
                total_frames, width, height, settings.max_video_frames,
                min(settings.max_image_pixels, MAX_VIDEO_PIXELS),
            )
            frame_skip = max(1, int(fps / inference_fps))
            if return_annotated:
                writer = cv2.VideoWriter(
                    str(output_path), cv2.VideoWriter_fourcc(*"mp4v"),
                    fps / frame_skip, (width, height),
                )
                if not writer.isOpened():
                    raise ValueError("Could not initialize video encoder")

            tracker = self.tracker.fresh() if self.tracker else None
            best = {}
            processed_frames = frame_idx = 0
            while cap.grab():
                if frame_idx >= settings.max_video_frames:
                    raise HTTPException(status_code=413, detail="Video frame limit exceeded")
                frame_idx += 1
                if (frame_idx - 1) % frame_skip:
                    if frame_idx % 30 == 0:
                        await asyncio.sleep(0)
                    continue
                if self.job_manager.jobs[job_id]["status"] == "cancelled":
                    return
                ok, frame = cap.retrieve()
                if not ok or frame.shape[:2] != (height, width):
                    raise ValueError("Invalid or variable frame dimensions")
                # Keep the event loop free for health checks and job polling.
                detections = await asyncio.to_thread(
                    self.inference_engine.predict, frame,
                    confidence_threshold=confidence_threshold, iou_threshold=iou_threshold,
                )
                if self.job_manager.jobs[job_id]["status"] == "cancelled":
                    return
                if tracker:
                    detections = tracker.update(detections, frame_idx - 1)
                for det in detections:
                    if self.severity_estimator:
                        history = tracker.get_track_history(det.track_id) if tracker and det.track_id else None
                        det.severity = self.severity_estimator.estimate(
                            bbox=det.bbox, segmentation=det.segmentation, confidence=det.confidence,
                            image_width=width, image_height=height, track_history=history,
                        )
                    # Retain only the strongest observation for each track.
                    key = det.track_id or (frame_idx, det.id)
                    if key not in best or det.confidence > best[key].confidence:
                        best[key] = det
                    if len(best) > MAX_RESULTS:
                        raise HTTPException(status_code=413, detail="Too many detections. Use a shorter clip.")

                if writer:
                    writer.write(self.inference_engine.draw_detections(frame, detections) if detections else frame)
                del frame
                processed_frames += 1
                progress = min(99, int(frame_idx * 100 / total_frames)) if total_frames else 0
                await self.job_manager.update_job(job_id, {
                    "progress": progress, "processed_frames": processed_frames, "total_frames": total_frames,
                })

            if not processed_frames:
                raise ValueError("No decodable video frames")
            if self.job_manager.jobs[job_id]["status"] == "cancelled":
                return
            if writer:
                writer.release()
                writer = None
                if not output_path.is_file() or not output_path.stat().st_size:
                    raise ValueError("Video encoding failed")
            await self.job_manager.update_job(job_id, {
                "status": "completed", "progress": 100,
                "processed_frames": processed_frames, "total_frames": frame_idx,
                "detections": [d.model_dump() for d in best.values()],
                "completed_at": _utc_now(),
                "result_url": f"/api/jobs/{job_id}/result" if return_annotated else None,
            })
            if return_annotated:
                self.job_manager.result_files[job_id] = str(output_path)
                keep_result = True
        except Exception as exc:
            logger.exception("Video processing failed for job %s", job_id)
            if self.job_manager.jobs[job_id]["status"] != "cancelled":
                await self.job_manager.update_job(job_id, {
                    "status": "failed", "completed_at": _utc_now(),
                    "error_message": exc.detail if isinstance(exc, HTTPException)
                    else "Unable to process this video. Try a shorter MP4 clip at 1080p or below.",
                })
        finally:
            if cap is not None:
                cap.release()
            if writer is not None:
                writer.release()
            if keep_result:
                input_path.unlink(missing_ok=True)
            else:
                shutil.rmtree(temp_dir, ignore_errors=True)
