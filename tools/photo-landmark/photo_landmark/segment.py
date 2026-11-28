"""Semantic segmentation (SegFormer-B0, ADE20K, ONNX): which pixels are building and which are in the way."""

from __future__ import annotations

import json
from pathlib import Path

import cv2
import numpy as np

MODELS = Path(__file__).resolve().parent.parent / ".models"
MODEL = MODELS / "segformer-b0-ade.onnx"
MODEL_URL = "https://huggingface.co/Xenova/segformer-b0-finetuned-ade-512-512/resolve/main/onnx/model.onnx"

# ADE20K classes that are part of a facade (the rest: sky, trees, people, cars, poles... are not).
FACADE = {
    "wall", "building", "windowpane", "door", "house", "column", "skyscraper", "railing", "stairs",
    "awning", "blind", "screen door", "stairway", "balcony", "tower", "arcade", "signboard", "chimney",
}
OCCLUDER = {
    "tree", "plant", "palm", "person", "car", "bicycle", "pole", "streetlight", "flower", "grass", "truck",
    "van", "bus", "minibike", "motorbike", "traffic light", "flag", "bench", "fence", "bannister",
}
SKY = {"sky"}


class Segmenter:
    def __init__(self):
        import onnxruntime as ort

        if not MODEL.exists():
            raise SystemExit(f"Segmentation model missing: download {MODEL_URL} to {MODEL}")
        self.sess = ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])
        cfg = json.loads((MODELS / "segformer-config.json").read_text()) if (MODELS / "segformer-config.json").exists() else None
        labels = cfg["id2label"] if cfg else {}
        self.names = {int(k): v.strip() for k, v in labels.items()}
        ids = lambda names: np.array([i for i, n in self.names.items() if n in names], dtype=np.int32)  # noqa: E731
        self.facade_ids = ids(FACADE)
        self.occluder_ids = ids(OCCLUDER)
        self.sky_ids = ids(SKY)
        self.input = self.sess.get_inputs()[0].name

    def labels(self, img_bgr: np.ndarray, size: int = 512) -> np.ndarray:
        """Per-pixel ADE20K class ids at the image's resolution."""
        return self.analyze(img_bgr, size)[0]

    def analyze(self, img_bgr: np.ndarray, size: int = 512) -> tuple[np.ndarray, np.ndarray]:
        """(class ids, probability that something is in front of the building) at the image's
        resolution. Tiles wide images so detail survives."""
        H0, W0 = img_bgr.shape[:2]
        # Work at <= 1024 px on the long side (150 class maps at full size would need GBs), scale back up.
        ds = min(1.0, 1024 / max(H0, W0))
        if ds < 1:
            img_bgr = cv2.resize(img_bgr, (int(W0 * ds), int(H0 * ds)), interpolation=cv2.INTER_AREA)
        h, w = img_bgr.shape[:2]
        rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB).astype(np.float32) / 255
        mean = np.array([0.485, 0.456, 0.406], np.float32)
        std = np.array([0.229, 0.224, 0.225], np.float32)
        # Square tiles (side = the short side) spread along the long side: panoramas would be squashed
        # into the model's square input otherwise.
        side = min(w, h)
        n = max(1, int(np.ceil(max(w, h) / side - 0.15)))
        logits_full = np.zeros((150, h, w), np.float32)
        weight = np.zeros((h, w), np.float32)
        for k in range(n):
            off = int(round(k * (max(w, h) - side) / (n - 1))) if n > 1 else 0
            x0, y0, x1, y1 = (off, 0, off + side, h) if w >= h else (0, off, w, off + side)
            if n == 1:
                x0, y0, x1, y1 = 0, 0, w, h
            tile = cv2.resize(rgb[y0:y1, x0:x1], (size, size), interpolation=cv2.INTER_AREA)
            x = ((tile - mean) / std).transpose(2, 0, 1)[None]
            out = self.sess.run(None, {self.input: x})[0][0]  # (150, size/4, size/4)
            up = np.stack([cv2.resize(c, (x1 - x0, y1 - y0), interpolation=cv2.INTER_LINEAR) for c in out])
            logits_full[:, y0:y1, x0:x1] += up
            weight[y0:y1, x0:x1] += 1
        logits = logits_full / np.maximum(weight, 1)
        lab = np.argmax(logits, axis=0).astype(np.int32)
        e = np.exp(logits - logits.max(axis=0, keepdims=True))
        p_occ = e[self.occluder_ids].sum(axis=0) / e.sum(axis=0)
        if ds < 1:
            lab = cv2.resize(lab, (W0, H0), interpolation=cv2.INTER_NEAREST)
            p_occ = cv2.resize(p_occ.astype(np.float32), (W0, H0), interpolation=cv2.INTER_LINEAR)
        return lab, p_occ

    def masks(self, labels: np.ndarray, p_occ: np.ndarray | None = None) -> dict[str, np.ndarray]:
        # Foliage in front of a wall is often only half "tree" to the model: 30% is enough to drop it.
        occ = np.isin(labels, self.occluder_ids) if p_occ is None else (p_occ > 0.3) | np.isin(labels, self.occluder_ids)
        # The model's masks are coarse (1/4 resolution): grow occluders so the edges of trees and
        # people (thin branches, hair) don't leak into the texture.
        r = max(3, int(0.006 * max(labels.shape)))
        occ = cv2.dilate(occ.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))) > 0
        fac = np.isin(labels, self.facade_ids) & ~occ
        return {"facade": fac, "occluder": occ, "sky": np.isin(labels, self.sky_ids)}


def colorize(labels: np.ndarray) -> np.ndarray:
    rng = np.random.default_rng(1)
    pal = rng.integers(40, 255, (256, 3), dtype=np.uint8)
    return pal[labels % 256]
