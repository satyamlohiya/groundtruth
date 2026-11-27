# /// script
# dependencies = ["numpy", "pillow", "scipy"]
# ///
"""Make renders usable as game textures.

usage: uv run process.py <catalog.json> <renders_dir> <out_dir>
For each texture: remove large lighting gradients, make it tile seamlessly (blend with a
half-offset copy), resize, and derive a tangent-space normal map from its luminance.
Writes <key>.jpg (albedo) and <key>_n.jpg (normal) and textures.json (list + average colours).
"""
import json
import os
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

cat = json.load(open(sys.argv[1]))
src, dst = sys.argv[2], sys.argv[3]
os.makedirs(dst, exist_ok=True)
N = cat["out"]
meta = []

def seamless(img: np.ndarray) -> np.ndarray:
    h, w, _ = img.shape
    rolled = np.roll(np.roll(img, h // 2, axis=0), w // 2, axis=1)
    y = np.linspace(0, 1, h)[:, None]
    x = np.linspace(0, 1, w)[None, :]
    # Weight of the original: 1 in the middle, 0 at the borders (where its seam would be).
    wy = np.clip(np.sin(np.pi * y) * 1.6, 0, 1)
    wx = np.clip(np.sin(np.pi * x) * 1.6, 0, 1)
    wgt = (wx * wy)[..., None]
    return img * wgt + rolled * (1 - wgt)

for t in cat["textures"]:
    path = os.path.join(src, f"{t['key']}.png")
    if not os.path.exists(path):
        print("missing", path)
        continue
    img = np.asarray(Image.open(path).convert("RGB")).astype(np.float32) / 255.0
    # Even out lighting: divide by a heavy blur (low frequencies), keep the overall mean.
    low = np.stack([gaussian_filter(img[..., c], img.shape[0] / 6, mode="wrap") for c in range(3)], -1)
    mean = img.reshape(-1, 3).mean(0)
    img = np.clip(img / np.maximum(low, 1e-3) * mean, 0, 1)
    img = seamless(img)
    alb = Image.fromarray((img * 255).astype(np.uint8)).resize((N, N), Image.LANCZOS)
    alb.save(os.path.join(dst, f"{t['key']}.jpg"), quality=88)
    a = np.asarray(alb).astype(np.float32) / 255.0
    # Height from luminance (dark joints/cracks are low), slightly smoothed; tiled gradients.
    hgt = gaussian_filter(a @ np.array([0.299, 0.587, 0.114]), 0.8, mode="wrap")
    dx = (np.roll(hgt, -1, 1) - np.roll(hgt, 1, 1)) * t.get("bump", 1.5) * N / 64
    dy = (np.roll(hgt, -1, 0) - np.roll(hgt, 1, 0)) * t.get("bump", 1.5) * N / 64
    n = np.stack([-dx, dy, np.ones_like(hgt)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    Image.fromarray(((n * 0.5 + 0.5) * 255).astype(np.uint8)).save(os.path.join(dst, f"{t['key']}_n.jpg"), quality=90)
    avg = a.reshape(-1, 3).mean(0)
    meta.append({"key": t["key"], "metres": t["metres"], "avg": [round(float(v), 4) for v in avg]})
    print("ok", t["key"], [round(float(v), 3) for v in avg])

# Sprites: cut out of the white background, colour bled into the transparent area (no halos).
for t in cat.get("sprites", {}).get("items", []):
    path = os.path.join(src, f"{t['key']}.png")
    if not os.path.exists(path):
        print("missing", path)
        continue
    img = np.asarray(Image.open(path).convert("RGB")).astype(np.float32) / 255.0
    whiteness = img.min(-1)
    sat = img.max(-1) - img.min(-1)
    alpha = np.clip((0.9 - whiteness) / 0.25 + sat * 2.0, 0, 1)
    alpha = gaussian_filter(alpha, 0.6)
    alpha = np.where(alpha > 0.5, 1.0, alpha * 0.0)
    solid = alpha > 0.5
    mean = img[solid].mean(0) if solid.any() else np.array([0.2, 0.4, 0.15])
    rgb = np.where(solid[..., None], img, mean)
    out = np.dstack([rgb, alpha])
    Image.fromarray((out * 255).astype(np.uint8), "RGBA").resize((N, N), Image.LANCZOS).save(os.path.join(dst, f"{t['key']}.png"))
    print("ok sprite", t["key"], round(float(solid.mean()), 3))

json.dump({"size": N, "textures": meta}, open(os.path.join(dst, "textures.json"), "w"), indent=1)
