"""Turn a straightened facade (with trees, people and missing corners) into a clean wall texture of a given length."""

from __future__ import annotations

import cv2
import numpy as np


def trim(img: np.ndarray, valid: np.ndarray, min_row: float = 0.45, min_col: float = 0.3):
    """Crop to the rows/columns that are mostly visible facade (drops sky, roof clutter, grass)."""
    rows = valid.mean(axis=1)
    cols = valid.mean(axis=0)
    r = np.where(rows >= min_row * rows.max())[0]
    c = np.where(cols >= min_col * cols.max())[0]
    if len(r) < 10 or len(c) < 10:
        return img, valid
    y0, y1 = r[0], r[-1] + 1
    x0, x1 = c[0], c[-1] + 1
    return img[y0:y1, x0:x1], valid[y0:y1, x0:x1]


def period(img: np.ndarray, valid: np.ndarray, axis: int, lo_frac: float = 0.03, hi_frac: float = 0.34) -> int | None:
    """Dominant repeat (px) along axis 1 (bays) or 0 (floors).

    Self-similarity: mean absolute difference between the facade and itself shifted by each lag
    (visible pixels only). The base period is the smallest lag whose difference is within 10% of the
    best; it must be clearly better than a typical lag, or there's no repeat.
    """
    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).astype(np.float32)
    n_full = g.shape[axis]
    k = min(1.0, 512 / n_full)
    if k < 1:
        size = (int(g.shape[1] * k), g.shape[0]) if axis == 1 else (g.shape[1], int(g.shape[0] * k))
        g = cv2.resize(g, size, interpolation=cv2.INTER_AREA)
        valid = cv2.resize(valid.astype(np.uint8), size, interpolation=cv2.INTER_NEAREST) > 0
    if axis == 0:
        g, valid = g.T, valid.T
    n = g.shape[1]
    lo, hi = max(3, int(lo_frac * n)), max(4, int(hi_frac * n))
    if hi <= lo + 2:
        return None
    d = np.full(hi, np.inf)
    for lag in range(lo, hi):
        m = valid[:, :-lag] & valid[:, lag:]
        if m.sum() < 0.15 * valid.size:
            continue
        d[lag] = np.abs(g[:, :-lag] - g[:, lag:])[m].mean()
    fin = d[np.isfinite(d)]
    if len(fin) < 3:
        return None
    best = fin.min()
    if best > 0.8 * np.median(fin):  # no clear repeat
        return None
    minima = [i for i in range(lo + 1, hi - 1) if np.isfinite(d[i]) and d[i] <= d[i - 1] and d[i] <= d[i + 1]]
    for i in minima:
        if d[i] <= 1.1 * best:
            return int(round(i / k))
    return int(round(int(np.argmin(d)) / k))


