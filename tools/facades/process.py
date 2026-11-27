# /// script
# dependencies = ["numpy", "pillow", "scipy"]
# ///
"""Cut facade renders into tileable bands for the game.

usage: uv run process.py <catalog.json> <renders_dir> <out_dir>

For each band in catalog["bands"]: crop `rect` (fractions x0 y0 x1 y1 of the render), make it
wrap seamlessly sideways (and up/down for "tile": "xy"), resize to `size`, and derive a glass mask
(dark, low-texture areas: window panes) for lit windows at night. Sizes in metres come from the
middle band's `floor_m` (a kit's bands share its scale) or a shopfront's `height_m`.
Writes <key>.jpg, <key>_m.jpg and facades.json.
"""
import json
import os
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, grey_closing, grey_opening

cat = json.load(open(sys.argv[1]))
src, dst = sys.argv[2], sys.argv[3]
os.makedirs(dst, exist_ok=True)
N = cat["out"]

renders = {}


def render(key):
    if key not in renders:
        renders[key] = np.asarray(Image.open(os.path.join(src, f"{key}.png")).convert("RGB")).astype(np.float32) / 255.0
    return renders[key]


def crop(img, rect):
    h, w, _ = img.shape
    x0, y0, x1, y1 = rect
    return img[round(y0 * h) : round(y1 * h), round(x0 * w) : round(x1 * w)]


def wrap(img, axis, frac=0.08):
    """Seamless along an axis: cross-fade the last `frac` into the start, then drop it."""
    n = img.shape[axis]
    b = max(2, int(n * frac))
    a = np.take(img, range(n - b, n), axis=axis)
    s = np.take(img, range(0, b), axis=axis)
    t = np.linspace(0, 1, b)
    t = t[:, None, None] if axis == 0 else t[None, :, None]
    head = a * (1 - t) + s * t
    rest = np.take(img, range(b, n - b), axis=axis)
    return np.concatenate([head, rest], axis=axis)


def glass_mask(img):
    """Window panes: stone and plaster are warm (red > blue); glass, curtains and the dark
    interior behind them are neutral or cool. Filled into solid shapes, thin lines removed."""
    lum = img @ np.array([0.299, 0.587, 0.114])
    warm = img[..., 0] - img[..., 2]
    wall_warm = np.percentile(warm, 70)
    wall_lum = np.percentile(lum, 65)
    if wall_warm > 0.07:
        cool = np.clip((wall_warm * 0.55 - warm) / (wall_warm * 0.45), 0, 1)
        dark = np.clip((wall_lum * 0.6 - lum) / (wall_lum * 0.25), 0, 1)
        m = np.maximum(cool * (lum < wall_lum * 1.08), dark)
    else:
        # Neutral (white / grey) walls: colour says nothing, glass is just darker.
        m = np.clip((wall_lum * 0.8 - lum) / (wall_lum * 0.2), 0, 1)
    m = grey_closing(m, size=(9, 9))  # fill glazing bars / curtain folds
    m = grey_opening(m, size=(11, 11))  # drop thin frames, joints, railings on their own
    return gaussian_filter(m, 1.2)


# Metres per pixel per render, from the kit's middle band.
scale = {}
for b in cat["bands"]:
    if "floor_m" in b:
        img = render(b["from"])
        h = img.shape[0]
        scale[b["from"]] = b["floor_m"] / ((b["rect"][3] - b["rect"][1]) * h)

layers = []
for b in cat["bands"]:
    img = render(b["from"])
    c = crop(img, b["rect"])
    ph, pw = c.shape[0], c.shape[1]
    if "height_m" in b:
        mpp = b["height_m"] / ph
    else:
        mpp = scale[b["from"]]
    tile = b.get("tile", "x")
    c = wrap(c, 1)
    if "y" in tile:
        c = wrap(c, 0)
    w_m = c.shape[1] * mpp
    h_m = c.shape[0] * mpp if "y" in tile else ph * mpp
    out = Image.fromarray((np.clip(c, 0, 1) * 255).astype(np.uint8)).resize((N, N), Image.LANCZOS)
    out.save(os.path.join(dst, f"{b['key']}.jpg"), quality=88)
    m = glass_mask(np.asarray(out).astype(np.float32) / 255.0)
    Image.fromarray((m * 255).astype(np.uint8)).save(os.path.join(dst, f"{b['key']}_m.jpg"), quality=90)
    layers.append({"key": b["key"], "w": round(float(w_m), 3), "h": round(float(h_m), 3)})
    print(f"ok {b['key']}: {w_m:.2f} x {h_m:.2f} m, glass {m.mean():.2f}")

json.dump(
    {"size": N, "layers": layers, "kits": cat["kits"], "shops": cat["shops"]},
    open(os.path.join(dst, "facades.json"), "w"),
    indent=1,
)
