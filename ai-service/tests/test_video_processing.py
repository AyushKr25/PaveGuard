"""Regression tests for worker capacity, tracking and sampled video output."""
import asyncio
from io import BytesIO
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import cv2
import numpy as np
from fastapi import UploadFile

from app.main import InferenceCapacity
from app.schemas import BoundingBox, Detection
from app.services.job_manager import JobManager
from app.tracking.tracker import LiveTrackers, ObjectTracker
from app.video.processor import VideoProcessor


def detection(confidence=0.9):
    return Detection(id="sample", class_name="pothole", confidence=confidence,
                     bbox=BoundingBox(x1=4, y1=5, x2=40, y2=41))


def test_tracking_isolated_and_bounded(monkeypatch):
    clock = Mock(return_value=1.0)
    monkeypatch.setattr("app.tracking.tracker.time.monotonic", clock)
    pool = LiveTrackers(ObjectTracker(min_detection_frames=2), capacity=2)
    first = pool.for_user("a")
    assert not first.update([detection()], 100)
    assert not pool.for_user("b").update([detection()], 101)
    assert pool.for_user("a").update([detection()], 102)
    pool.for_user("c")
    assert list(pool.users) == ["a", "c"]
    clock.return_value = 65
    assert pool.for_user("a") is not first


def test_tracker_expires_by_processed_frames_not_wall_timestamp():
    tracker = ObjectTracker(timeout=1)
    tracker.update([detection()], 1_800_000_000_000)
    tracker.update([], 1_800_000_000_500)
    tracker.update([], 1_800_000_001_000)
    assert not tracker.tracks


def test_one_inference_at_a_time_but_polling_still_works():
    async def run():
        app = AsyncMock()
        capacity = InferenceCapacity(app)
        scope = dict(type="http", method="POST", path="/predict/video")
        send = AsyncMock()
        async with capacity.slot:
            await capacity(scope, None, send)
            assert send.await_args_list[0].args[0]["status"] == 429
            app.assert_not_awaited()
            await capacity(dict(scope, path="/jobs/1", method="GET"), None, send)
            app.assert_awaited_once()
        await capacity(scope, None, send)
        assert app.await_count == 2
    asyncio.run(run())


def test_sampling_preserves_duration_deduplicates_and_cleans_files(tmp_path, monkeypatch):
    async def run():
        monkeypatch.setattr("app.video.processor.tempfile.tempdir", str(tmp_path))
        capture = Mock()
        capture.get.side_effect = {cv2.CAP_PROP_FRAME_COUNT: 0, cv2.CAP_PROP_FPS: 10,
                                   cv2.CAP_PROP_FRAME_WIDTH: 64, cv2.CAP_PROP_FRAME_HEIGHT: 64}.__getitem__
        capture.grab.side_effect = [True] * 8 + [False]
        capture.retrieve.return_value = True, np.zeros((64, 64, 3), dtype=np.uint8)
        monkeypatch.setattr(cv2, "VideoCapture", Mock(return_value=capture))
        writer = Mock()

        def create_writer(path, codec, fps, size):
            assert fps == 5 and size == (64, 64)
            Path(path).write_bytes(b"sample")
            return writer

        monkeypatch.setattr(cv2, "VideoWriter", create_writer)
        model = Mock()
        model.predict.side_effect = lambda *args, **kwargs: [detection()]
        manager = JobManager(str(tmp_path / "jobs"))
        tracker = ObjectTracker()
        processor = VideoProcessor(model, tracker, None, manager)
        upload = UploadFile(file=BytesIO(b"sample"), filename="test.mp4")
        await manager.create_job("sample", "video", upload, {}, "owner")
        await processor.process_video("sample", upload, 0.2, 0.45, 5, True)
        job = await manager.get_job("sample")
        assert job.status == "completed" and len(job.detections) == 1
        assert job.total_frames == 8 and job.processed_frames == writer.write.call_count == 4
        assert tracker.frame_count == 0
        capture.release.assert_called_once()
        writer.release.assert_called_once()
        result = Path(manager.result_files["sample"])
        assert result.exists() and not (result.parent / "input.mp4").exists()
        await manager.cleanup_old_jobs(max_age_hours=0)
        assert not result.exists() and not manager.result_files
    asyncio.run(run())


def test_cancelled_job_cannot_resume(tmp_path):
    async def run():
        manager = JobManager(str(tmp_path / "jobs"))
        model = Mock()
        upload = UploadFile(file=BytesIO(b"sample"), filename="test.mp4")
        await manager.create_job("cancel", "video", upload, {}, "owner")
        await manager.cancel_job("cancel")
        await VideoProcessor(model, None, None, manager).process_video("cancel", upload, 0.2, 0.5, 5, True)
        model.predict.assert_not_called()
        assert (await manager.get_job("cancel")).status == "cancelled"
    asyncio.run(run())


def test_image_and_frame_inference_allow_concurrent_health_checks(monkeypatch):
    """Render polls health even while the single inference slot is occupied."""
    import threading
    import app.main as main
    from app.schemas import ModelInfo

    model = Mock()
    model.device.type = "cpu"
    model.model_info = ModelInfo(
        name="detector", version="test", task="detect", weights_path="test",
        device="cpu", half_precision=False, image_size=640, classes=["pothole"],
        confidence_threshold=0.2, iou_threshold=0.45,
    )
    image = np.zeros((64, 64, 3), dtype=np.uint8)
    monkeypatch.setattr(main, "inference_engine", model)
    monkeypatch.setattr(main, "validate_upload", AsyncMock())
    monkeypatch.setattr(main, "scan_upload", AsyncMock())
    monkeypatch.setattr(main, "load_image_from_upload", AsyncMock(return_value=image))
    monkeypatch.setattr(main, "base64_to_image", lambda _: image)

    async def check(operation):
        started = asyncio.Event()
        release = threading.Event()
        loop = asyncio.get_running_loop()

        def predict(*args, **kwargs):
            loop.call_soon_threadsafe(started.set)
            if not release.wait(3):
                raise AssertionError("Inference blocked the health check")
            return []

        model.predict.side_effect = predict
        task = asyncio.create_task(operation)
        try:
            await asyncio.wait_for(started.wait(), timeout=2)
            health = await asyncio.wait_for(main.health_check(), timeout=1)
            assert health.model_loaded and not task.done()
        finally:
            release.set()
            await task

    asyncio.run(check(main.predict_image(None, None, None, False, True)))
    asyncio.run(check(main._predict_frame_body({"image_base64": "aGVsbG8="})))