def fill(img: np.ndarray, valid: np.ndarray, px: int | None, py: int | None) -> np.ndarray:
    """Fill invalid pixels from the same spot one/two/... bays (then floors) away, then inpaint the rest."""
    out = img.copy()
    ok = valid.copy()
    h, w = ok.shape
    for p, axis in ((px, 1), (py, 0)):
        if not p:
            continue
        for k in (1, -1, 2, -2, 3, -3, 4, -4, 6, -6, 8, -8):
            if ok.all():
                break
            shift = k * p
            src = np.roll(out, shift, axis=axis)
            sok = np.roll(ok, shift, axis=axis)
            # np.roll wraps around: forbid sources that came from the other side.
            wrap = np.zeros_like(ok)
            n = w if axis == 1 else h
            lo_, hi_ = (0, shift) if shift > 0 else (n + shift, n)
            if axis == 1:
                wrap[:, lo_:hi_] = True
            else:
                wrap[lo_:hi_, :] = True
            take = ~ok & sok & ~wrap
            out[take] = src[take]
            ok |= take
    if not ok.all():
        # Leftovers: OpenCV inpainting (at reduced size for speed on big holes, then pasted back).
        s = min(1.0, 900 / max(h, w))
        small = cv2.resize(out, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
        m = cv2.resize((~ok).astype(np.uint8) * 255, (small.shape[1], small.shape[0]), interpolation=cv2.INTER_NEAREST)
        m = cv2.dilate(m, np.ones((3, 3), np.uint8))
        filled = cv2.inpaint(small, m, 5, cv2.INPAINT_TELEA)
        up = cv2.resize(filled, (w, h), interpolation=cv2.INTER_CUBIC)
        out[~ok] = up[~ok]
    return out


def _cmp(img: np.ndarray) -> np.ndarray:
    """What bays/floors are compared on: brightness, plus depth (channel 3, 0..255) when the image
    carries it, so a band that sticks out (canopy, balcony) never passes for a regular one."""
    bgr = img[..., :3].astype(np.float32)
    g = 0.114 * bgr[..., 0] + 0.587 * bgr[..., 1] + 0.299 * bgr[..., 2]
    if img.ndim == 3 and img.shape[2] > 3:
        g = 0.5 * g + 1.0 * img[..., 3].astype(np.float32)
    return g


def _band_diff(a: np.ndarray, b: np.ndarray, bands: int = 24) -> float:
    """Worst band of the two blocks' difference, each band scored by its strongest 20% of pixel
    differences: thin one-off details (lettering, a lamp) in any band make blocks unlike."""
    d = np.abs(a - b)
    worst = 0.0
    for r in np.array_split(np.arange(d.shape[0]), bands):
        v = d[r].ravel()
        if len(v):
            worst = max(worst, float(np.mean(np.partition(v, int(0.8 * len(v)))[int(0.8 * len(v)) :])))
    return worst


def _regular_spot(g: np.ndarray, p: int, lo: int, hi: int, side: int) -> int | None:
    """Start of the block (width p, along axis 1) in [lo, hi] most like its neighbour on `side`
    (-1 = before it, +1 = after it): the outer, regular part of the facade. A one-off band
    (canopy, lettering) differs from its neighbour and is never picked."""
    n = g.shape[1]
    cand = []
    for x in range(max(lo, p if side < 0 else 0), min(hi, n - p - (p if side > 0 else 0)) + 1, max(1, p // 4)):
        nb = g[:, x - p : x] if side < 0 else g[:, x + p : x + 2 * p]
        cand.append((x, _band_diff(g[:, x : x + p], nb)))
    if not cand:
        return None
    best = min(d for _, d in cand)
    # Of the near-best, the one nearest the outer end (furthest from the one-off middle).
    good = [x for x, d in cand if d <= 1.25 * best]
    return min(good) if side < 0 else max(good)


def unique_columns(g: np.ndarray, p: int, bands: int = 24) -> np.ndarray:
    """Per column: True if, in any horizontal band, it matches neither the column one bay to the left
    nor one bay to the right (lettering, an entrance, a tower: things that occur once)."""
    h, w = g.shape
    score = np.zeros(w, np.float32)
    left = np.full_like(g, np.inf)
    right = np.full_like(g, np.inf)
    left[:, p:] = np.abs(g[:, p:] - g[:, :-p])
    right[:, :-p] = np.abs(g[:, :-p] - g[:, p:])
    d = np.minimum(left, right)
    d[~np.isfinite(d)] = 0
    for r in np.array_split(np.arange(h), bands):
        score = np.maximum(score, d[r].mean(axis=0))
    k = max(3, p // 8)
    score = np.convolve(score, np.ones(k) / k, "same")
    uniq = score > 2.0 * np.median(score)
    # A margin round one-off features, so an inserted bay doesn't end on the edge of a letter.
    return np.convolve(uniq.astype(np.float32), np.ones(2 * k + 1), "same") > 0


def end_bays(img: np.ndarray, p: int, zone: float = 0.4) -> list[int]:
    """Start x of a regular bay near each end (left, right), as far out as possible, containing no
    one-off column. Facades are usually one-off in the middle (entrance, tower, sign) and regular
    towards the ends, so that's where bays are added or removed."""
    g = _cmp(img)
    w = g.shape[1]
    uniq = unique_columns(g, p)
    step = max(1, p // 8)
    ok = lambda x: not uniq[x : x + p].any()  # noqa: E731
    left = [x for x in range(p, int(zone * w) - p + 1, step) if ok(x)]
    right = [x for x in range(int((1 - zone) * w), w - 2 * p + 1, step) if ok(x)]
    out = []
    if left:
        out.append(min(left))
    if right:
        out.append(max(right))
    if not out:  # nothing clean: fall back to the most regular spots
        out = [x for x in (_regular_spot(g, p, 0, int(zone * w) - p, -1), _regular_spot(g, p, int((1 - zone) * w), w, +1)) if x is not None]
    return out


def fit_height(img: np.ndarray, target_h: int, p: int | None, guard: int | None = None) -> np.ndarray:
    """Make the facade target_h px tall by repeating / removing whole floors (period p).

    The repeated floor is taken just below the roofline (typical upper floors) and must end before
    `guard`, the first row of anything one-off below (a canopy, found by depth), so ground floors,
    canopies and plinths are never copied. The seam is invisible because the floors repeat."""
    h = img.shape[0]
    if p and abs(target_h - h) > p / 3:
        y0 = int(0.04 * h)
        limit = guard if guard is not None else h
        if y0 + p + 2 <= limit:
            n = int(round(abs(target_h - h) / p))
            unit = img[y0 : y0 + p]
            at = y0 + p
            if target_h > h:
                img = np.concatenate([img[:at], *([unit] * n), img[at:]], axis=0)
            elif n:
                n = min(n, max(0, (limit - at) // p))
                img = np.concatenate([img[:y0], img[y0 + n * p :]], axis=0)
    inter = cv2.INTER_AREA if img.shape[0] > target_h else cv2.INTER_LINEAR
    return _resize(img, img.shape[1], target_h, inter)


def _resize(img: np.ndarray, w: int, h: int, inter) -> np.ndarray:
    """cv2.resize for any number of channels (it handles at most 4 at once)."""
    if img.ndim == 2 or img.shape[2] <= 4:
        return cv2.resize(img, (w, h), interpolation=inter)
    return np.dstack([cv2.resize(img[..., c], (w, h), interpolation=inter) for c in range(img.shape[2])])


def fit_length(img: np.ndarray, target_w: int, p: int | None) -> np.ndarray:
    """Make the facade target_w px wide by adding/removing whole bays near both ends (the middle stays real)."""
    h, w = img.shape[:2]
    if p and 4 * p < w:
        xs = end_bays(img, p)
        n = int(round(abs(target_w - w) / p))
        if xs and n:
            counts = [n // len(xs) + (1 if i < n % len(xs) else 0) for i in range(len(xs))]
            # Work from the right so earlier x positions stay valid.
            for x, k in sorted(zip(xs, counts), reverse=True):
                if not k:
                    continue
                if target_w > w:
                    bay = img[:, x : x + p]
                    img = np.concatenate([img[:, :x], *([bay] * k), img[:, x:]], axis=1)
                else:
                    k = min(k, max(0, (img.shape[1] - x - p) // p))
                    img = np.concatenate([img[:, :x], img[:, x + k * p :]], axis=1)
    return _resize(img, target_w, h, cv2.INTER_AREA if img.shape[1] > target_w else cv2.INTER_LINEAR)


def clean_facade(img: np.ndarray, facade: np.ndarray, occluded: np.ndarray) -> tuple[np.ndarray, int | None, int | None]:
    # Crop by "is facade"; replace only what's hidden (trees, people, outside the photo): unlabelled
    # bits of the wall (lettering, lamps, pipes) are real and stay.
    keep = facade & ~occluded
    rows = keep.mean(axis=1)
    cols = keep.mean(axis=0)
    r = np.where(rows >= 0.45 * rows.max())[0]
    c = np.where(cols >= 0.3 * cols.max())[0]
    if len(r) >= 10 and len(c) >= 10:
        sl = (slice(r[0], r[-1] + 1), slice(c[0], c[-1] + 1))
        img, keep, occluded = img[sl], keep[sl], occluded[sl]
    px = period(img, keep, axis=1)
    # Floors: measured on the upper part, where storeys repeat (ground floors, canopies and plinths don't).
    top = int(0.55 * img.shape[0])
    py = period(img[:top], keep[:top], axis=0, lo_frac=0.15, hi_frac=0.75)
    return fill(img, ~occluded, px, py), px, py
