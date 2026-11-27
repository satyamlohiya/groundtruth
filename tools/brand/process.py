# /// script
# dependencies = ["pillow", "numpy"]
# ///
"""Icon post-processing for tools/brand/make.ts.

uv run process.py sheet <renders_dir>          contact sheet of icon-*.png -> sheet.png
uv run process.py icons <render.png> <web_dir>  write the site's icon files from one render
uv run process.py recolor <render.png> <out.png>  black + amber version (loading-screen colours)
"""
import glob
import os
import sys

from PIL import Image, ImageDraw, ImageFont


def rounded(img: Image.Image, radius: float) -> Image.Image:
    """Square with transparent rounded corners (radius as a fraction of the size)."""
    size = img.width
    mask = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), radius=int(size * 4 * radius), fill=255)
    out = img.convert("RGBA")
    out.putalpha(mask.resize((size, size), Image.LANCZOS))
    return out


def sheet(src: str) -> None:
    files = sorted(glob.glob(os.path.join(src, "icon-*.png")), key=lambda p: int(p.rsplit("-", 1)[1].split(".")[0]))
    cell, pad = 300, 16
    cols = 3
    rows = (len(files) + cols - 1) // cols
    out = Image.new("RGB", (cols * (cell + pad) + pad, rows * (cell + pad + 28) + pad), "#18181b")
    draw = ImageDraw.Draw(out)
    font = ImageFont.load_default(size=22)
    for i, f in enumerate(files):
        x = pad + (i % cols) * (cell + pad)
        y = pad + (i // cols) * (cell + pad + 28)
        img = rounded(Image.open(f).convert("RGB").resize((cell, cell), Image.LANCZOS), 0.22)
        out.paste(img, (x, y), img)
        # How it reads as a tiny favicon, next to the label.
        tiny = Image.open(f).convert("RGB").resize((32, 32), Image.LANCZOS)
        out.paste(tiny, (x + cell - 32, y + cell + 2))
        draw.text((x, y + cell + 4), f"#{os.path.basename(f)[5:-4]}", fill="#e4e4e7", font=font)
    path = os.path.join(src, "sheet.png")
    out.save(path)
    print("contact sheet:", path)


def icons(src: str, web: str) -> None:
    base = Image.open(src).convert("RGB")
    s = min(base.size)
    base = base.crop(((base.width - s) // 2, (base.height - s) // 2, (base.width + s) // 2, (base.height + s) // 2))
    big = base.resize((1024, 1024), Image.LANCZOS)
    app = os.path.join(web, "app")
    pub = os.path.join(web, "public")

    # Browser tab / bookmarks: rounded, transparent corners.
    rounded(big, 0.22).resize((512, 512), Image.LANCZOS).save(os.path.join(app, "icon.png"), optimize=True)
    # favicon.ico: small sizes, slightly more contrast so it survives 16 px.
    ico = rounded(big, 0.18)
    ico.save(os.path.join(app, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
    # iOS adds its own rounding: full-bleed square, no transparency.
    big.resize((180, 180), Image.LANCZOS).save(os.path.join(app, "apple-icon.png"), optimize=True)
    # Install icons (manifest): full-bleed so "maskable" works on Android.
    for n in (192, 512):
        big.resize((n, n), Image.LANCZOS).save(os.path.join(pub, f"icon-{n}.png"), optimize=True)
    print("wrote app/favicon.ico, app/icon.png, app/apple-icon.png, public/icon-192.png, public/icon-512.png")


def recolor(src: str, dst: str) -> None:
    """Gradient-map the indigo render by luminance: near-black background, amber pin."""
    import numpy as np

    a = np.asarray(Image.open(src).convert("RGB"), float) / 255
    lum = a @ [0.299, 0.587, 0.114]
    hx = lambda h: [int(h[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    stops = [(0.0, "#000000"), (0.155, "#0a0806"), (0.205, "#1a1510"), (0.30, "#7c3a06"), (0.38, "#d97706"),
             (0.48, "#f59e0b"), (0.65, "#fbbf24"), (0.85, "#fde68a"), (1.0, "#fffbeb")]
    xs = [p for p, _ in stops]
    cs = np.array([hx(c) for _, c in stops])
    out = np.stack([np.interp(lum, xs, cs[:, k]) for k in range(3)], -1)
    # Background (dark in the original): soft top-lit glow.
    h, w = lum.shape
    yy, xx = np.mgrid[0:h, 0:w] / h
    glow = np.clip(1 - np.hypot(xx - 0.5, yy - 0.35) * 1.3, 0, 1)[..., None]
    bg = np.clip((0.26 - lum) / 0.06, 0, 1)[..., None]
    out = out * (1 - bg) + bg * (out * (0.75 + 0.7 * glow))
    Image.fromarray((np.clip(out, 0, 1) * 255).astype("uint8")).save(dst)
    print("wrote", dst)


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "sheet":
        sheet(sys.argv[2])
    elif cmd == "icons":
        icons(sys.argv[2], sys.argv[3])
    elif cmd == "recolor":
        recolor(sys.argv[2], sys.argv[3])
    else:
        sys.exit(__doc__)
