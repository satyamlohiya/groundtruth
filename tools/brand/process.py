# /// script
# dependencies = ["pillow"]
# ///
"""Icon post-processing for tools/brand/make.ts.

uv run process.py sheet <renders_dir>          contact sheet of icon-*.png -> sheet.png
uv run process.py icons <render.png> <web_dir>  write the site's icon files from one render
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


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "sheet":
        sheet(sys.argv[2])
    elif cmd == "icons":
        icons(sys.argv[2], sys.argv[3])
    else:
        sys.exit(__doc__)
