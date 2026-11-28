"""Blender side of photo-landmark: plan.json (walls, atlas, roof) -> GLB.

  Blender --background --factory-startup --python tools/photo-landmark/blender/build_mesh.py -- plan.json out.glb

Metres; Blender x = east, y = north, z = up (glTF export turns it into the game's x east, y up, z south).
"""

import json
import math
import sys

import bmesh
import bpy
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

PLAN, OUT = sys.argv[sys.argv.index("--") + 1 :][:2]
P = json.load(open(PLAN))
H = P["height"]
PAR = P["parapet"]

bpy.ops.wm.read_factory_settings(use_empty=True)


def solid(name, rgb, rough=0.85):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*[float(c) ** 2.2 for c in rgb], 1)
    b.inputs["Roughness"].default_value = rough
    m.use_backface_culling = True
    return m


def hexrgb(h):
    h = h.lstrip("#")
    return [int(h[i : i + 2], 16) / 255 for i in (0, 2, 4)]


walls = bpy.data.materials.new("facades")
walls.use_nodes = True
walls.use_backface_culling = True
nt = walls.node_tree
tex = nt.nodes.new("ShaderNodeTexImage")
tex.image = bpy.data.images.load(P["atlas"])
tex.extension = "EXTEND"
nt.links.new(tex.outputs["Color"], nt.nodes["Principled BSDF"].inputs["Base Color"])
nt.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.85
MATS = [walls, solid("roof", hexrgb(P["roof"]["colour"]), 0.9), solid("parapet", P["cap_colour"], 0.85)]

bm = bmesh.new()
uvl = bm.loops.layers.uv.new("UVMap")


def quad(pts, uvs, mat):
    f = bm.faces.new([bm.verts.new(p) for p in pts])
    f.material_index = mat
    for loop, t in zip(f.loops, uvs):
        loop[uvl].uv = t


_mat_cache = {}


def mat_for(rgb, rough=0.8):
    """Solid material per (quantised) colour, appended to MATS; returns its index."""
    key = tuple(round(float(c) * 20) for c in rgb)
    if key not in _mat_cache:
        MATS.append(solid(f"detail_{len(MATS)}", [k / 20 for k in key], rough))
        _mat_cache[key] = len(MATS) - 1
    return _mat_cache[key]


def face_towards(pts, uvs, mat, want):
    """Add a face, flipping its winding so the normal points along `want`."""
    a, b, c = (Vector(p) for p in pts[:3])
    if (b - a).cross(c - a).dot(Vector(want)) < 0:
        pts, uvs = pts[::-1], uvs[::-1]
    quad(pts, uvs, mat)


def cylinder(base, r, h, mat, segs=12):
    bx, by, bz = base
    for i in range(segs):
        t0, t1 = 2 * math.pi * i / segs, 2 * math.pi * (i + 1) / segs
        p0 = (bx + r * math.cos(t0), by + r * math.sin(t0))
        p1 = (bx + r * math.cos(t1), by + r * math.sin(t1))
        mid = (math.cos((t0 + t1) / 2), math.sin((t0 + t1) / 2), 0)
        face_towards([(*p0, bz), (*p1, bz), (*p1, bz + h), (*p0, bz + h)], [(0, 0)] * 4, mat, mid)


