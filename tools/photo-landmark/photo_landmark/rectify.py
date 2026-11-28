"""Find facades in a photo and straighten them: line segments -> vanishing points -> camera -> homography.

Deterministic (seeded RANSAC). Works on any photo with man-made straight lines; no camera data needed:
the focal length comes from the orthogonality of the vertical and horizontal vanishing points.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

WORK = 1600  # long side (px) for line detection


@dataclass
class Lines:
    seg: np.ndarray  # (n, 4) x1 y1 x2 y2
    hom: np.ndarray  # (n, 3) unit-normal homogeneous lines
    length: np.ndarray
    mid: np.ndarray  # (n, 2)
    dir: np.ndarray  # (n, 2) unit direction

    def subset(self, m):
        return Lines(self.seg[m], self.hom[m], self.length[m], self.mid[m], self.dir[m])


def detect_lines(gray: np.ndarray, min_frac: float = 0.025) -> Lines:
    lsd = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD)
    seg = lsd.detect(gray)[0]
    seg = np.zeros((0, 4), np.float64) if seg is None else seg.reshape(-1, 4).astype(np.float64)
    d = seg[:, 2:] - seg[:, :2]
    length = np.hypot(d[:, 0], d[:, 1])
    keep = length > min_frac * np.hypot(*gray.shape[:2])
    seg, d, length = seg[keep], d[keep], length[keep]
    p1 = np.c_[seg[:, :2], np.ones(len(seg))]
    p2 = np.c_[seg[:, 2:], np.ones(len(seg))]
    hom = np.cross(p1, p2)
    hom /= np.linalg.norm(hom[:, :2], axis=1, keepdims=True) + 1e-12
    return Lines(seg, hom, length, (seg[:, :2] + seg[:, 2:]) / 2, d / (length[:, None] + 1e-12))


def angle_err(lines: Lines, vp: np.ndarray) -> np.ndarray:
    """Angle (rad) between each segment and the direction from its midpoint to the vanishing point."""
    if abs(vp[2]) < 1e-9:
        to = np.broadcast_to(vp[:2], lines.mid.shape)
    else:
        to = vp[:2] / vp[2] - lines.mid
    to = to / (np.linalg.norm(to, axis=1, keepdims=True) + 1e-12)
    c = np.abs(np.sum(to * lines.dir, axis=1))
    return np.arccos(np.clip(c, 0, 1))


def refine(lines: Lines, w: np.ndarray) -> np.ndarray:
    """Least-squares vanishing point: minimises sum w (l . v)^2."""
    A = lines.hom * np.sqrt(w)[:, None]
    _, _, vt = np.linalg.svd(A)
    v = vt[-1]
    return v / (np.linalg.norm(v) + 1e-12)


def ransac_vp(lines: Lines, rng: np.random.Generator, iters: int = 1500, tol: float = np.radians(1.5)):
    n = len(lines.length)
    if n < 4:
        return None, np.zeros(n, bool)
    p = lines.length / lines.length.sum()
    best, best_score = None, 0.0
    for _ in range(iters):
        i, j = rng.choice(n, 2, replace=False, p=p)
        v = np.cross(lines.hom[i], lines.hom[j])
        if np.linalg.norm(v) < 1e-12:
            continue
        v /= np.linalg.norm(v)
        inl = angle_err(lines, v) < tol
        score = lines.length[inl].sum()
        if score > best_score:
            best, best_score = v, score
    if best is None:
        return None, np.zeros(n, bool)
    inl = angle_err(lines, best) < tol
    v = refine(lines.subset(inl), lines.length[inl])
    inl = angle_err(lines, v) < tol
    return v, inl


@dataclass
class Facade:
    image: np.ndarray  # rectified BGR
    facade: np.ndarray  # bool, building pixels
    occluded: np.ndarray  # bool, tree / person / car ... in front
    score: float
    frontal: float  # 1 = seen straight on
    coverage: float  # share of the region that is visible facade
    photo: str = ""
    index: int = 0
    debug: dict = field(default_factory=dict)

    @property
    def aspect(self) -> float:
        return self.image.shape[1] / self.image.shape[0]


def _side_dirs(K, R_cols, ray):
    """Make r1 point right and r2 point down in the image around the ray (image-plane check)."""
    r1, r2 = R_cols

    def proj(p):
        q = K @ p
        return q[:2] / q[2]

    base = proj(ray)
    if proj(ray + 0.01 * r1)[0] < base[0]:
        r1 = -r1
    if proj(ray + 0.01 * r2)[1] < base[1]:
        r2 = -r2
    return r1, r2


def find_facades(img: np.ndarray, masks: dict, seed: int = 0, max_facades: int = 2, out_long: int = 2048, debug_path=None) -> list[Facade]:
    h0, w0 = img.shape[:2]
    s = min(1.0, WORK / max(h0, w0))
    small = cv2.resize(img, (int(w0 * s), int(h0 * s)), interpolation=cv2.INTER_AREA) if s < 1 else img
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    rng = np.random.default_rng(seed)
    lines = detect_lines(gray)
    # Only lines on the building (not tree branches, cables against the sky): at least half of each
    # segment's samples must sit on facade pixels.
    fac_small = cv2.resize(masks["facade"].astype(np.uint8), (w, h), interpolation=cv2.INTER_NEAREST) > 0
    on = np.zeros(len(lines.length))
    for t in np.linspace(0, 1, 7):
        pts = lines.seg[:, :2] * (1 - t) + lines.seg[:, 2:] * t
        xi = np.clip(pts[:, 0].astype(int), 0, w - 1)
        yi = np.clip(pts[:, 1].astype(int), 0, h - 1)
        on += fac_small[yi, xi]
    lines = lines.subset(on / 7 >= 0.5)
    if len(lines.length) < 10:
        return []

    vert_like = np.abs(lines.dir[:, 1]) > np.cos(np.radians(25))
    vv, inl_v = ransac_vp(lines.subset(vert_like), rng)
    if vv is None:
        return []
    inl_vert = np.zeros(len(lines.length), bool)
    inl_vert[np.where(vert_like)[0][inl_v]] = True
    horiz = lines.subset(~inl_vert & (np.abs(lines.dir[:, 1]) < np.cos(np.radians(30))))
    hvps = []
    rest = horiz
    idx = np.arange(len(horiz.length))
    for _ in range(max_facades):
        v, inl = ransac_vp(rest, rng)
        if v is None or rest.length[inl].sum() < 0.08 * horiz.length.sum() or inl.sum() < 8:
            break
        hvps.append((v, idx[inl]))
        rest, idx = rest.subset(~inl), idx[~inl]

    c = np.array([w / 2, h / 2])

    def finite(v):
        return abs(v[2]) > 1e-9

    # Focal length from vertical _|_ horizontal: f^2 = -(v1 - c).(v2 - c) (principal point at centre).
    fs = []
    for v, _ in hvps:
        if finite(v) and finite(vv):
            f2 = -np.dot(v[:2] / v[2] - c, vv[:2] / vv[2] - c)
            if f2 > 0:
                fs.append(np.sqrt(f2))
    f = float(np.median(fs)) if fs else 1.1 * max(w, h)
    f = float(np.clip(f, 0.5 * max(w, h), 4 * max(w, h)))
    K = np.array([[f, 0, c[0]], [0, f, c[1]], [0, 0, 1]])
    Ki = np.linalg.inv(K)

    # Two walls in one photo: split the image at the corner, where one wall's lines take over from the
    # other's (smoothed line-length density along x), and give each wall only its own side.
    sides = [(-np.inf, np.inf)] * len(hvps)
    if len(hvps) == 2:
        bins = np.linspace(0, w, 65)
        dens = []
        for _, members in hvps:
            fl_ = horiz.subset(members)
            hist = np.histogram(fl_.mid[:, 0], bins=bins, weights=fl_.length)[0]
            dens.append(np.convolve(hist, np.ones(5) / 5, "same"))
        m0, m1 = (np.median(horiz.subset(mb).mid[:, 0]) for _, mb in hvps)
        a, b = sorted((m0, m1))
        centres = (bins[:-1] + bins[1:]) / 2
        between = (centres > a) & (centres < b)
        if between.any():
            diff = dens[0] - dens[1] if m0 < m1 else dens[1] - dens[0]  # >0 on the left wall's side
            cand = np.where(between)[0]
            k = cand[np.argmin(np.abs(diff[cand]))]
            xb = centres[k]
            left = 0 if m0 < m1 else 1
            sides[left] = (-np.inf, xb)
            sides[1 - left] = (xb, np.inf)

    out = []
    for fi, (vh, members) in enumerate(hvps):
        fl = horiz.subset(members)
        x_min, x_max = sides[fi]
        fl = fl.subset((fl.mid[:, 0] > x_min) & (fl.mid[:, 0] < x_max))
        if len(fl.length) < 6:
            continue
        # Region of this facade in the image: its horizontal lines, plus vertical lines among them.
        lo = np.percentile(fl.seg.reshape(-1, 2), 2, axis=0)
        hi = np.percentile(fl.seg.reshape(-1, 2), 98, axis=0)
        vl = lines.subset(inl_vert)
        among = (vl.mid[:, 0] > max(lo[0], x_min)) & (vl.mid[:, 0] < min(hi[0], x_max))
        pts = np.r_[fl.seg.reshape(-1, 2), vl.seg[among].reshape(-1, 2)]
        centre = np.median(fl.mid, axis=0)
        ray = Ki @ np.r_[centre, 1]
        ray /= np.linalg.norm(ray)
        d1 = Ki @ vh
        d2 = Ki @ vv
        d1 /= np.linalg.norm(d1)
        d2 = d2 - np.dot(d2, d1) * d1
        d2 /= np.linalg.norm(d2)
        d1, d2 = _side_dirs(K, (d1, d2), ray)
        d3 = np.cross(d1, d2)
        if np.dot(d3, ray) < 0:  # keep the virtual camera looking at the facade
            d3 = -d3
        R = np.c_[d1, d2, d3]
        Hr = K @ R.T @ Ki  # image -> straight-on view (same camera centre)
        frontal = float(abs(np.dot(d3, ray)))
        # Keep the densest run of this facade's lines along it (lines of a neighbouring wall that
        # happen to agree with the vanishing point would stretch the crop round the corner).
        qm = cv2.perspectiveTransform(fl.mid.reshape(-1, 1, 2), Hr).reshape(-1, 2)
        order = np.argsort(qm[:, 0])
        xs = qm[order, 0]
        span = xs[-1] - xs[0] + 1e-9
        cuts = np.where(np.diff(xs) > 0.25 * span)[0]
        groups = np.split(order, cuts + 1)
        keep = max(groups, key=lambda g: fl.length[g].sum())
        x_lo, x_hi = qm[keep, 0].min(), qm[keep, 0].max()
        # Bounding box of the facade in the straightened view (robust).
        q = cv2.perspectiveTransform(pts.reshape(-1, 1, 2), Hr).reshape(-1, 2)
        q = q[(q[:, 0] >= x_lo - 0.02 * span) & (q[:, 0] <= x_hi + 0.02 * span)]
        if len(q) < 4:
            continue
        qlo = np.percentile(q, 1, axis=0)
        qhi = np.percentile(q, 99, axis=0)
        bw, bh = qhi - qlo
        if bw <= 0 or bh <= 0 or bw / bh > 12 or bh / bw > 6:
            continue
        scale = out_long / max(bw, bh) * 1.0
        # Don't upsample more than the photo's own resolution allows (~1 px in = 1 px out at the centre).
        scale = min(scale, 1.0 / s * 1.1)
        T = np.array([[scale, 0, -qlo[0] * scale], [0, scale, -qlo[1] * scale], [0, 0, 1]])
        S = np.diag([s, s, 1.0])  # full-res -> working res
        M = T @ Hr @ S
        ow, oh = int(round(bw * scale)), int(round(bh * scale))
        rect = cv2.warpPerspective(img, M, (ow, oh), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT)
        warpm = lambda m: cv2.warpPerspective(m.astype(np.uint8), M, (ow, oh), flags=cv2.INTER_NEAREST) > 0  # noqa: E731
        inside = warpm(np.ones((h0, w0), bool))
        fac = warpm(masks["facade"]) & inside
        occ = (warpm(masks["occluder"]) | ~inside) & ~fac
        region = fac | occ
        coverage = float(fac.sum() / max(region.sum(), 1))
        src_area = float(cv2.contourArea(cv2.perspectiveTransform(np.array([[[0, 0]], [[ow, 0]], [[ow, oh]], [[0, oh]]], np.float64), np.linalg.inv(M)).astype(np.float32)))
        score = coverage * frontal * np.sqrt(max(src_area, 1))
        out.append(Facade(rect, fac, occ, float(score), frontal, coverage, index=fi, debug={"f": f, "vp_h": vh.tolist(), "vp_v": vv.tolist(), "lines": int(len(fl.length))}))

    if debug_path is not None:
        dbg = small.copy()
        cols = [(0, 0, 255), (0, 200, 0), (255, 128, 0)]
        for (x1, y1, x2, y2) in lines.subset(inl_vert).seg.astype(int):
            cv2.line(dbg, (x1, y1), (x2, y2), (255, 0, 255), 2)
        for k, (_, members) in enumerate(hvps):
            for (x1, y1, x2, y2) in horiz.subset(members).seg.astype(int):
                cv2.line(dbg, (x1, y1), (x2, y2), cols[k % 3], 2)
        cv2.imwrite(str(debug_path), dbg)
    return out
