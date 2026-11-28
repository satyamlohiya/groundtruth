"""Plan the model: wall heights, which facade goes on which wall, the texture atlas. Blender does the mesh."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from .parse import parse_wall, protrusion_guard
from .texture import _resize, fit_height, fit_length

ATLAS = 2048
FLOOR = 3.4  # m per storey when only the number of floors is known


@dataclass
class CleanFacade:
    image: np.ndarray
    bay: int | None
    score: float
    photo: int
    name: str
    floor: int | None = None  # px per storey in the photo (vertical period), gives the true scale
    rel: np.ndarray | None = None  # relief 0..1 (0.5 = wall plane), same size as image
    win: np.ndarray | None = None  # window mask

    @property
    def aspect(self):
        return self.image.shape[1] / self.image.shape[0]


def wall_height(cfg: dict, tags: dict, facades: list[CleanFacade], walls: list[float]) -> tuple[float, str]:
    num = lambda v: float(str(v).split()[0].replace("m", "")) if v not in (None, "") else None  # noqa: E731
    if cfg.get("height"):
        return float(cfg["height"]), "config"
    if num(tags.get("height")):
        return num(tags.get("height")), "OSM height"
    levels = cfg.get("levels") or num(tags.get("building:levels"))
    if levels:
        return float(levels) * float(cfg.get("floor_height", FLOOR)), f"{levels:g} floors"
    if facades:
        # The best photo usually shows the main (longest) side: its proportions give the height.
        best = max(facades, key=lambda f: f.score)
        return float(np.clip(max(walls) / best.aspect, 3, 60)), "estimated from photos"
    return 10.0, "default"


def choose(facades: list[CleanFacade], length: float, H: float, floor_h: float = FLOOR) -> CleanFacade:
    """Facade whose real width is closest to the wall, favouring good photos. Real width from the floor
    rhythm when known (floor px = floor_h m), else as if the photo spanned the wall's height."""
    top = max(f.score for f in facades)

    def width_m(f):
        return f.image.shape[1] * floor_h / f.floor if f.floor else f.aspect * H

    def cost(f):
        return abs(math.log(max(width_m(f), 0.5) / max(length, 0.5))) - 0.5 * math.log(f.score / top)

    return min(facades, key=cost)


def _pack(edges, facades, overrides, H, pxm, floor_h, cfg, raw=False):
    """Wall textures at pxm px/m, cut into pieces that fit an atlas row, packed longest-first into
    shelves. Returns (atlas, pieces with UVs) or None if it doesn't fit."""
    hpx = int(round(H * pxm))
    max_piece = ATLAS / pxm
    pieces, strips = [], []
    edge_feats: dict[int, dict] = {}
    for ei, e in enumerate(edges):
        if e["len"] < 0.05:
            continue
        f = next((x for x in facades if x.name == overrides.get(ei)), None) or choose(facades, e["len"], H, floor_h)
        if raw:
            # Raw: the straightened photo exactly as it is, stretched onto the wall (nothing removed or repeated).
            tex = cv2.resize(f.image, (max(2, int(round(e["len"] * pxm))), hpx), interpolation=cv2.INTER_AREA)
            n = max(1, math.ceil(e["len"] / max_piece))
            for k in range(n):
                t0, t1 = k / n, (k + 1) / n
                a = (e["a"][0] + (e["b"][0] - e["a"][0]) * t0, e["a"][1] + (e["b"][1] - e["a"][1]) * t0)
                b = (e["a"][0] + (e["b"][0] - e["a"][0]) * t1, e["a"][1] + (e["b"][1] - e["a"][1]) * t1)
                x0 = int(t0 * tex.shape[1])
                strips.append(tex[:, x0 : max(x0 + 1, int(t1 * tex.shape[1]))])
                pieces.append({"edge": ei, "a": a, "b": b, "facade": f.name, "x0": t0 * e["len"], "x1": t1 * e["len"]})
            continue
        # True scale: one detected floor = floor_h metres (else the photo spans the full wall height).
        # Relief and window mask ride along as extra channels through every resize/insert/remove.
        scale = (pxm * floor_h / f.floor) if f.floor else hpx / f.image.shape[0]
        chans = [f.image.astype(np.float32)]
        if f.rel is not None:
            chans += [f.rel[..., None] * 255, f.win.astype(np.float32)[..., None] * 255]
        st = np.concatenate(chans, axis=2)
        st = _resize(st, max(1, int(st.shape[1] * scale)), max(1, int(st.shape[0] * scale)), cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)
        guard = protrusion_guard(f.rel) if f.rel is not None else None
        st = fit_height(st, hpx, int(f.floor * scale) if f.floor else None, int(guard * scale) if guard is not None else None)
        bay = int(f.bay * scale) if f.bay else None
        st = fit_length(st, max(2, int(round(e["len"] * pxm))), bay)
        tex = np.clip(st[..., :3], 0, 255).astype(np.uint8)
        feats = parse_wall(tex, st[..., 3] / 255, st[..., 4] > 127, pxm, cfg) if (f.rel is not None and cfg.get("details", True)) else None
        n = max(1, math.ceil(e["len"] / max_piece))
        for k in range(n):
            t0, t1 = k / n, (k + 1) / n
            a = (e["a"][0] + (e["b"][0] - e["a"][0]) * t0, e["a"][1] + (e["b"][1] - e["a"][1]) * t0)
            b = (e["a"][0] + (e["b"][0] - e["a"][0]) * t1, e["a"][1] + (e["b"][1] - e["a"][1]) * t1)
            x0 = int(t0 * tex.shape[1])
            strips.append(tex[:, x0 : max(x0 + 1, int(t1 * tex.shape[1]))])
            pieces.append({"edge": ei, "a": a, "b": b, "facade": f.name, "x0": t0 * e["len"], "x1": t1 * e["len"]})
        if feats is not None:
            edge_feats[ei] = feats
    rows: list[list[int]] = []  # [y, used width]
    place = [None] * len(strips)
    for i in sorted(range(len(strips)), key=lambda i: -strips[i].shape[1]):
        sw = strips[i].shape[1]
        row = next((r for r in rows if r[1] + sw <= ATLAS), None)
        if row is None:
            y = len(rows) * (hpx + 2)
            if y + hpx > ATLAS:
                return None
            row = [y, 0]
            rows.append(row)
        place[i] = (row[1], row[0])
        row[1] += sw + 2
    used = len(rows) * (hpx + 2)
    ah = int(2 ** math.ceil(math.log2(max(used, 64))))
    atlas = np.full((ah, ATLAS, 3), 127, np.uint8)
    for p, s, (x, y) in zip(pieces, strips, place):
        sh, sw = s.shape[:2]
        atlas[y : y + sh, x : x + sw] = s
        # UVs: Blender's origin is bottom-left; half-pixel insets avoid bleeding from neighbours.
        p["uv"] = [(x + 0.5) / ATLAS, 1 - (y + sh - 0.5) / ah, (x + sw - 0.5) / ATLAS, 1 - (y + 0.5) / ah]
    for p in pieces:
        p["features"] = edge_feats.get(p["edge"])
    return atlas, pieces


