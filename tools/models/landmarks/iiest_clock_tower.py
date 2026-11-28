"""Clock Tower, IIEST Shibpur (Howrah), modelled from photos on Wikimedia Commons.

  /Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup \
    --python tools/models/landmarks/iiest_clock_tower.py -- apps/web/public/landmarks/iiest-clock-tower.glb

Downloads the source photos into assets/incoming/landmarks/iiest-clock-tower/ (gitignored), builds
the textures from them (perspective-corrected crops: the arched frieze, brick quoins, wall
ornaments, clock dial and weathervane are the real thing), models the tower around them and exports
the GLB. Pass --textures-only to stop after writing the textures (for checking them).

Photos (CC BY 3.0, Biswarup Ganguly, Wikimedia Commons):
  Clock Tower - Bengal Engineering and Science University - Sibpur - Howrah 2013-06-06 8570.JPG
Measurements are estimated from the photos (the tower is ~6.4 m wide, its clock dials ~2 m across):
  walls 16.3 m to the eaves, a flared green roof, a clock stage with a gabled dormer and dial on
  each side, a cockerel weathervane on top (~24.5 m in all).

Metres, Blender axes: z up, the four faces look along ±x / ±y (symmetric). glTF export turns z-up
into y-up.
"""

import math
import os
import sys
import urllib.request

import bpy
import bmesh
import numpy as np

ARGS = sys.argv[sys.argv.index("--") + 1 :]
OUT = ARGS[0]
TEXTURES_ONLY = "--textures-only" in ARGS
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
SRC = os.path.join(ROOT, "assets", "incoming", "landmarks", "iiest-clock-tower")
TEX = os.path.join(SRC, "textures")
os.makedirs(TEX, exist_ok=True)

PHOTOS = {
    # 1920 px Commons thumbnails (all measurements below are in these pixels).
    "front": "https://upload.wikimedia.org/wikipedia/commons/thumb/5/56/"
    "Clock_Tower_-_Bengal_Engineering_and_Science_University_-_Sibpur_-_Howrah_2013-06-06_8570.JPG/"
    "1920px-Clock_Tower_-_Bengal_Engineering_and_Science_University_-_Sibpur_-_Howrah_2013-06-06_8570.JPG",
}

# ---- dimensions (m) ----
W = 6.4  # wall width
H = 16.3  # ground to the eaves
PPM = 125  # face texture pixels per metre (2037 px tall)


# ------------------------------------------------------------------ image helpers (numpy, HxWx4, row 0 = top)


def fetch(name):
    path = os.path.join(SRC, name + ".jpg")
    if not os.path.exists(path):
        req = urllib.request.Request(PHOTOS[name], headers={"User-Agent": "groundtruth-models/1.0"})
        with urllib.request.urlopen(req) as r, open(path, "wb") as f:
            f.write(r.read())
    return path


def load(path):
    img = bpy.data.images.load(path)
    w, h = img.size
    a = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)[::-1].copy()
    bpy.data.images.remove(img)
    return a


def save(a, name, alpha=False):
    """PNG when it needs its alpha (cut-outs), JPEG otherwise (smaller GLB)."""
    path = os.path.join(TEX, name + (".png" if alpha else ".jpg"))
    h, w = a.shape[:2]
    o = bpy.data.images.new(name, w, h, alpha=alpha)
    if not alpha:
        a = a.copy()
        a[..., 3] = 1
    o.pixels = np.ascontiguousarray(np.clip(a, 0, 1)[::-1]).ravel()
    o.filepath_raw = path
    o.file_format = "PNG" if alpha else "JPEG"
    if not alpha:
        bpy.context.scene.render.image_settings.quality = 90
    o.save()
    bpy.data.images.remove(o)
    return path


def homography(src, dst):
    """3x3 H mapping dst points to src points."""
    rows = []
    for (x, y), (u, v) in zip(dst, src):
        rows.append([x, y, 1, 0, 0, 0, -u * x, -u * y, -u])
        rows.append([0, 0, 0, x, y, 1, -v * x, -v * y, -v])
    _, _, vt = np.linalg.svd(np.array(rows, dtype=np.float64))
    return vt[-1].reshape(3, 3) / vt[-1][-1]


