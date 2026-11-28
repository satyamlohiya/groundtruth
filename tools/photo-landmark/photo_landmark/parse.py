"""Facade parsing: what on a wall texture should be real 3D (window recesses, canopies, columns).

Two models, both local ONNX: SegFormer (what each pixel is: window, wall, awning...) and Depth
Anything V2 small (what stands out from the wall). Positions are returned in metres on the wall
(x along it from its start, z up from the ground), ready for the Blender builder.
"""

from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np

MODELS = Path(__file__).resolve().parent.parent / ".models"
DEPTH_MODEL = MODELS / "depth-anything-v2-small.onnx"
DEPTH_URL = "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model.onnx"


class Depth:
    def __init__(self):
        import onnxruntime as ort

        if not DEPTH_MODEL.exists():
            raise SystemExit(f"Depth model missing: download {DEPTH_URL} to {DEPTH_MODEL}")
        self.sess = ort.InferenceSession(str(DEPTH_MODEL), providers=["CPUExecutionProvider"])

    def __call__(self, img_bgr: np.ndarray, long_side: int = 1022) -> np.ndarray:
        """Relative inverse depth (bigger = nearer), at the image's size."""
        h, w = img_bgr.shape[:2]
        k = long_side / max(h, w)
        tw, th = max(14, int(round(w * k / 14)) * 14), max(14, int(round(h * k / 14)) * 14)
        x = cv2.resize(cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB), (tw, th), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
        x = ((x - [0.485, 0.456, 0.406]) / [0.229, 0.224, 0.225]).astype(np.float32).transpose(2, 0, 1)[None]
        d = self.sess.run(None, {"pixel_values": x})[0][0]
        return cv2.resize(d, (w, h), interpolation=cv2.INTER_LINEAR)


def _cluster(values: list[float], tol: float) -> list[float]:
    """Snap each value to the median of its cluster (values within tol of each other)."""
    if not values:
        return []
    order = np.argsort(values)
    groups, cur = [], [order[0]]
    for i in order[1:]:
        if values[i] - values[cur[-1]] <= tol:
            cur.append(i)
        else:
            groups.append(cur)
            cur = [i]
    groups.append(cur)
    out = list(values)
    for g in groups:
        m = float(np.median([values[i] for i in g]))
        for i in g:
            out[i] = m
    return out


