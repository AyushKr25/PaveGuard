from __future__ import annotations

import ast
import logging
import time
from pathlib import Path
from typing import List, Optional

import cv2
import numpy as np

from app.config import settings
from app.inference.engine import InferenceEngine
from app.schemas import BoundingBox, Detection, ModelInfo

logger = logging.getLogger(__name__)


class CpuDevice:
    """Small torch.device-compatible surface used by the health endpoint."""

    type = "cpu"

    def __str__(self) -> str:
        return "cpu"


def _create_session(model_path: Path):
    """Create a memory-constrained CPU session.

    Importing ONNX Runtime here keeps the module importable in development
    environments that only use the Ultralytics backend.
    """
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    # Do not retain large CPU arenas or memory patterns on small hosts. This
    # trades some allocation speed for a lower steady-state memory footprint.
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    options.log_severity_level = 2
    return ort.InferenceSession(
        str(model_path),
        sess_options=options,
        providers=["CPUExecutionProvider"],
    )


class OnnxInferenceEngine(InferenceEngine):
    """YOLO detection inference using ONNX Runtime without PyTorch.

    The public interface intentionally matches InferenceEngine so image and
    video processing, severity estimation, tracking, and response schemas stay
    unchanged. This backend currently supports detection models, not YOLO
    segmentation exports.
    """

    def __init__(
        self,
        model_path: str,
        model_type: str = "detect",
        device: str = "cpu",
        half_precision: bool = False,
        image_size: int = 640,
        confidence_threshold: float = 0.20,
        iou_threshold: float = 0.45,
        enable_segmentation: bool = False,
        enable_demo_mode: bool = False,
    ):
        if device not in {"", "auto", "cpu"}:
            raise ValueError("The ONNX backend supports CPU inference only")
        self.model_path = Path(model_path)
        self.model_type = model_type
        self.device = CpuDevice()
        self.half_precision = False
        self.image_size = image_size
        self.confidence_threshold = confidence_threshold
        self.iou_threshold = iou_threshold
        self.enable_segmentation = enable_segmentation
        self.enable_demo_mode = enable_demo_mode
        self.model = None
        self.model_names: List[str] = []
        self.input_name: Optional[str] = None
        self._load_model()

    def _load_model(self):
        if self.enable_demo_mode:
            logger.warning("DEMO MODE enabled: ONNX backend will return mock detections")
            self.model_names = ["pothole"]
            return
        if self.model_type != "detect" or self.enable_segmentation:
            raise ValueError(
                "The ONNX backend currently supports detection only. Set "
                "AI_MODEL_TYPE=detect and ENABLE_SEGMENTATION=false."
            )
        if not self.model_path.exists():
            raise FileNotFoundError(
                f"ONNX model weights not found at {self.model_path}. Set "
                "AI_MODEL_URL so the container can download them."
            )

        logger.info("Loading ONNX model from %s on cpu", self.model_path)
        self.model = _create_session(self.model_path)
        inputs = self.model.get_inputs()
        if len(inputs) != 1:
            raise ValueError("The detection ONNX model must have exactly one input")
        self.input_name = inputs[0].name
        self.model_names = self._read_class_names()
        logger.info("ONNX model loaded successfully. Classes: %s", self.model_names)

    def _read_class_names(self) -> List[str]:
        try:
            metadata = self.model.get_modelmeta().custom_metadata_map
            raw_names = metadata.get("names")
            if raw_names:
                names = ast.literal_eval(raw_names)
                if isinstance(names, dict):
                    return [str(names[key]) for key in sorted(names)]
                if isinstance(names, (list, tuple)):
                    return [str(name) for name in names]
        except Exception as exc:
            logger.warning("Could not read ONNX class metadata: %s", exc)

        # PaveGuard's trained model has one class. Keep a useful fallback for
        # exports that do not carry Ultralytics metadata.
        return ["pothole"]

    @property
    def model_info(self) -> ModelInfo:
        if self.model is None:
            return super().model_info
        return ModelInfo(
            name="YOLO-ONNX",
            version=settings.model_version,
            task=self.model_type,
            weights_path=str(self.model_path),
            device="cpu",
            half_precision=False,
            image_size=self.image_size,
            confidence_threshold=self.confidence_threshold,
            iou_threshold=self.iou_threshold,
            classes=self.model_names,
        )

    def _preprocess(self, image: np.ndarray):
        if image is None or image.ndim != 3 or image.shape[2] != 3:
            raise ValueError("Expected a BGR image with shape (height, width, 3)")
        height, width = image.shape[:2]
        if height <= 0 or width <= 0:
            raise ValueError("Image dimensions must be positive")

        scale = min(self.image_size / width, self.image_size / height)
        resized_width = max(1, round(width * scale))
        resized_height = max(1, round(height * scale))
        resized = cv2.resize(
            image,
            (resized_width, resized_height),
            interpolation=cv2.INTER_LINEAR,
        )

        canvas = np.full(
            (self.image_size, self.image_size, 3),
            114,
            dtype=np.uint8,
        )
        left = (self.image_size - resized_width) // 2
        top = (self.image_size - resized_height) // 2
        canvas[top : top + resized_height, left : left + resized_width] = resized

        # Convert directly to contiguous NCHW RGB without extra float copies.
        blob = cv2.dnn.blobFromImage(canvas, scalefactor=1 / 255.0, swapRB=True)
        return blob, scale, left, top

    def predict(
        self,
        image: np.ndarray,
        confidence_threshold: Optional[float] = None,
        iou_threshold: Optional[float] = None,
    ) -> List[Detection]:
        if self.model is None:
            return self._mock_detections(
                image,
                confidence_threshold=(
                    confidence_threshold
                    if confidence_threshold is not None
                    else self.confidence_threshold
                ),
            )

        conf = confidence_threshold if confidence_threshold is not None else self.confidence_threshold
        iou = iou_threshold if iou_threshold is not None else self.iou_threshold
        blob, scale, left, top = self._preprocess(image)
        output = self.model.run(None, {self.input_name: blob})[0]
        return self._parse_output(output, image.shape[:2], scale, left, top, conf, iou)

    def _parse_output(
        self,
        output: np.ndarray,
        image_shape,
        scale: float,
        left: int,
        top: int,
        confidence_threshold: float,
        iou_threshold: float,
    ) -> List[Detection]:
        predictions = np.squeeze(np.asarray(output), axis=0)
        if predictions.ndim != 2 or predictions.shape[1] < 5:
            # Raw YOLO detect exports are (batch, 4 + classes, candidates).
            if predictions.ndim == 2 and predictions.shape[0] >= 5:
                predictions = predictions.T
            else:
                raise ValueError(f"Unexpected ONNX detection output shape: {predictions.shape}")
        elif predictions.shape[0] < predictions.shape[1]:
            predictions = predictions.T

        if predictions.shape[0] == 0:
            return []

        boxes_xywh = predictions[:, :4].astype(np.float32)
        class_scores = predictions[:, 4:]
        class_ids = np.argmax(class_scores, axis=1)
        confidences = class_scores[np.arange(len(class_ids)), class_ids]
        keep = confidences >= confidence_threshold
        boxes_xywh = boxes_xywh[keep]
        class_ids = class_ids[keep]
        confidences = confidences[keep]
        if len(confidences) == 0:
            return []

        centers = boxes_xywh[:, :2]
        sizes = boxes_xywh[:, 2:]
        nms_boxes = np.column_stack((centers - sizes / 2, sizes))
        indices = cv2.dnn.NMSBoxes(
            nms_boxes.tolist(),
            confidences.astype(float).tolist(),
            confidence_threshold,
            iou_threshold,
            top_k=300,
        )
        if indices is None or len(indices) == 0:
            return []

        height, width = image_shape
        detections: List[Detection] = []
        timestamp = int(time.time() * 1000)
        for output_index, index in enumerate(np.asarray(indices).reshape(-1)):
            center_x, center_y, box_width, box_height = boxes_xywh[index]
            x1 = (center_x - box_width / 2 - left) / scale
            y1 = (center_y - box_height / 2 - top) / scale
            x2 = (center_x + box_width / 2 - left) / scale
            y2 = (center_y + box_height / 2 - top) / scale
            class_id = int(class_ids[index])
            class_name = (
                self.model_names[class_id]
                if class_id < len(self.model_names)
                else f"class_{class_id}"
            )
            detections.append(
                Detection(
                    id=f"det_{output_index}_{timestamp}",
                    class_name=class_name,
                    confidence=float(confidences[index]),
                    bbox=BoundingBox(
                        x1=float(max(0, min(x1, width))),
                        y1=float(max(0, min(y1, height))),
                        x2=float(max(0, min(x2, width))),
                        y2=float(max(0, min(y2, height))),
                    ),
                    segmentation=None,
                    severity=None,
                )
            )
        return detections
