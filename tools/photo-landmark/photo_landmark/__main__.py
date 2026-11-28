"""photo-landmark: freely licensed photos + an OSM outline -> a textured landmark GLB in the game.

  pnpm landmark-from-photos <id>                 # all stages
  pnpm landmark-from-photos <id> --from build    # reuse fetched photos and analysis
  pnpm landmark-from-photos --list

Config: tools/photo-landmark/buildings/<id>.json. Work files (photos, debug images, plan, atlas):
assets/incoming/photo-landmarks/<id>/ (gitignored). Output: apps/web/public/landmarks/<id>.glb and an
entry in landmarks.json, placed on the OSM outline by `pnpm landmarks <id>`.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from dataclasses import asdict
from pathlib import Path

import cv2
import numpy as np

from .build import CleanFacade, plan
from .sources import Photo, commons_photos, fetch_photos, osm_footprint

ROOT = Path(__file__).resolve().parents[3]
TOOL = ROOT / "tools" / "photo-landmark"
CONFIGS = TOOL / "buildings"
WORK = ROOT / "assets" / "incoming" / "photo-landmarks"
PUBLIC = ROOT / "apps" / "web" / "public" / "landmarks"
MANIFEST = PUBLIC / "landmarks.json"
BLENDER = shutil.which("blender") or "/Applications/Blender.app/Contents/MacOS/Blender"
STAGES = ["fetch", "analyze", "build", "place"]


def log(*a):
    print("[photo-landmark]", *a, flush=True)


def stage_fetch(cfg, work):
    photos = commons_photos(cfg.get("commons", []), cfg.get("include"), cfg.get("exclude"))
    if not photos:
        raise SystemExit("No freely licensed photos found in " + ", ".join(cfg.get("commons", [])))
    fetch_photos(photos, work / "photos")
    log(f"{len(photos)} photos:", *(f"\n  {p.license:11} {p.title[:90]}" for p in photos))


def load_photos(work) -> list[Photo]:
    return [Photo(**p) for p in json.loads((work / "photos" / "photos.json").read_text())]


def stage_analyze(cfg, work):
    from .parse import Depth, facade_maps
    from .rectify import find_facades
    from .segment import Segmenter, colorize
    from .texture import clean_facade

    seg = Segmenter()
    depth = Depth()
    ana = work / "analysis"
    if ana.exists():
        shutil.rmtree(ana)
    ana.mkdir(parents=True)
    found = []
    skip = set(cfg.get("skip_photos", []))
    for i, ph in enumerate(load_photos(work)):
        if i in skip:
            continue
        img = cv2.imread(ph.file)
        if img is None:
            continue
        labels, p_occ = seg.analyze(img)
        masks = seg.masks(labels, p_occ)
        cv2.imwrite(str(ana / f"{i:02d}_seg.jpg"), (0.5 * img + 0.5 * colorize(labels)[..., ::-1]).astype(np.uint8))
        facades = find_facades(img, masks, seed=i, debug_path=ana / f"{i:02d}_lines.jpg")
        for f in facades:
            clean, bay, floor = clean_facade(f.image, f.facade, f.occluded)
            name = f"{i:02d}_{f.index}"
            cv2.imwrite(str(ana / f"{name}_rect.jpg"), f.image)
            cv2.imwrite(str(ana / f"{name}_clean.jpg"), clean)
            rel, win = facade_maps(clean, seg, depth)
            cv2.imwrite(str(ana / f"{name}_relief.png"), (rel * 65535).astype(np.uint16))
            cv2.imwrite(str(ana / f"{name}_windows.png"), win.astype(np.uint8) * 255)
            found.append({"name": name, "photo": i, "score": f.score, "frontal": f.frontal, "coverage": f.coverage, "bay": bay, "floor": floor, "size": list(clean.shape[:2])})
            log(f"photo {i:02d} facade {f.index}: {clean.shape[1]}x{clean.shape[0]}  seen {f.frontal:.0%} frontal, {f.coverage:.0%} visible, bay {bay}px, score {f.score:.0f}")
        if not facades:
            log(f"photo {i:02d}: no facade found")
    (ana / "facades.json").write_text(json.dumps(found, indent=1))


def stage_build(cfg, work):
    ana = work / "analysis"
    info = json.loads((ana / "facades.json").read_text())
    min_score = cfg.get("min_score", 0.25)
    best = max((f["score"] for f in info), default=0)
    use = [f for f in info if f["score"] >= min_score * best and f["name"] not in cfg.get("skip_facades", [])]
    kind = "rect" if cfg.get("raw") else "clean"  # raw: the straightened photo, untouched
    def maps(name):
        r = cv2.imread(str(ana / f"{name}_relief.png"), cv2.IMREAD_UNCHANGED)
        w = cv2.imread(str(ana / f"{name}_windows.png"), cv2.IMREAD_GRAYSCALE)
        if r is None or w is None or cfg.get("raw"):
            return None, None
        return r.astype(np.float32) / 65535, w > 127

    facades = [CleanFacade(cv2.imread(str(ana / f"{f['name']}_{kind}.jpg")), f["bay"], f["score"], f["photo"], f["name"], f.get("floor"), *maps(f["name"])) for f in use]
    fp = osm_footprint(cfg["osm"])
    (work / "footprint.json").write_text(json.dumps(asdict(fp), indent=1))
    p = plan(cfg, fp, facades, work)
    used = sorted({pc["facade"] for pc in p["pieces"]})
    log(f"walls {p['height']:.1f} m high ({p['height_source']}), {len(p['pieces'])} wall pieces, {p['px_per_m']} px/m, facades used: {', '.join(used)}")
    out = PUBLIC / f"{cfg['id']}.glb"
    r = subprocess.run([BLENDER, "--background", "--factory-startup", "--python", str(TOOL / "blender" / "build_mesh.py"), "--", str(work / "plan.json"), str(out)], capture_output=True, text=True)
    if r.returncode != 0 or not out.exists():
        print(r.stdout[-3000:], r.stderr[-3000:])
        raise SystemExit("Blender failed")
    log([ln for ln in r.stdout.splitlines() if ln.startswith("wrote")][-1], f"({out.stat().st_size // 1024} KB)")
    # Which photos ended up on the model (for the credits).
    photos = load_photos(work)
    credit_photos = sorted({int(n.split("_")[0]) for n in used})
    (work / "credits.json").write_text(json.dumps([asdict(photos[i]) for i in credit_photos], indent=1))


def stage_place(cfg, work):
    p = json.loads((work / "plan.json").read_text())
    fp = json.loads((work / "footprint.json").read_text())
    credits = [Photo(**c) for c in json.loads((work / "credits.json").read_text())]
    authors = sorted({c.author for c in credits})
    licences = sorted({c.license for c in credits})
    # The game centres a model on its bounding box: anchor the entry at the box's centre (canopies
    # and columns make it asymmetric), with the box's real height.
    lo, hi = glb_bounds(PUBLIC / f"{cfg['id']}.glb")
    cx, cz = (lo[0] + hi[0]) / 2, (lo[2] + hi[2]) / 2  # glTF: x east, z south
    import math

    lat = fp["lat"] - cz / 110_540
    lon = fp["lon"] + cx / (111_320 * math.cos(math.radians(fp["lat"])))
    top = hi[1] - lo[1]
    entry = {
        "id": cfg["id"],
        "name": cfg.get("name", cfg["id"]),
        "$comment": f"Built by tools/photo-landmark from {len(credits)} Wikimedia Commons photo(s); config tools/photo-landmark/buildings/{cfg['id']}.json.",
        "lat": round(lat, 7),
        "lon": round(lon, 7),
        "height": round(top, 2),
        "rotation": 0,
        "model": f"{cfg['id']}.glb",
        # Built from the OSM outline in world orientation, centred on it: no fitting needed. Generated
        # buildings and trees are removed inside the outline grown by 2.5 m (canopies, steps).
        "hide": {"footprint": grown_outline(fp, 2.5)},
        "collider": "mesh",
        "credit": {
            "title": f"{cfg.get('name', cfg['id'])} (textured from photos by {', '.join(authors)}, Wikimedia Commons)",
            "author": "Groundtruth photo-landmark",
            "url": credits[0].page if len(credits) == 1 else "https://commons.wikimedia.org/wiki/" + cfg["commons"][0].replace(" ", "_") if cfg.get("commons") else "",
            "license": " / ".join(licences),
        },
    }
    data = json.loads(MANIFEST.read_text())
    marks = data["landmarks"]
    entry["$comment"] += " Position: OSM " + cfg["osm"] + " (built in place, not fitted)."
    for i, m in enumerate(marks):
        if m["id"] == entry["id"]:
            marks[i] = entry
            break
    else:
        marks.append(entry)
    MANIFEST.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    log(f"landmarks.json updated: {entry['id']} at {entry['lat']}, {entry['lon']}, {entry['height']} m")


def glb_bounds(path: Path) -> tuple[list[float], list[float]]:
    """Min / max of all vertex positions in a GLB (from the accessors' min/max, with node translations)."""
    import struct

    b = path.read_bytes()
    n = struct.unpack_from("<I", b, 12)[0]
    j = json.loads(b[20 : 20 + n])
    lo, hi = [1e18] * 3, [-1e18] * 3
    for node in j.get("nodes", []):
        if "mesh" not in node:
            continue
        t = node.get("translation", [0, 0, 0])
        for prim in j["meshes"][node["mesh"]]["primitives"]:
            acc = j["accessors"][prim["attributes"]["POSITION"]]
            lo = [min(lo[i], acc["min"][i] + t[i]) for i in range(3)]
            hi = [max(hi[i], acc["max"][i] + t[i]) for i in range(3)]
    return lo, hi


def grown_outline(fp: dict, d: float) -> list[list[float]]:
    """The OSM outline (local metres, counter-clockwise) pushed out by d metres, as [lat, lon]."""
    import math

    ring = fp["ring"]
    n = len(ring)
    out = []
    for i in range(n):
        (px, py), (cx, cy), (qx, qy) = ring[i - 1], ring[i], ring[(i + 1) % n]
        e1 = (cx - px, cy - py)
        e2 = (qx - cx, qy - cy)
        l1, l2 = math.hypot(*e1) or 1, math.hypot(*e2) or 1
        n1 = (e1[1] / l1, -e1[0] / l1)  # right of travel = outside for a counter-clockwise ring
        n2 = (e2[1] / l2, -e2[0] / l2)
        mx, my = n1[0] + n2[0], n1[1] + n2[1]
        ml = math.hypot(mx, my) or 1
        mx, my = mx / ml, my / ml
        k = d / max(0.4, mx * n2[0] + my * n2[1])
        x, y = cx + mx * k, cy + my * k
        lat = fp["lat"] + y / 110_540
        lon = fp["lon"] + x / (111_320 * math.cos(math.radians(fp["lat"])))
        out.append([round(lat, 7), round(lon, 7)])
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(prog="landmark-from-photos")
    ap.add_argument("id", nargs="?")
    ap.add_argument("--from", dest="start", choices=STAGES, default="fetch")
    ap.add_argument("--only", choices=STAGES)
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--raw", action="store_true", help="put the straightened photos on the walls as they are (no tree removal, no repeated bays/floors)")
    a = ap.parse_args(argv)
    if a.list or not a.id:
        for c in sorted(CONFIGS.glob("*.json")):
            print(c.stem)
        return
    cfg = json.loads((CONFIGS / f"{a.id}.json").read_text())
    cfg.setdefault("id", a.id)
    if a.raw:
        cfg["raw"] = True
    work = WORK / a.id
    work.mkdir(parents=True, exist_ok=True)
    run = [a.only] if a.only else STAGES[STAGES.index(a.start) :]
    for st in run:
        log(f"--- {st}")
        globals()[f"stage_{st}"](cfg, work)
    log("done:", PUBLIC / f"{a.id}.glb", "| debug images:", work / "analysis")


if __name__ == "__main__":
    sys.exit(main())