def plan(cfg: dict, footprint, facades: list[CleanFacade], out_dir: Path) -> dict:
    rings = [footprint.ring, *footprint.holes]
    edges = []
    for ri, ring in enumerate(rings):
        for i in range(len(ring)):
            a, b = ring[i], ring[(i + 1) % len(ring)]
            edges.append({"ring": ri, "a": a, "b": b, "len": math.dist(a, b)})
    H, how = wall_height(cfg, footprint.tags, facades, [e["len"] for e in edges])
    parapet = float(cfg.get("roof", {}).get("parapet", 0.9))
    if not facades:
        raise SystemExit("No usable facade in any photo (see the analysis folder for what was found).")

    # Texture density: as sharp as the photos allow, within one 2048 px atlas (retry lower if it overflows).
    floor_h = float(cfg.get("floor_height", FLOOR))
    area = sum(e["len"] for e in edges) * H
    native = max(f.image.shape[0] for f in facades) / H
    pxm = int(max(8, min(native, 64, math.sqrt(0.8 * ATLAS * ATLAS / area))))
    overrides = {int(k): v for k, v in cfg.get("faces", {}).items()}
    while True:
        packed = _pack(edges, facades, overrides, H, pxm, floor_h, cfg, raw=bool(cfg.get("raw")))
        if packed or pxm <= 8:
            break
        pxm = int(pxm * 0.9)
    if not packed:
        raise SystemExit("Building too large for one 2048 px atlas.")
    atlas, pieces = packed
    hpx = int(round(H * pxm))
    atlas_path = out_dir / "atlas.jpg"
    cv2.imwrite(str(atlas_path), atlas, [cv2.IMWRITE_JPEG_QUALITY, 90])

    # Roof colour: configured, or a weathered concrete grey; parapet cap from the facades' top edge.
    top = np.concatenate([f.image[: max(2, f.image.shape[0] // 40)].reshape(-1, 3) for f in facades])
    cap = np.median(top, axis=0)[::-1] / 255
    roof = dict(cfg.get("roof", {}))
    roof.setdefault("kind", "flat")
    roof.setdefault("colour", "#8f8d88")
    result = {
        "id": cfg["id"],
        "height": H,
        "height_source": how,
        "parapet": parapet if roof["kind"] == "flat" else 0.0,
        "roof": roof,
        "cap_colour": [float(c) for c in cap],
        "rings": rings,
        "pieces": pieces,
        "atlas": str(atlas_path),
        "px_per_m": pxm,
    }
    (out_dir / "plan.json").write_text(json.dumps(result, indent=1))
    return result
