from fastapi import FastAPI, File, UploadFile, Form, HTTPException, Depends, BackgroundTasks, Request, Header
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, FileResponse
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from contextlib import asynccontextmanager
import cv2
import uvicorn
import logging
import time
import uuid
import os
from pathlib import Path
from typing import Optional, List, Dict, Any
import asyncio
import hmac

from app.config import settings
from app.schemas import (
    HealthResponse, ModelInfo, DetectionResponse, Detection, 
    BoundingBox, SegmentationMask, Severity, SeverityRequest,
    VideoJobRequest, VideoJobResponse, JobStatusResponse,
    ErrorResponse
)
from app.inference.engine import InferenceEngine
from app.tracking.tracker import LiveTrackers, ObjectTracker
from app.severity.estimator import SeverityEstimator
from app.video.processor import VideoProcessor
from app.services.job_manager import JobManager
from app.utils.image import load_image_from_upload, image_to_base64, base64_to_image
from app.security import (
    IMAGE_TYPES,
    VIDEO_TYPES,
    read_json_body,
    validate_frame_payload,
    validate_image_dimensions,
    validate_inference_fps,
    validate_threshold,
    validate_timestamp,
    validate_upload,
)
from app.malware import scan_upload
from app.rate_limit import RateLimitMiddleware

# Configure logging
logging.basicConfig(level=settings.log_level.upper())
logger = logging.getLogger(__name__)

# Global instances
inference_engine: Optional[InferenceEngine] = None
live_trackers: Optional[LiveTrackers] = None
severity_estimator: Optional[SeverityEstimator] = None
video_processor: Optional[VideoProcessor] = None
job_manager: Optional[JobManager] = None