# Walls. Each piece is a stretch of one wall: x = metres along the wall from its start, z = height,
# o = metres out of the wall (outer ring counter-clockwise, holes clockwise, so the outside is on the
# right of a->b in both cases). Windows are real openings with a recessed pane and reveals; canopies
# are slabs standing out from the wall, on columns.
for p in P["pieces"]:
    (ax, ay), (bx, by) = p["a"], p["b"]
    u0, v0, u1, v1 = p["uv"]
    px0, px1 = p.get("x0", 0.0), p.get("x1", 0.0)
    L = math.hypot(bx - ax, by - ay)
    if px1 - px0 <= 0:
        px1 = px0 + L
    dx, dy = (bx - ax) / L, (by - ay) / L
    nx, ny = dy, -dx  # outward

    def P3(x, z, o=0.0):
        t = x - px0
        return (ax + dx * t + nx * o, ay + dy * t + ny * o, z)

    def UV(x, z):
        return (u0 + (u1 - u0) * (x - px0) / (px1 - px0), v0 + (v1 - v0) * z / H)

    feats = p.get("features") or {"windows": [], "slabs": [], "columns": []}
    wins = []
    for wdw in feats["windows"]:
        if wdw["x0"] >= px0 - 1e-6 and wdw["x1"] <= px1 + 1e-6 and 0 < wdw["z0"] < wdw["z1"] < H:
            if not any(wdw["x0"] < o["x1"] and o["x0"] < wdw["x1"] and wdw["z0"] < o["z1"] and o["z0"] < wdw["z1"] for o in wins):
                wins.append(wdw)
    xs = sorted({px0, px1, *[w["x0"] for w in wins], *[w["x1"] for w in wins]})
    zs = sorted({0.0, H, *[w["z0"] for w in wins], *[w["z1"] for w in wins]})
    out = (nx, ny, 0)
    for i in range(len(xs) - 1):
        for j in range(len(zs) - 1):
            cx, cz = (xs[i] + xs[i + 1]) / 2, (zs[j] + zs[j + 1]) / 2
            if any(w["x0"] < cx < w["x1"] and w["z0"] < cz < w["z1"] for w in wins):
                continue
            pts = [P3(xs[i], zs[j]), P3(xs[i + 1], zs[j]), P3(xs[i + 1], zs[j + 1]), P3(xs[i], zs[j + 1])]
            uvs = [UV(xs[i], zs[j]), UV(xs[i + 1], zs[j]), UV(xs[i + 1], zs[j + 1]), UV(xs[i], zs[j + 1])]
            quad(pts, uvs, 0)
    for w in wins:
        d = -w["depth"]
        x0, x1, z0, z1 = w["x0"], w["x1"], w["z0"], w["z1"]
        # the pane, set back, still showing the photo of the window
        quad([P3(x0, z0, d), P3(x1, z0, d), P3(x1, z1, d), P3(x0, z1, d)], [UV(x0, z0), UV(x1, z0), UV(x1, z1), UV(x0, z1)], 0)
        # reveals (the wall's thickness), textured with the photo at the opening's edge
        e = 0.02 * (x1 - x0)
        face_towards([P3(x0, z0), P3(x0, z0, d), P3(x0, z1, d), P3(x0, z1)], [UV(x0 - e, z0), UV(x0, z0), UV(x0, z1), UV(x0 - e, z1)], 0, (dx, dy, 0))
        face_towards([P3(x1, z0), P3(x1, z0, d), P3(x1, z1, d), P3(x1, z1)], [UV(x1 + e, z0), UV(x1, z0), UV(x1, z1), UV(x1 + e, z1)], 0, (-dx, -dy, 0))
        face_towards([P3(x0, z0), P3(x1, z0), P3(x1, z0, d), P3(x0, z0, d)], [UV(x0, z0 - e), UV(x1, z0 - e), UV(x1, z0), UV(x0, z0)], 0, (0, 0, 1))
        face_towards([P3(x0, z1), P3(x1, z1), P3(x1, z1, d), P3(x0, z1, d)], [UV(x0, z1 + e), UV(x1, z1 + e), UV(x1, z1), UV(x0, z1)], 0, (0, 0, -1))
    for sl in feats["slabs"]:
        x0, x1 = max(sl["x0"], px0), min(sl["x1"], px1)
        if x1 - x0 < 0.5:
            continue
        z0, z1, o = sl["z0"], sl["z1"], sl["out"]
        side = mat_for(sl["colour"])
        under = mat_for([c * 0.55 for c in sl["colour"]], 0.9)
        quad([P3(x0, z0, o), P3(x1, z0, o), P3(x1, z1, o), P3(x0, z1, o)], [UV(x0, z0), UV(x1, z0), UV(x1, z1), UV(x0, z1)], 0)
        face_towards([P3(x0, z0, 0), P3(x1, z0, 0), P3(x1, z0, o), P3(x0, z0, o)], [(0, 0)] * 4, under, (0, 0, -1))
        face_towards([P3(x0, z1, 0), P3(x1, z1, 0), P3(x1, z1, o), P3(x0, z1, o)], [(0, 0)] * 4, side, (0, 0, 1))
        face_towards([P3(x0, z0, 0), P3(x0, z0, o), P3(x0, z1, o), P3(x0, z1, 0)], [(0, 0)] * 4, side, (-dx, -dy, 0))
        face_towards([P3(x1, z0, 0), P3(x1, z0, o), P3(x1, z1, o), P3(x1, z1, 0)], [(0, 0)] * 4, side, (dx, dy, 0))
    for c in feats["columns"]:
        if not (px0 <= c["x"] <= px1):
            continue
        cylinder(P3(c["x"], 0.0, max(c["r"] + 0.05, c["out"] - c["r"] - 0.2)), c["r"], c["z1"], mat_for(c["colour"], 0.6))