def facade_maps(img: np.ndarray, seg, depth: Depth) -> tuple[np.ndarray, np.ndarray]:
    """On a cleaned, straight-on facade: (relief 0..1 where 0.5 = wall plane, >0.5 stands out,
    <0.5 is set back; window mask). Windows: segmentation's window/door pixels, plus rectangles
    the depth sees as recessed (small windows the segmentation calls wall)."""
    labels, _ = seg.analyze(img)
    ids = lambda *n: np.array([i for i, v in seg.names.items() if v in n], np.int32)  # noqa: E731
    wall = np.isin(labels, ids("wall", "building", "house", "skyscraper"))
    d = depth(img)
    ref = float(np.median(d[wall])) if wall.sum() > 100 else float(np.median(d))
    hi = float(np.percentile(d, 98)) - ref
    lo = ref - float(np.percentile(d, 2))
    rel = np.where(d >= ref, 0.5 + 0.5 * (d - ref) / max(hi, 1e-6), 0.5 - 0.5 * (ref - d) / max(lo, 1e-6))
    win = np.isin(labels, ids("windowpane", "door", "screen door", "blind"))
    # Window openings read as set back (depth) or as locally dark rectangles (glass, shade inside).
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).astype(np.float32)
    k = max(31, int(0.05 * max(img.shape[:2])) | 1)
    dark = gray < 0.62 * cv2.GaussianBlur(gray, (k, k), 0)
    recess = ((rel < 0.38) | dark).astype(np.uint8)
    recess = cv2.morphologyEx(recess, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(recess)
    for i in range(1, n):
        x, y, w, h, area = st[i]
        if area / max(w * h, 1) > 0.55 and 0.25 < w / max(h, 1) < 4:
            win[y : y + h, x : x + w] = True
    return np.clip(rel, 0, 1).astype(np.float32), win


def parse_wall(tex: np.ndarray, rel: np.ndarray, win_mask: np.ndarray, pxm: float, cfg: dict) -> dict:
    """Features of one wall (texture H x L px at pxm px/m, with its relief and window mask)."""
    h, w = tex.shape[:2]
    feats = {"windows": [], "slabs": [], "columns": []}
    m = lambda px: px / pxm  # noqa: E731
    zf = lambda py: (h - py) / pxm  # noqa: E731  image row -> height above ground

    # --- canopies / slabs: wide horizontal bands that stand out from the wall
    prot = (rel > 0.5 + 0.5 * float(cfg.get("protrusion", 0.45))).astype(np.uint8)
    rows = prot.mean(axis=1)
    band = rows > 0.25
    slab_rows = np.zeros(h, bool)
    y = 0
    while y < h:
        if not band[y]:
            y += 1
            continue
        y1 = y
        while y1 < h and band[y1]:
            y1 += 1
        bh = y1 - y
        cols = prot[y:y1].mean(axis=0) > 0.5
        xs = np.where(cols)[0]
        if len(xs) and m(bh) <= 2.5 and zf(y1) >= 2.0 and m(xs[-1] - xs[0]) >= 4:
            x0, x1 = int(xs[0]), int(xs[-1]) + 1
            out = float(cfg.get("canopy_depth", 2.2)) if m(bh) > 0.6 else 0.5
            colour = np.median(tex[y:y1, x0:x1].reshape(-1, 3), axis=0)[::-1] / 255
            feats["slabs"].append({"x0": m(x0), "x1": m(x1), "z0": zf(y1), "z1": zf(y), "out": out, "colour": colour.tolist()})
            slab_rows[y:y1] = True
            # Columns holding it up: narrow, tall shapes that stand out below it.
            below = (rel[y1:, x0:x1] > 0.62).astype(np.uint8)
            below = cv2.morphologyEx(below, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (3, max(3, int(0.8 * pxm)))))
            cn, _, cst, _ = cv2.connectedComponentsWithStats(below)
            for j in range(1, cn):
                cx, cy, cw, ch, _ = cst[j]
                if m(cw) <= 1.0 and m(ch) >= 0.6 * zf(y1):
                    col = np.median(tex[y1 + cy : y1 + cy + ch, x0 + cx : x0 + cx + cw].reshape(-1, 3), axis=0)[::-1] / 255
                    feats["columns"].append({"x": m(x0 + cx + cw / 2), "r": float(np.clip(m(cw) / 2, 0.15, 0.4)), "z1": zf(y1), "out": out, "colour": col.tolist()})
        y = y1

    # --- windows: rectangles in the window mask, aligned to floors and bays
    wm = cv2.morphologyEx(win_mask.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, lab, stats, _ = cv2.connectedComponentsWithStats(wm)
    rects = []
    for i in range(1, n):
        x, y, bw, bh, area = stats[i]
        if not (0.3 <= m(bw) <= 4.5 and 0.3 <= m(bh) <= 4.0) or area / (bw * bh) < 0.45:
            continue
        if slab_rows[y : y + bh].mean() > 0.3:
            continue
        rects.append([m(x), m(x + bw), zf(y + bh), zf(y)])
    if rects:
        # Real windows line up: snap edges to shared floor lines and bay lines.
        for k, tol in ((0, 0.25), (1, 0.25), (2, 0.3), (3, 0.3)):
            for r, v in zip(rects, _cluster([r[k] for r in rects], tol)):
                r[k] = v
        depth_m = float(cfg.get("window_depth", 0.3))
        for x0, x1, z0, z1 in rects:
            if x1 - x0 > 0.25 and z1 - z0 > 0.25:
                feats["windows"].append({"x0": x0, "x1": x1, "z0": z0, "z1": z1, "depth": depth_m})
    return feats


def protrusion_guard(rel: np.ndarray, cfg: dict | None = None) -> int | None:
    """First row (from the top) of a wide band that stands out: floors are never copied from below it."""
    t = 0.5 + 0.5 * float((cfg or {}).get("protrusion", 0.45))
    rows = (rel > t).mean(axis=1)
    hit = np.where(rows > 0.25)[0]
    return int(hit[0]) if len(hit) else None


def debug_image(tex: np.ndarray, feats: dict, pxm: float) -> np.ndarray:
    h = tex.shape[0]
    out = tex.copy()
    P = lambda x, z: (int(x * pxm), int(h - z * pxm))  # noqa: E731
    for wdw in feats["windows"]:
        cv2.rectangle(out, P(wdw["x0"], wdw["z1"]), P(wdw["x1"], wdw["z0"]), (255, 200, 0), 2)
    for s in feats["slabs"]:
        cv2.rectangle(out, P(s["x0"], s["z1"]), P(s["x1"], s["z0"]), (0, 0, 255), 3)
    for c in feats["columns"]:
        cv2.rectangle(out, P(c["x"] - c["r"], c["z1"]), P(c["x"] + c["r"], 0), (0, 255, 0), 2)
    return out