def sample(a, xs, ys):
    h, w = a.shape[:2]
    xs = np.clip(xs, 0, w - 1.001)
    ys = np.clip(ys, 0, h - 1.001)
    x0 = xs.astype(int)
    y0 = ys.astype(int)
    fx = (xs - x0)[..., None]
    fy = (ys - y0)[..., None]
    return (
        a[y0, x0] * (1 - fx) * (1 - fy)
        + a[y0, x0 + 1] * fx * (1 - fy)
        + a[y0 + 1, x0] * (1 - fx) * fy
        + a[y0 + 1, x0 + 1] * fx * fy
    )


def warp(a, quad, w, h):
    """Rectify quad (TL, TR, BR, BL, in a's pixels) to a w x h image."""
    Hm = homography(quad, [(0, 0), (w, 0), (w, h), (0, h)])
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float64) + 0.5
    d = Hm[2, 0] * xx + Hm[2, 1] * yy + Hm[2, 2]
    return sample(a, (Hm[0, 0] * xx + Hm[0, 1] * yy + Hm[0, 2]) / d, (Hm[1, 0] * xx + Hm[1, 1] * yy + Hm[1, 2]) / d).astype(np.float32)


def resize(a, w, h):
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float64)
    return sample(a, (xx + 0.5) * a.shape[1] / w - 0.5, (yy + 0.5) * a.shape[0] / h - 0.5).astype(np.float32)


def redness(a):
    return np.clip((a[..., 0] - 0.5 * (a[..., 1] + a[..., 2]) - 0.08) * 6, 0, 1)


def cover(d):
    """Antialiased coverage from a signed distance in pixels (negative inside)."""
    return np.clip(0.5 - d, 0, 1)


def paint(img, mask, rgb):
    img[..., :3] = img[..., :3] * (1 - mask[..., None]) + np.array(rgb, np.float32) * mask[..., None]


def arch_sd(x, y, cx, ys, ybot, a):
    """Signed distance (px) to an equilateral pointed arch: half span a, springing at ys, sill at ybot (y down)."""
    above = np.maximum(np.hypot(x - (cx + a), y - ys) - 2 * a, np.hypot(x - (cx - a), y - ys) - 2 * a)
    below = np.maximum(np.abs(x - cx) - a, y - ybot)
    return np.where(y < ys, above, below)


# ------------------------------------------------------------------ textures


