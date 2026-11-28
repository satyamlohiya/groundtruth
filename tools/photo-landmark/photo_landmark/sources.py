"""Inputs: freely licensed photos from Wikimedia Commons, and the building's outline from OpenStreetMap."""

from __future__ import annotations

import html
import json
import math
import re
import time
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from pathlib import Path

UA = "groundtruth-photo-landmark/0.1 (https://github.com/; landmark builder)"
COMMONS = "https://commons.wikimedia.org/w/api.php"
OSM_API = "https://api.openstreetmap.org/api/0.6"

# Licences a free game may use (attribution kept in the credits). Anything else is skipped.
ALLOWED = re.compile(r"^(cc0|public domain|pd|cc by(-sa)? \d(\.\d)?( \w+)?)$", re.I)


def get_json(url: str, params: dict | None = None) -> dict:
    if params:
        url += "?" + urllib.parse.urlencode(params)
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception:
            if attempt == 3:
                raise
            time.sleep(2 * (attempt + 1))
    raise RuntimeError("unreachable")


def download(url: str, path: Path) -> Path:
    if path.exists() and path.stat().st_size > 0:
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=120) as r:
        path.write_bytes(r.read())
    return path


# ------------------------------------------------------------------ Commons


@dataclass
class Photo:
    title: str
    url: str  # thumbnail we download (long side ~2048 px)
    page: str
    license: str
    author: str
    width: int
    height: int
    file: str = ""

    @property
    def credit(self) -> str:
        return f"{self.title} by {self.author} ({self.license}), {self.page}"


def _plain(s: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", s or "")).strip()


def commons_photos(categories: list[str], include: str | None = None, exclude: str | None = None, width: int = 2048) -> list[Photo]:
    """Freely licensed photos in the categories (not recursive), filtered by title regexes."""
    out: dict[str, Photo] = {}
    for cat in categories:
        cat = cat if cat.startswith("Category:") else "Category:" + cat
        params = {
            "action": "query",
            "format": "json",
            "generator": "categorymembers",
            "gcmtitle": cat,
            "gcmtype": "file",
            "gcmlimit": "100",
            "prop": "imageinfo",
            "iiprop": "url|size|extmetadata|mime",
            "iiurlwidth": str(width),
        }
        data = get_json(COMMONS, params)
        for p in data.get("query", {}).get("pages", {}).values():
            ii = p["imageinfo"][0]
            if ii.get("mime") not in ("image/jpeg", "image/png"):
                continue
            meta = ii.get("extmetadata", {})
            lic = _plain(meta.get("LicenseShortName", {}).get("value", ""))
            if not ALLOWED.match(lic):
                continue
            title = p["title"].removeprefix("File:")
            if include and not re.search(include, title, re.I):
                continue
            if exclude and re.search(exclude, title, re.I):
                continue
            out[title] = Photo(
                title=title,
                url=ii.get("thumburl") or ii["url"],
                page=ii.get("descriptionurl", ""),
                license=lic,
                author=_plain(meta.get("Artist", {}).get("value", "")) or "unknown",
                width=ii.get("thumbwidth") or ii["width"],
                height=ii.get("thumbheight") or ii["height"],
            )
    return sorted(out.values(), key=lambda ph: ph.title)


def fetch_photos(photos: list[Photo], folder: Path) -> list[Photo]:
    for i, ph in enumerate(photos):
        ext = ".png" if ph.url.lower().endswith(".png") else ".jpg"
        path = download(ph.url, folder / f"{i:02d}{ext}")
        ph.file = str(path)
    (folder / "photos.json").write_text(json.dumps([asdict(p) for p in photos], indent=2))
    return photos


# ------------------------------------------------------------------ OSM


@dataclass
class Footprint:
    osm: str
    tags: dict
    lat: float  # centroid
    lon: float
    ring: list[tuple[float, float]]  # local metres, x east, y north, counter-clockwise, not closed
    holes: list[list[tuple[float, float]]]


def _project(lat0: float, lon0: float):
    kx = 111_320 * math.cos(math.radians(lat0))
    ky = 110_540
    return lambda lat, lon: ((lon - lon0) * kx, (lat - lat0) * ky)


def signed_area(r):
    return 0.5 * sum(r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1] for i in range(len(r)))


def osm_footprint(ref: str) -> Footprint:
    """'way/123' or 'relation/456' (multipolygon: largest outer + its inners)."""
    kind, oid = ref.split("/")
    data = get_json(f"{OSM_API}/{kind}/{oid}/full.json")
    nodes = {e["id"]: (e["lat"], e["lon"]) for e in data["elements"] if e["type"] == "node"}
    ways = {e["id"]: e for e in data["elements"] if e["type"] == "way"}
    if kind == "way":
        w = ways[int(oid)]
        outers, inners, tags = [[nodes[n] for n in w["nodes"]]], [], w.get("tags", {})
    else:
        rel = next(e for e in data["elements"] if e["type"] == "relation")
        tags = rel.get("tags", {})
        outers = [[nodes[n] for n in ways[m["ref"]]["nodes"]] for m in rel["members"] if m["type"] == "way" and m.get("role") == "outer"]
        inners = [[nodes[n] for n in ways[m["ref"]]["nodes"]] for m in rel["members"] if m["type"] == "way" and m.get("role") == "inner"]
    outer = max(outers, key=lambda r: abs(signed_area(r)))
    lat0 = sum(p[0] for p in outer) / len(outer)
    lon0 = sum(p[1] for p in outer) / len(outer)
    proj = _project(lat0, lon0)

    def ring(r, ccw):
        pts = [proj(*p) for p in r]
        if pts[0] == pts[-1] or math.dist(pts[0], pts[-1]) < 1e-6:
            pts = pts[:-1]
        if (signed_area(pts) > 0) != ccw:
            pts.reverse()
        return pts

    ro = ring(outer, True)
    # Centre on the outline's area centroid so the model's origin is the building's middle.
    a = signed_area(ro)
    cx = sum((ro[i - 1][0] + ro[i][0]) * (ro[i - 1][0] * ro[i][1] - ro[i][0] * ro[i - 1][1]) for i in range(len(ro))) / (6 * a)
    cy = sum((ro[i - 1][1] + ro[i][1]) * (ro[i - 1][0] * ro[i][1] - ro[i][0] * ro[i - 1][1]) for i in range(len(ro))) / (6 * a)
    shift = lambda r: [(x - cx, y - cy) for x, y in r]  # noqa: E731
    clat = lat0 + cy / 110_540
    clon = lon0 + cx / (111_320 * math.cos(math.radians(lat0)))
    return Footprint(ref, tags, clat, clon, shift(ro), [shift(ring(h, False)) for h in inners])