security = HTTPBearer(auto_error=False)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan manager"""
    global inference_engine, live_trackers, severity_estimator, video_processor, job_manager
    
    logger.info("Starting SmartPothole AI Service...")
    
    app.state.start_time = time.time()
    cv2.setNumThreads(1)
    # Initialize job manager
    job_manager = JobManager(storage_dir=str(Path(settings.temp_dir) / 'jobs'))
    
    # Initialize inference engine. The ONNX backend avoids importing PyTorch
    # and is intended for memory-constrained CPU production hosts.
    try:
        engine_class = InferenceEngine
        provider = settings.model_provider.strip().lower()
        if provider == "onnx" or Path(settings.model_path).suffix.lower() == ".onnx":
            from app.inference.onnx_engine import OnnxInferenceEngine

            engine_class = OnnxInferenceEngine
        elif provider != "ultralytics":
            raise ValueError(f"Unsupported AI model provider: {settings.model_provider}")

        inference_engine = engine_class(
            model_path=settings.model_path,
            model_type=settings.model_type,
            device=settings.device,
            half_precision=settings.half_precision,
            image_size=settings.image_size,
            confidence_threshold=settings.confidence_threshold,
            iou_threshold=settings.iou_threshold,
            enable_segmentation=settings.enable_segmentation,
            enable_demo_mode=settings.enable_demo_mode,
        )
        logger.info(f"Model loaded: {inference_engine.model_info}")
    except Exception as e:
        logger.error(f"Failed to load model: {e}")
        if not settings.enable_demo_mode:
            raise
    
    tracker = None
    if settings.enable_tracking:
        tracker = ObjectTracker(
            min_detection_frames=settings.track_min_detection_frames,
            timeout=settings.track_timeout,
            dedup_distance=settings.track_dedup_distance,
            min_confidence=settings.track_min_confidence,
        )
    
    live_trackers = LiveTrackers(tracker) if tracker else None

    # Initialize severity estimator
    severity_estimator = SeverityEstimator(config_path=settings.severity_config_path)
    
    # Initialize video processor
    video_processor = VideoProcessor(
        inference_engine=inference_engine,
        tracker=tracker,
        severity_estimator=severity_estimator,
        job_manager=job_manager,
    )
    
    logger.info("AI Service started successfully")
    
    yield
    
    # Cleanup
    logger.info("Shutting down AI Service...")
    if job_manager:
        await job_manager.shutdown()


async def authorize_job_access(job_id: str, user_id: Optional[str]):
    """Enforce object-level authorization for one user's video job.

    Returns 404 for jobs owned by someone else so IDs cannot be enumerated.
    Jobs created before ownership was introduced have no owner and therefore
    remain inaccessible (deny by default).
    """
    if not user_id:
        raise HTTPException(status_code=401, detail="Authenticated user identity required")
    if not job_manager:
        raise HTTPException(status_code=503, detail="Job manager not available")

    job = await job_manager.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")

    record = job_manager.jobs.get(job_id, {})
    if record.get("owner_id") != user_id:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


app = FastAPI(
    title="SmartPothole AI Service",
    description="AI-powered pothole detection and severity estimation API",
    version="1.0.0",
    lifespan=lifespan,
    # No public schema/docs surface unless explicitly enabled.
    docs_url="/docs" if settings.enable_docs else None,
    redoc_url="/redoc" if settings.enable_docs else None,
    openapi_url="/openapi.json" if settings.enable_docs else None,
)

class InferenceCapacity:
    """Reserve one worker through the entire response, including video background tasks."""

    def __init__(self, app):
        self.app = app
        self.slot = asyncio.Lock()

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http' or scope['method'] != 'POST' or scope['path'] not in {
            '/predict/video', '/predict/image', '/predict/frame', '/track/frame',
        }:
            return await self.app(scope, receive, send)
        if self.slot.locked():
            busy = JSONResponse(status_code=429, content={
                'detail': 'A scan is already running. Please try again shortly.',
            }, headers={'Retry-After': '3'})
            return await busy(scope, receive, send)
        async with self.slot:
            await self.app(scope, receive, send)


# Keep health checks, progress polling and cancellation available while scanning.
app.add_middleware(InferenceCapacity)

# Dependencies are normally checked after FastAPI reads multipart form data.
# Reject unauthenticated requests before parsing or spooling an upload.
@app.middleware("http")
async def authenticate_body(request: Request, call_next):
    if request.method in {"POST", "PUT", "PATCH"}:
        try:
            await verify_secret(request)
        except HTTPException as exc:
            return await http_exception_handler(request, exc)
    return await call_next(request)


# Keep CORS outside rate limiting and early upload authentication
# and 429 responses still carry the CORS headers browsers need to read them.
app.add_middleware(RateLimitMiddleware)

# CORS: explicit origins, methods and headers. The service authenticates with a
# shared secret header, not cookies, so credentials are disabled.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=[
        "Accept",
        "Content-Type",
        "Origin",
        "X-AI-Service-Secret",
        "X-User-Id",
    ],
    expose_headers=["Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining"],
    max_age=600,
)


async def verify_secret(request: Request):
    """Verify the shared secret sent by the frontend via X-AI-Service-Secret.

    Deny by default: an unconfigured secret disables protected endpoints
    instead of exposing them publicly. Comparison is constant-time.
    """
    if not settings.ai_service_secret:
        logger.error("AI_SERVICE_SECRET is not configured; rejecting protected request")
        raise HTTPException(
            status_code=503,
            detail="AI service authentication is not configured",
        )
    provided = request.headers.get("X-AI-Service-Secret")
    if not provided:
        raise HTTPException(status_code=401, detail="API secret required")
    if not provided.isascii() or not hmac.compare_digest(provided, settings.ai_service_secret):
        raise HTTPException(status_code=401, detail="Invalid API secret")
    return True


@app.get("/health", response_model=HealthResponse)
async def health_check():
    """Health check endpoint"""
    # In demo mode there is no real model, but the service is functional —
    # model_info.name reports "DEMO-MockDetector" so clients can label results.
    model_loaded = inference_engine is not None and (
        inference_engine.model is not None or settings.enable_demo_mode
    )
    
    return HealthResponse(
        status="healthy" if model_loaded else "degraded",
        model_loaded=model_loaded,
        model_info=inference_engine.model_info if inference_engine else None,
        uptime_seconds=time.time() - app.state.start_time if hasattr(app.state, 'start_time') else 0,
        gpu_available=inference_engine.device.type == "cuda" if inference_engine else False,
        memory_usage_mb=0,  # Would need psutil to get actual memory
    )


@app.get("/ready")
async def readiness_check():
    """Readiness check for Kubernetes"""
    model_loaded = inference_engine is not None and (
        inference_engine.model is not None or settings.enable_demo_mode
    )
    return {"ready": model_loaded, "model_loaded": model_loaded}


@app.get("/model", response_model=ModelInfo)
async def get_model_info(_: bool = Depends(verify_secret)):
    """Get model information"""
    if not inference_engine:
        raise HTTPException(status_code=503, detail="Model not loaded")
    return inference_engine.model_info


@app.post("/predict/image", response_model=DetectionResponse)
async def predict_image(
    file: UploadFile = File(...),
    confidence_threshold: Optional[float] = Form(None),
    iou_threshold: Optional[float] = Form(None),
    return_annotated: bool = Form(False),
    _: bool = Depends(verify_secret),
):
    """Single image detection"""
    if not inference_engine:
        raise HTTPException(status_code=503, detail="Model not loaded")

    await validate_upload(file, IMAGE_TYPES, settings.max_upload_size)
    await scan_upload(file)
    confidence_threshold = validate_threshold(confidence_threshold, "confidence_threshold")
    iou_threshold = validate_threshold(iou_threshold, "iou_threshold")

    try:
        # Load image
        image = await load_image_from_upload(file, max_bytes=settings.max_upload_size)
        validate_image_dimensions(image, settings.max_image_pixels)
        
        # Run inference
        start_time = time.time()
        detections = await asyncio.to_thread(
            inference_engine.predict, image,
            confidence_threshold=confidence_threshold if confidence_threshold is not None else settings.confidence_threshold,
            iou_threshold=iou_threshold if iou_threshold is not None else settings.iou_threshold,
        )
        latency_ms = int((time.time() - start_time) * 1000)

        # Estimate severity for each detection
        for det in detections:
            if severity_estimator:
                det.severity = severity_estimator.estimate(
                    bbox=det.bbox,
                    segmentation=det.segmentation,
                    confidence=det.confidence,
                    image_width=image.shape[1],
                    image_height=image.shape[0],
                )
        
        # Generate annotated image if requested
        annotated_base64 = None
        if return_annotated and detections:
            annotated = inference_engine.draw_detections(image, detections)
            annotated_base64 = image_to_base64(annotated)
        
        return DetectionResponse(
            detections=detections,
            model=inference_engine.model_info,
            processing={
                "latency_ms": latency_ms,
                "image_width": image.shape[1],
                "image_height": image.shape[0],
            },
            annotated_image=annotated_base64,
        )
        
    except HTTPException:
        raise
    except (ValueError, cv2.error) as e:
        logger.warning(f"Rejected image upload: {e}")
        raise HTTPException(status_code=400, detail="Invalid image file or image exceeds the 16 megapixel limit")
    except Exception as e:
        logger.error(f"Image prediction failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Image prediction failed")


@app.post("/predict/frame", response_model=DetectionResponse)
async def predict_frame(
    request: Request,
    _: bool = Depends(verify_secret),
):
    """Single frame detection (for live camera). Accepts JSON:
    { image_base64, timestamp, confidence_threshold?, iou_threshold? }"""
    body = await read_json_body(request, settings.max_upload_size)
    return await _predict_frame_body(body, request.headers.get('X-User-Id'))


async def _predict_frame_body(body: dict, user_id: Optional[str] = None):
    if not inference_engine:
        raise HTTPException(status_code=503, detail="Model not loaded")

    image_base64 = validate_frame_payload(body.get("image_base64"), settings.max_upload_size)
    confidence_threshold = validate_threshold(body.get("confidence_threshold"), "confidence_threshold")
    iou_threshold = validate_threshold(body.get("iou_threshold"), "iou_threshold")
    track = bool(body.get("track", False))
    if track and not user_id:
        raise HTTPException(status_code=401, detail="Authenticated user identity required")
    tracker = live_trackers.for_user(user_id) if track and live_trackers else None
    timestamp = validate_timestamp(body.get("timestamp")) or int(time.time() * 1000)

    try:
        # Decode base64 image
        image = base64_to_image(image_base64)
        validate_image_dimensions(image, settings.max_image_pixels)

        # Run inference
        start_time = time.time()
        detections = await asyncio.to_thread(
            inference_engine.predict, image,
            confidence_threshold=confidence_threshold if confidence_threshold is not None else settings.confidence_threshold,
            iou_threshold=iou_threshold if iou_threshold is not None else settings.iou_threshold,
        )
        latency_ms = int((time.time() - start_time) * 1000)

        # Apply tracking if requested
        if track and tracker:
            detections = tracker.update(detections, timestamp)

        # Estimate severity
        for det in detections:
            if severity_estimator:
                det.severity = severity_estimator.estimate(
                    bbox=det.bbox,
                    segmentation=det.segmentation,
                    confidence=det.confidence,
                    image_width=image.shape[1],
                    image_height=image.shape[0],
                    track_history=tracker.get_track_history(det.track_id) if tracker and det.track_id else None,
                )

        return DetectionResponse(
            detections=detections,
            model=inference_engine.model_info,
            processing={
                "latency_ms": latency_ms,
                "image_width": image.shape[1],
                "image_height": image.shape[0],
            },
        )

    except HTTPException:
        raise
    except ValueError as e:
        logger.warning(f"Invalid frame payload: {e}")
        raise HTTPException(status_code=400, detail="Invalid image frame")
    except Exception as e:
        logger.error(f"Frame prediction failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Frame prediction failed")


@app.post("/track/frame", response_model=DetectionResponse)
async def track_frame(
    request: Request,
    _: bool = Depends(verify_secret),
):
    """Frame detection with tracking. Accepts the same JSON body as
    /predict/frame — tracking is always applied."""
    body = await read_json_body(request, settings.max_upload_size)
    body["track"] = True
    return await _predict_frame_body(body, request.headers.get('X-User-Id'))


@app.post("/predict/video", response_model=VideoJobResponse)
async def predict_video(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    confidence_threshold: Optional[float] = Form(None),
    iou_threshold: Optional[float] = Form(None),
    inference_fps: int = Form(5),
    return_annotated: bool = Form(True),
    _: bool = Depends(verify_secret),
    x_user_id: Optional[str] = Header(None, alias="X-User-Id"),
):
    """Start async video processing job owned by the authenticated user."""
    if not x_user_id:
        raise HTTPException(status_code=401, detail="Authenticated user identity required")
    if not video_processor:
        raise HTTPException(status_code=503, detail="Video processor not available")

    await validate_upload(file, VIDEO_TYPES, settings.max_upload_size)
    await scan_upload(file)
    confidence_threshold = validate_threshold(confidence_threshold, "confidence_threshold")
    iou_threshold = validate_threshold(iou_threshold, "iou_threshold")
    inference_fps = validate_inference_fps(inference_fps)

    await job_manager.cleanup_old_jobs(max_age_hours=1)
    job_id = str(uuid.uuid4())
    await job_manager.create_job(
        job_id=job_id,
        job_type="video",
        input_file=file,
        params={
            "confidence_threshold": confidence_threshold if confidence_threshold is not None else settings.confidence_threshold,
            "iou_threshold": iou_threshold if iou_threshold is not None else settings.iou_threshold,
            "inference_fps": inference_fps,
            "return_annotated": return_annotated,
        },
        owner_id=x_user_id,
    )
    
    # Start processing in background
    background_tasks.add_task(
        video_processor.process_video,
        job_id=job_id,
        file=file,
        confidence_threshold=confidence_threshold if confidence_threshold is not None else settings.confidence_threshold,
        iou_threshold=iou_threshold if iou_threshold is not None else settings.iou_threshold,
        inference_fps=inference_fps,
        return_annotated=return_annotated,
    )
    
    return VideoJobResponse(job_id=job_id, status="queued")


@app.get("/jobs/{job_id}", response_model=JobStatusResponse)
async def get_job_status(
    job_id: str,
    _: bool = Depends(verify_secret),
    x_user_id: Optional[str] = Header(None, alias="X-User-Id"),
):
    """Get video processing job status for its owner only."""
    return await authorize_job_access(job_id, x_user_id)


@app.post("/jobs/{job_id}/cancel")
async def cancel_job(
    job_id: str,
    _: bool = Depends(verify_secret),
    x_user_id: Optional[str] = Header(None, alias="X-User-Id"),
):
    """Cancel a processing job for its owner only."""
    await authorize_job_access(job_id, x_user_id)
    success = await job_manager.cancel_job(job_id)
    return {"cancelled": success}


@app.get("/jobs/{job_id}/result")
async def get_job_result(
    job_id: str,
    _: bool = Depends(verify_secret),
    x_user_id: Optional[str] = Header(None, alias="X-User-Id"),
):
    """Download an annotated video for its owner only."""
    job = await authorize_job_access(job_id, x_user_id)
    if job.status != "completed":
        raise HTTPException(status_code=409, detail=f"Job is {job.status}, not completed")

    result_file = job_manager.result_files.get(job_id)
    if not result_file or not Path(result_file).exists():
        raise HTTPException(status_code=404, detail="Annotated result not available for this job")

    return FileResponse(
        result_file,
        media_type="video/mp4",
        filename=f"annotated-{job_id}.mp4",
    )


@app.post("/severity", response_model=Severity)
async def estimate_severity(
    request: SeverityRequest,
    _: bool = Depends(verify_secret),
):
    """Estimate severity from detection features"""
    if not severity_estimator:
        raise HTTPException(status_code=503, detail="Severity estimator not available")
    
    severity = severity_estimator.estimate(
        bbox=request.bbox,
        segmentation=request.segmentation,
        confidence=request.confidence,
        image_width=request.image_width,
        image_height=request.image_height,
        track_history=request.track_history,
    )
    
    return severity


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    return JSONResponse(
        status_code=exc.status_code,
        content=ErrorResponse(
            error=exc.detail,
            status_code=exc.status_code,
        ).model_dump(),
    )


@app.exception_handler(Exception)
async def general_exception_handler(request: Request, exc: Exception):
    logger.error(f"Unhandled exception: {exc}", exc_info=True)
    return JSONResponse(
        status_code=500,
        content=ErrorResponse(
            error="Internal server error",
            status_code=500,
        ).model_dump(),
    )


if __name__ == "__main__":
    # Render (and some other platforms) inject PORT. An explicit AI_PORT still
    # wins so Docker/Railway deployments can pin 8000. Uvicorn's reloader is a
    # development tool and is disabled unless AI_RELOAD=true.
    port = settings.port if os.environ.get("AI_PORT") else int(os.environ.get("PORT", settings.port))
    reload_enabled = os.environ.get("AI_RELOAD", "false").strip().lower() in {"1", "true", "yes", "on"}
    uvicorn.run(
        "app.main:app",
        host=settings.host,
        port=port,
        workers=settings.workers,
        log_level=settings.log_level,
        reload=reload_enabled,
    )