rings = [[tuple(pt) for pt in r] for r in P["rings"]]
roof = P["roof"]


def inset(ring, d):
    """Offset a ring inwards by d (miter), for the parapet's inner face."""
    out = []
    n = len(ring)
    for i in range(n):
        p, c, q = Vector(ring[i - 1]), Vector(ring[i]), Vector(ring[(i + 1) % n])
        e1 = (c - p).normalized()
        e2 = (q - c).normalized()
        n1 = Vector((-e1.y, e1.x))
        n2 = Vector((-e2.y, e2.x))
        m = (n1 + n2).normalized()
        out.append(tuple(c + m * (d / max(0.3, m.dot(n2)))))
    return out


if roof["kind"] == "hipped" and len(rings) == 1 and len(rings[0]) == 4:
    # Rectangle: hip roof along the long side, eaves overhanging a little.
    r = [Vector(p) for p in rings[0]]
    ctr = sum(r, Vector((0, 0))) / 4
    e0, e1 = (r[1] - r[0]), (r[2] - r[1])
    long_axis = e0 if e0.length >= e1.length else e1
    short = min(e0.length, e1.length)
    ax = long_axis.normalized()
    over = float(roof.get("overhang", 0.6))
    rise = float(roof.get("height", short * 0.35))
    ridge_half = max(0.0, long_axis.length / 2 - short / 2)
    eave = [ctr + (p - ctr) * (1 + over / (0.5 * short)) for p in r]
    ra = ctr + ax * ridge_half
    rb = ctr - ax * ridge_half
    for i in range(4):
        a, b = eave[i], eave[(i + 1) % 4]
        mid = (a + b) / 2
        ridge_near = ra if (mid - ra).length < (mid - rb).length else rb
        ridge_far = rb if ridge_near is ra else ra
        if abs((b - a).normalized().dot(ax)) > 0.7:  # long side: trapezoid
            pts = [(a.x, a.y, H), (b.x, b.y, H)]
            # ridge points ordered to follow a->b
            rp = sorted([ra, rb], key=lambda q: (q - a).dot(b - a))
            pts += [(rp[1].x, rp[1].y, H + rise), (rp[0].x, rp[0].y, H + rise)]
        else:
            pts = [(a.x, a.y, H), (b.x, b.y, H), (ridge_near.x, ridge_near.y, H + rise)]
        quad(pts, [(0, 0)] * len(pts), 1)
    soffit = [(p.x, p.y, H) for p in eave][::-1]
    quad(soffit, [(0, 0)] * 4, 2)
else:
    # Flat roof behind a parapet: roof deck a parapet's height down, inner parapet faces, a cap.
    deck = H - PAR if PAR > 0 else H
    inner = [inset(r, 0.25) for r in rings] if PAR > 0 else rings
    tris = tessellate_polygon([[Vector((x, y, deck)) for x, y in r] for r in inner])
    flat = [pt for r in inner for pt in r]
    for t in tris:
        pts = [(flat[i][0], flat[i][1], deck) for i in t]
        # make it face up
        a, b, c = (Vector(p) for p in pts)
        if (b - a).cross(c - a).z < 0:
            pts = pts[::-1]
        quad(pts, [(0, 0)] * 3, 1)
    if PAR > 0:
        for r, ir in zip(rings, inner):
            n = len(r)
            for i in range(n):
                a, b = ir[i], ir[(i + 1) % n]
                # inner face looks into the roof: reverse winding
                quad([(b[0], b[1], deck), (a[0], a[1], deck), (a[0], a[1], H), (b[0], b[1], H)], [(0, 0)] * 4, 2)
                oa, ob = r[i], r[(i + 1) % n]
                quad([(oa[0], oa[1], H), (ob[0], ob[1], H), (b[0], b[1], H), (a[0], a[1], H)], [(0, 0)] * 4, 2)

bm.normal_update()
me = bpy.data.meshes.new(P["id"])
bm.to_mesh(me)
bm.free()
for m in MATS:
    me.materials.append(m)
obj = bpy.data.objects.new(P["id"], me)
bpy.context.scene.collection.objects.link(obj)
bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", export_apply=True, export_yup=True, export_image_format="AUTO")
print("wrote", OUT, len(me.polygons), "faces")