def build_textures():
    photo = load(fetch("front"))
    # The front face's top 3 m, perspective-corrected (corners read off the photo): 853 px = 6.4 m.
    band = warp(photo, [(712, 1305), (1460, 1375), (1450, 1772), (712, 1720)], 853, 415)
    band = resize(band, PPM * 64 // 10, int(415 * PPM * 6.4 / 853))
    bw = band.shape[1]
    s = bw / 853  # band px per original band px
    frieze_h = int(128 * s)

    # Colours from the photo.
    plaster = np.median(band[int(135 * s) : int(195 * s), int(240 * s) : int(320 * s), :3].reshape(-1, 3), axis=0)
    red = np.median(band[int(250 * s) : int(400 * s), int(5 * s) : int(60 * s), :3].reshape(-1, 3), axis=0)

    fh = int(H * PPM)
    face = np.ones((fh, bw, 4), np.float32)
    face[..., :3] = plaster
    # Plaster grain: smooth value noise at two scales (a tiled photo patch showed its specks in a grid).
    rng0 = np.random.default_rng(11)

    def noise(cell):
        g = rng0.normal(0, 1, (fh // cell + 2, bw // cell + 2)).astype(np.float32)
        return resize(np.dstack([g] * 4), bw + cell, fh + cell)[:fh, :bw, 0]

    grain = 1 + 0.01 * noise(64) + 0.014 * noise(5)
    face[..., :3] *= grain[..., None]

    # Quoins (red brick corner blocks) down both edges: the photo's left corner strip, repeated with
    # its own period (found by autocorrelation), mirrored for the right edge.
    qw = int(110 * s)
    strip = band[frieze_h:, :qw]
    prof = redness(strip)[:, int(85 * s)]
    prof = prof - prof.mean()
    ac = np.correlate(prof, prof, "full")[len(prof) - 1 :]
    lo = int(80 * s)  # one wide + one narrow block is ~0.7 m
    period = lo + int(np.argmax(ac[lo : int(130 * s)]))
    unit = strip[:period]
    col = np.concatenate([strip] + [unit] * (fh // period + 2), axis=0)[: fh - frieze_h]
    m = redness(col)[..., None] ** 0.7
    face[frieze_h:, :qw, :3] = face[frieze_h:, :qw, :3] * (1 - m) + col[..., :3] * m
    colr = col[:, ::-1]
    mr = redness(colr)[..., None] ** 0.7
    face[frieze_h:, bw - qw :, :3] = face[frieze_h:, bw - qw :, :3] * (1 - mr) + colr[..., :3] * mr

    # The arched frieze under the eaves, straight from the photo. A tree pokes into it in the middle:
    # patch that stretch with the frieze two arches to the left (it repeats every arch).
    fr = band[:frieze_h].copy()
    rowp = redness(fr)[int(100 * s)]
    rowp = rowp - rowp.mean()
    acf = np.correlate(rowp, rowp, "full")[len(rowp) - 1 :]
    ap = int(75 * s) + int(np.argmax(acf[int(75 * s) : int(115 * s)]))
    x0, x1 = int(360 * s), int(560 * s)
    fr[:, x0:x1] = fr[:, x0 - 2 * ap : x1 - 2 * ap]
    # The photo's right end is cut by the face edge: mirror the clean left end over it.
    k = int(110 * s)
    fr[:, -k:] = fr[:, :k][:, ::-1]
    face[:frieze_h, :, :3] = fr[..., :3]

    yy, xx = np.mgrid[0:fh, 0:bw].astype(np.float32)
    cx = bw / 2
    px = lambda m_: m_ * PPM  # noqa: E731

    # Tall blind window: red pointed-arch frame, two lancets and an oculus (as on every face).
    top = px(1.55)
    a = px(1.25)
    ys = top + a * math.sqrt(3)
    sill = px(8.4)
    outer = arch_sd(xx, yy, cx, ys, sill, a)
    paint(face, cover(outer) * (1 - cover(outer + px(0.2))), red)
    paint(face, cover(outer + px(0.2)), plaster * 0.93)
    for k in (-1, 1):
        la = px(0.42)
        lcx = cx + k * px(0.6)
        lys = ys + px(0.9)
        lancet = arch_sd(xx, yy, lcx, lys, sill - px(0.25), la)
        paint(face, cover(lancet) * (1 - cover(lancet + px(0.09))), red)
    oc = np.hypot(xx - cx, yy - (ys + px(0.05))) - px(0.36)
    paint(face, cover(oc) * (1 - cover(oc + px(0.09))), red)
    paint(face, cover(oc + px(0.09)), (0.12, 0.13, 0.15))
    # Sill.
    paint(face, ((np.abs(xx - cx) < a + px(0.15)) & (np.abs(yy - sill - px(0.06)) < px(0.07))).astype(np.float32), red * 0.9)

    # Wall ornaments flanking the window: cut out of the photo by their red colour.
    orn = band[int(100 * s) : int(372 * s), int(125 * s) : int(225 * s), :3]
    om = redness(orn) ** 0.8
    oh, ow = om.shape
    for ox in (int(130 * s), bw - int(130 * s) - ow):
        oy = int(100 * s)
        reg = face[oy : oy + oh, ox : ox + ow, :3]
        face[oy : oy + oh, ox : ox + ow, :3] = reg * (1 - om[..., None]) + orn * om[..., None]

    # Small lower window, the string course and the plinth.
    low = arch_sd(xx, yy, cx, px(11.0) + px(0.4) * math.sqrt(3), px(12.6), px(0.4))
    paint(face, cover(low) * (1 - cover(low + px(0.1))), red)
    paint(face, cover(low + px(0.1)), (0.13, 0.14, 0.16))
    paint(face, (np.abs(yy - (fh - px(2.35))) < px(0.12)).astype(np.float32), red)
    paint(face, (yy > fh - px(0.35)).astype(np.float32), red * 0.85)

    # Weathering: a little grime towards the ground and streaks under the frieze.
    rng = np.random.default_rng(7)
    streaks = np.repeat(rng.normal(0, 1, (1, bw)), fh, axis=0)
    streaks = np.convolve(streaks[0], np.ones(9) / 9, "same")[None, :].repeat(fh, axis=0)
    fade = np.clip(1 - (yy - frieze_h) / px(4), 0, 1) * (yy > frieze_h)
    face[..., :3] *= (1 - 0.035 * np.abs(streaks) * fade)[..., None]
    face[..., :3] *= (1 - 0.12 * np.clip((yy - (fh - px(1.2))) / px(1.2), 0, 1))[..., None]
    save(face, "face")

    # Clock dial (ellipse in the photo, centre (1092, 945)), squared up with a round cut-out.
    cxp, cyp, rx, ry = 1092, 945, 116, 128
    dial = warp(photo, [(cxp - rx, cyp - ry), (cxp + rx, cyp - ry), (cxp + rx, cyp + ry), (cxp - rx, cyp + ry)], 512, 512)
    d = np.hypot(*(np.mgrid[0:512, 0:512] - 255.5)) - 252
    dial[..., 3] = cover(d)
    save(dial, "dial", alpha=True)

    # Weathervane (cockerel + scrollwork), keyed out of the sky.
    vane = warp(photo, [(818, 288), (990, 288), (990, 600), (818, 600)], 256, 464)
    lum = vane[..., :3].mean(axis=2)
    vane[..., 3] = np.clip((0.62 - lum) * 6, 0, 1)
    save(vane, "vane", alpha=True)

    # Green slate roof (seamless, 2 m square): slates coloured from the photo's roof.
    roof_px = photo[1150:1250, 960:1290, :3].reshape(-1, 3)
    green = np.median(roof_px, axis=0)
    n = 512
    rr = np.zeros((n, n, 4), np.float32)
    rr[..., 3] = 1
    rows = 20
    cols = 12
    rng = np.random.default_rng(3)
    ry_, rx_ = np.mgrid[0:n, 0:n].astype(np.float32)
    row = (ry_ / (n / rows)).astype(int)
    fy = ry_ / (n / rows) - row
    colf = rx_ / (n / cols) + 0.5 * (row % 2)
    ci = np.floor(colf).astype(int) % cols
    fx = colf - np.floor(colf)
    tint = rng.normal(1, 0.1, (rows, cols, 1)) * rng.normal(1, 0.03, (rows, cols, 3))
    base = green * tint[row % rows, ci]
    shade = (0.78 + 0.3 * fy)[..., None]  # lighter towards each slate's lower edge
    edge = np.minimum(np.minimum(fx, 1 - fx) * (n / cols), (1 - fy) * (n / rows))
    gap = np.clip(edge / 2.0, 0.35, 1)[..., None]
    speck = 1 + 0.06 * rng.normal(0, 1, (n, n, 1))
    rr[..., :3] = base * shade * gap * speck
    save(rr, "roof")

    # Louvred panels on the clock stage.
    lv = np.zeros((256, 256, 4), np.float32)
    lv[..., 3] = 1
    y = np.mgrid[0:256, 0:256][0].astype(np.float32)
    slat = (y % 32) / 32
    lv[..., :3] = (green * 0.75) * (0.45 + 0.7 * slat)[..., None]
    save(lv, "louvre")
    return {"plaster": plaster, "red": red, "green": green}


COLORS = build_textures()
print("textures ->", TEX, {k: [round(float(c), 3) for c in v] for k, v in COLORS.items()})
if TEXTURES_ONLY:
    sys.exit(0)


# ------------------------------------------------------------------ geometry

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.image_settings.quality = 90


def solid(name, rgb, rough=0.8, metal=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*[float(c) ** 2.2 for c in rgb], 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    m.use_backface_culling = True
    return m


def textured(name, file, rough=0.85, cutout=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    t = nt.nodes.new("ShaderNodeTexImage")
    t.image = bpy.data.images.load(os.path.join(TEX, file))
    nt.links.new(t.outputs["Color"], b.inputs["Base Color"])
    b.inputs["Roughness"].default_value = rough
    m.use_backface_culling = True
    if cutout:
        # Alpha -> Round = glTF alphaMode MASK (hard cut-out, no sorting problems).
        r = nt.nodes.new("ShaderNodeMath")
        r.operation = "ROUND"
        nt.links.new(t.outputs["Alpha"], r.inputs[0])
        nt.links.new(r.outputs[0], b.inputs["Alpha"])
        m.use_backface_culling = False
    return m


c = COLORS
MAT = {
    "face": textured("plaster_walls", "face.jpg", 0.88),
    "roof": textured("green_slate", "roof.jpg", 0.55),
    "louvre": textured("louvres", "louvre.jpg", 0.6),
    "dial": textured("clock_dial", "dial.png", 0.35, cutout=True),
    "vane": textured("weathervane", "vane.png", 0.5, cutout=True),
    "red": solid("red_brick", c["red"], 0.85),
    "soffit": solid("soffit", c["red"] * 0.55, 0.9),
    "paint": solid("green_paint", c["green"] * 0.8, 0.5),
    "iron": solid("iron", c["green"] * 0.45, 0.45, 0.6),
}
ORDER = list(MAT)

bm = bmesh.new()
uv = bm.loops.layers.uv.new("UVMap")


def face(pts, uvs, mat):
    vs = [bm.verts.new(p) for p in pts]
    f = bm.faces.new(vs)
    f.material_index = ORDER.index(mat)
    for loop, t in zip(f.loops, uvs):
        loop[uv].uv = t
    return f


def world_uv(pts, axis_u, scale=2.0):
    """Planar UVs at a fixed world scale (tiling textures): u along axis_u, v up the slope."""
    import mathutils

    p0 = mathutils.Vector(pts[0])
    n = (mathutils.Vector(pts[1]) - p0).cross(mathutils.Vector(pts[2]) - p0).normalized()
    au = mathutils.Vector(axis_u).normalized()
    av = n.cross(au).normalized()
    return [((mathutils.Vector(p) - p0).dot(au) / scale, (mathutils.Vector(p) - p0).dot(av) / scale) for p in pts]


SIDES = [(1, 0), (0, 1), (-1, 0), (0, -1)]  # outward normal of each face (x, y)


def side_frame(k):
    """For side k: outward n and right-hand tangent t (looking at the face from outside)."""
    nx, ny = SIDES[k]
    return (nx, ny), (-ny, nx)


def ring_quads(r0, z0, r1, z1, mat, uv_mode="world", down=False):
    """Four quads joining square ring (half size r0 at z0) to ring (r1 at z1)."""
    for k in range(4):
        (nx, ny), (tx, ty) = side_frame(k)
        a = (nx * r0 - tx * r0, ny * r0 - ty * r0, z0)
        b = (nx * r0 + tx * r0, ny * r0 + ty * r0, z0)
        cc = (nx * r1 + tx * r1, ny * r1 + ty * r1, z1)
        d = (nx * r1 - tx * r1, ny * r1 - ty * r1, z1)
        pts = [a, b, cc, d] if not down else [d, cc, b, a]
        if r1 < 1e-6:
            pts = [a, b, cc] if not down else [cc, b, a]
        face(pts, world_uv(pts, (tx, ty, 0)), mat)


def box(cx, cy, z0, hx, hy, hz, mat, top=True, bottom=False):
    x0, x1, y0, y1, z1 = cx - hx, cx + hx, cy - hy, cy + hy, z0 + hz
    quads = [
        [(x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1)],
        [(x1, y1, z0), (x0, y1, z0), (x0, y1, z1), (x1, y1, z1)],
        [(x0, y1, z0), (x0, y0, z0), (x0, y0, z1), (x0, y1, z1)],
        [(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)],
    ]
    if top:
        quads.append([(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)])
    if bottom:
        quads.append([(x0, y1, z0), (x1, y1, z0), (x1, y0, z0), (x0, y0, z0)])
    for q in quads:
        face(q, world_uv(q, (1, 0, 0) if abs(q[0][1] - q[1][1]) < 1e-6 else (0, 1, 0), 1.0), mat)


R = W / 2
# Walls: the photo face texture on all four sides.
for k in range(4):
    (nx, ny), (tx, ty) = side_frame(k)
    pts = [(nx * R - tx * R, ny * R - ty * R, 0), (nx * R + tx * R, ny * R + ty * R, 0), (nx * R + tx * R, ny * R + ty * R, H), (nx * R - tx * R, ny * R - ty * R, H)]
    face(pts, [(0, 0), (1, 0), (1, 1), (0, 1)], "face")
# Plinth and string course stand slightly proud of the wall.
box(0, 0, 0, R + 0.08, R + 0.08, 0.36, "red")
box(0, 0, 2.23, R + 0.05, R + 0.05, 0.24, "red")

# Eaves: soffit under the overhang, fascia, then the flared (bell-cast) lower roof.
EAVE = 4.7
ring_quads(R, H, EAVE, H - 0.2, "soffit", down=True)
ring_quads(EAVE, H - 0.2, EAVE, H - 0.05, "paint")
ring_quads(EAVE, H - 0.05, 4.0, H + 0.42, "roof")
ring_quads(4.0, H + 0.42, 2.0, 18.75, "roof")

# Clock stage (louvred) with a gabled dormer and a dial on each side.
STAGE, Z_ST0, Z_ST1 = 2.0, 18.3, 20.35
ring_quads(STAGE, Z_ST0, STAGE, Z_ST1, "louvre")
DORM_W, DORM_OUT, Z_D0, Z_D1 = 1.2, 0.3, 18.38, 20.45
DIAL_R, DIAL_Z = 0.98, 19.42
for k in range(4):
    (nx, ny), (tx, ty) = side_frame(k)
    f0 = STAGE
    f1 = STAGE + DORM_OUT
    P = lambda d, t, z: (nx * d + tx * t, ny * d + ty * t, z)  # noqa: E731
    # front and the two cheeks
    q = [P(f1, -DORM_W, Z_D0), P(f1, DORM_W, Z_D0), P(f1, DORM_W, Z_D1), P(f1, -DORM_W, Z_D1)]
    face(q, world_uv(q, (tx, ty, 0), 1.0), "paint")
    for sgn in (-1, 1):
        q = [P(f0, sgn * DORM_W, Z_D0), P(f1, sgn * DORM_W, Z_D0), P(f1, sgn * DORM_W, Z_D1), P(f0, sgn * DORM_W, Z_D1)]
        if sgn < 0:
            q = q[::-1]
        face(q, world_uv(q, (nx, ny, 0), 1.0), "paint")
    # gable roof over the dormer, ridge running back into the stage roof
    ridge_z, eave_z, oh = 21.15, Z_D1, 0.15
    fr, bk = f1 + oh, 0.6
    for sgn in (-1, 1):
        q = [P(fr, 0, ridge_z), P(fr, sgn * (DORM_W + oh), eave_z), P(bk, sgn * (DORM_W + oh), eave_z), P(bk, 0, ridge_z)]
        if sgn > 0:
            q = q[::-1]
        face(q, world_uv(q, (nx, ny, 0)), "roof")
    tri = [P(f1, -DORM_W, Z_D1), P(f1, DORM_W, Z_D1), P(f1, 0, ridge_z - 0.12)]
    face(tri, world_uv(tri, (tx, ty, 0), 1.0), "paint")
    # dial
    segs = 40
    centre = P(f1 + 0.02, 0, DIAL_Z)
    ring = [P(f1 + 0.02, DIAL_R * math.cos(2 * math.pi * i / segs), DIAL_Z + DIAL_R * math.sin(2 * math.pi * i / segs)) for i in range(segs)]
    for i in range(segs):
        a_, b_ = ring[i], ring[(i + 1) % segs]
        ua = (0.5 + 0.5 * math.cos(2 * math.pi * i / segs), 0.5 + 0.5 * math.sin(2 * math.pi * i / segs))
        ub = (0.5 + 0.5 * math.cos(2 * math.pi * (i + 1) / segs), 0.5 + 0.5 * math.sin(2 * math.pi * (i + 1) / segs))
        face([centre, a_, b_], [(0.5, 0.5), ua, ub], "dial")

# Pyramid cap over the clock stage, a short spire and the weathervane.
ring_quads(STAGE + 0.35, Z_ST1, 0.0, 21.95, "roof")
box(0, 0, 21.85, 0.14, 0.14, 0.45, "iron")
VZ0, VH = 22.05, 2.5
VW = VH * 256 / 464
for k in range(2):
    (nx, ny), (tx, ty) = side_frame(k)
    q = [(-tx * VW / 2, -ty * VW / 2, VZ0), (tx * VW / 2, ty * VW / 2, VZ0), (tx * VW / 2, ty * VW / 2, VZ0 + VH), (-tx * VW / 2, -ty * VW / 2, VZ0 + VH)]
    face(q, [(0, 0), (1, 0), (1, 1), (0, 1)], "vane")

me = bpy.data.meshes.new("iiest_clock_tower")
bm.normal_update()
bm.to_mesh(me)
bm.free()
obj = bpy.data.objects.new("iiest_clock_tower", me)
bpy.context.scene.collection.objects.link(obj)
for name in ORDER:
    me.materials.append(MAT[name])

os.makedirs(os.path.dirname(os.path.abspath(OUT)), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", export_apply=True, export_yup=True, export_image_format="AUTO")
print("wrote", OUT, os.path.getsize(OUT) // 1024, "KB,", len(me.polygons), "faces")
