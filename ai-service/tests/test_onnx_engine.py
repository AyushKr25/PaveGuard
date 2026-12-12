from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import pytest

from app.inference.onnx_engine import OnnxInferenceEngine


class FakeSession:
    def __init__(self, output):
        self.output = output
        self.last_blob = None

    def get_inputs(self):
        return [SimpleNamespace(name="images")]

    def get_modelmeta(self):
        return SimpleNamespace(custom_metadata_map={"names": "{0: 'pothole'}"})

    def run(self, _outputs, inputs):
        self.last_blob = inputs["images"]
        return [self.output]


def make_engine(output):
    session = FakeSession(output)
    with patch("app.inference.onnx_engine._create_session", return_value=session):
        engine = OnnxInferenceEngine(
            model_path="models/best.onnx",
            model_type="detect",
            image_size=640,
            confidence_threshold=0.20,
            enable_segmentation=False,
        )
    # Existence is checked only for real sessions; the fake covers parsing and
    # preprocessing without requiring model weights in the test suite.
    return engine, session


def test_onnx_predict_maps_letterboxed_box_to_original_coordinates():
    # One candidate: center=(320, 320), size=(100, 100), confidence=0.9.
    output = np.array([[[320.0], [320.0], [100.0], [100.0], [0.9]]])
    with patch("pathlib.Path.exists", return_value=True):
        engine, session = make_engine(output)

    image = np.zeros((640, 1280, 3), dtype=np.uint8)
    detections = engine.predict(image)

    assert session.last_blob.shape == (1, 3, 640, 640)
    assert session.last_blob.dtype == np.float32
    assert float(session.last_blob.min()) >= 0.0
    assert float(session.last_blob.max()) <= 1.0
    assert len(detections) == 1
    detection = detections[0]
    assert detection.class_name == "pothole"
    assert detection.confidence == pytest.approx(0.9)
    # scale=0.5, left=0, top=160 for a 1280x640 input image.
    assert detection.bbox.x1 == 540.0
    assert detection.bbox.x2 == 740.0
    assert detection.bbox.y1 == 220.0
    assert detection.bbox.y2 == 420.0
    assert engine.model_info.name == "YOLO-ONNX"
    assert engine.model_info.device == "cpu"
    assert engine.device.type == "cpu"


def test_onnx_predict_applies_confidence_filter_and_nms():
    # Two overlapping candidates. NMS must retain only the more confident one.
    output = np.array(
        [[
            [320.0, 324.0],
            [320.0, 320.0],
            [100.0, 100.0],
            [100.0, 100.0],
            [0.9, 0.8],
        ]]
    )
    with patch("pathlib.Path.exists", return_value=True):
        engine, _ = make_engine(output)
    detections = engine.predict(np.zeros((640, 640, 3), dtype=np.uint8))
    assert len(detections) == 1
    assert detections[0].confidence == pytest.approx(0.9)


def test_onnx_predict_returns_no_detections_below_threshold():
    output = np.array([[[320.0], [320.0], [100.0], [100.0], [0.1]]])
    with patch("pathlib.Path.exists", return_value=True):
        engine, _ = make_engine(output)
    assert engine.predict(np.zeros((640, 640, 3), dtype=np.uint8)) == []


def test_onnx_backend_rejects_segmentation_configuration(tmp_path):
    model = tmp_path / "best.onnx"
    model.write_bytes(b"test")
    try:
        OnnxInferenceEngine(
            model_path=str(model),
            model_type="segmentation",
            enable_segmentation=True,
        )
    except ValueError as exc:
        assert "detection only" in str(exc)
    else:
        raise AssertionError("segmentation configuration must be rejected")
