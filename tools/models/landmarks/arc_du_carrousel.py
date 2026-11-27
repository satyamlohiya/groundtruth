"""Arc de Triomphe du Carrousel (Paris), modelled from its real measurements.

  /Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup \
    --python tools/models/landmarks/arc_du_carrousel.py -- apps/web/public/landmarks/arc-du-carrousel.glb

Metres, Blender axes: x = width (the long facades face ±y), z up. glTF export turns z-up into y-up.
Measurements: 19.5 m wide, 6.65 m deep, 14.6 m to the top of the attic, ~19 m with the quadriga;
central arch 6.4 m high, side arches 4.3 m; eight Corinthian columns of red-pink marble, each
with a soldier statue above it; a gilded quadriga on top.
"""

import math
import sys

import bpy
import bmesh
from mathutils import Vector

OUT = sys.argv[sys.argv.index("--") + 1]

W, D = 19.5, 6.65  # body
H_ENT = 10.0  # top of the main entablature (cornice above the columns)
H_ATTIC = 14.6  # top of the attic

bpy.ops.wm.read_factory_settings(use_empty=True)


def mat(name, color, rough=0.8, metal=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*[c ** 2.2 for c in color], 1)  # sRGB -> linear
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    return m


def hexc(h):
    return tuple(int(h[i : i + 2], 16) / 255 for i in (1, 3, 5))


STONE = mat("stone", hexc("#e6dccb"), 0.85)
STONE_DARK = mat("stone_relief", hexc("#cfc2ab"), 0.9)
MARBLE = mat("rose_marble", hexc("#b4626a"), 0.3)
WHITE = mat("white_marble", hexc("#f1ece2"), 0.45)
GOLD = mat("gilded_bronze", hexc("#c9a253"), 0.35, 0.85)
BRONZE = mat("bronze", hexc("#8c7048"), 0.4, 0.8)


def box(name, cx, cy, z0, sx, sy, sz, m=STONE):
    """Axis-aligned box: centre (cx, cy), from height z0, size sx × sy × sz."""
    bpy.ops.mesh.primitive_cube_add(size=1, location=(cx, cy, z0 + sz / 2))
    o = bpy.context.object
    o.name = name
    o.scale = (sx, sy, sz)
    bpy.ops.object.transform_apply(scale=True)
    o.data.materials.append(m)
    return o


def cyl(name, cx, cy, z0, r, h, m=STONE, verts=20, r2=None, smooth=True):
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r, radius2=r if r2 is None else r2, depth=h, location=(cx, cy, z0 + h / 2))
    o = bpy.context.object
    o.name = name
    o.data.materials.append(m)
    if smooth:
        bpy.ops.object.shade_smooth()
    return o


def sphere(name, c, r, m, scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=14, ring_count=8, radius=r, location=c)
    o = bpy.context.object
    o.name = name
    o.scale = scale
    bpy.ops.object.transform_apply(scale=True)
    o.data.materials.append(m)
    bpy.ops.object.shade_smooth()
    return o


def arch_cutter(name, cx, cy, width, height, length, along_x=False):
    """A round-topped opening as one closed prism (the boolean solver needs a clean, manifold
    cutter): the arch outline (straight sides up to the springing line, semicircle on top)
    extruded through the wall."""
    r = width / 2
    spring = height - r
    outline = [(-r, -1.0), (r, -1.0)]
    for i in range(0, 25):
        a = math.pi * i / 24
        outline.append((math.cos(a) * r, spring + math.sin(a) * r))
    bm = bmesh.new()
    def place(u, z, t):
        return (cx + t, cy + u, z) if along_x else (cx + u, cy + t, z)
    front = [bm.verts.new(place(u, z, -length / 2)) for u, z in outline]
    back = [bm.verts.new(place(u, z, length / 2)) for u, z in outline]
    bm.faces.new(front)
    bm.faces.new(list(reversed(back)))
    n = len(outline)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([front[i], front[j], back[j], back[i]])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    return o


def join(objs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    return objs[0]


def subtract(target, cutter):
    mod = target.modifiers.new("cut", "BOOLEAN")
    mod.operation = "DIFFERENCE"
    mod.solver = "EXACT"
    mod.object = cutter
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.data.objects.remove(cutter, do_unlink=True)


# --- Bays along the width: outer pier | side arch | pier | central arch | pier | side arch | outer pier.
C_W, S_W = 4.6, 2.9  # arch widths
PIER = 2.3
side_x = C_W / 2 + PIER + S_W / 2  # centre of a side arch
col_x = [-(C_W / 2 + PIER / 2), C_W / 2 + PIER / 2, -(side_x + S_W / 2 + 1.1), side_x + S_W / 2 + 1.1]

parts = []

# Plinth / step all round.
parts.append(box("step", 0, 0, 0, W + 1.4, D + 3.2, 0.35))

# Main body up to the entablature, with the arches cut through.
body = box("body", 0, 0, 0.35, W, D, H_ENT - 1.6 - 0.35)
subtract(body, arch_cutter("c_mid", 0, 0, C_W, 6.4 + 0.35, D + 4))
for s in (-1, 1):
    subtract(body, arch_cutter(f"c_side{s}", s * side_x, 0, S_W, 4.3 + 0.35, D + 4))
    # Transverse passage through each end, into the side arch's bay.
    subtract(body, arch_cutter(f"c_end{s}", s * (side_x + W / 4), 0, 2.2, 4.3 + 0.35, W / 2, along_x=True))
parts.append(body)

# Impost mouldings (where the arches spring) and keystones.
for x, w, h in [(0, C_W, 6.4), (-side_x, S_W, 4.3), (side_x, S_W, 4.3)]:
    spring = 0.35 + h - w / 2
    for s in (-1, 1):
        parts.append(box("impost", x + s * (w / 2 + 0.25), 0, spring - 0.2, 0.7, D + 0.12, 0.2))
    for fy in (-1, 1):
        parts.append(box("keystone", x, fy * (D / 2 + 0.06), 0.35 + h - 0.35, 0.5, 0.25, 0.75))

# Relief panels above the side arches (both facades).
for s in (-1, 1):
    for fy in (-1, 1):
        parts.append(box("relief", s * side_x, fy * (D / 2 + 0.04), 5.6, S_W + 0.6, 0.12, 2.0, STONE_DARK))

# Columns (rose marble) standing proud of both long facades, with pedestals and white capitals,
# and the entablature breaking forward over each one.
for fy in (-1, 1):
    y = fy * (D / 2 + 0.75)
    for x in col_x:
        parts.append(box("pedestal", x, y, 0.35, 1.25, 1.25, 1.6))
        parts.append(box("pedestal_cap", x, y, 1.95, 1.4, 1.4, 0.18))
        parts.append(cyl("base", x, y, 2.13, 0.5, 0.3, WHITE, 20))
        parts.append(cyl("shaft", x, y, 2.43, 0.42, 5.4, MARBLE, 24, r2=0.36))
        parts.append(cyl("capital", x, y, 7.83, 0.38, 0.55, WHITE, 20, r2=0.55))
        parts.append(box("abacus", x, y, 8.38, 1.2, 1.2, 0.12, WHITE))
        parts.append(box("ressaut", x, y - fy * 0.2, 8.5, 1.35, 1.75, 1.5))
        # Soldier statue on top: plinth, body, head.
        parts.append(box("statue_plinth", x, y, H_ENT, 1.0, 1.0, 0.45))
        parts.append(cyl("statue_legs", x, y, H_ENT + 0.45, 0.28, 1.0, WHITE, 12, r2=0.3))
        parts.append(cyl("statue_body", x, y, H_ENT + 1.45, 0.32, 0.9, WHITE, 12, r2=0.27))
        parts.append(sphere("statue_head", (x, y, H_ENT + 2.55), 0.19, WHITE))

# Entablature band all round, cornice overhang.
parts.append(box("frieze", 0, 0, H_ENT - 1.6, W, D, 1.1))
parts.append(box("cornice", 0, 0, H_ENT - 0.5, W + 0.5, D + 0.5, 0.5))

# Attic with panels and a top cornice.
parts.append(box("attic", 0, 0, H_ENT, W - 0.6, D - 0.6, H_ATTIC - H_ENT - 0.45))
for fy in (-1, 1):
    for x in (-6.2, 0, 6.2):
        parts.append(box("attic_panel", x, fy * (D / 2 - 0.25), H_ENT + 0.8, 4.2 if x else 5.2, 0.1, 2.6, STONE_DARK))
parts.append(box("attic_cornice", 0, 0, H_ATTIC - 0.45, W - 0.2, D - 0.2, 0.45))

# Quadriga: gilded figure of Peace in a chariot drawn by four horses, with two attendants.
Q = H_ATTIC
parts.append(box("quad_base", 0, 0, Q, 6.0, 3.2, 0.7))
Q += 0.7
def limb(name, a, b, r1, r2, m):
    """A tapered cylinder from point a to point b."""
    a, b = Vector(a), Vector(b)
    d = b - a
    bpy.ops.mesh.primitive_cone_add(vertices=10, radius1=r1, radius2=r2, depth=d.length, location=(a + b) / 2)
    o = bpy.context.object
    o.name = name
    o.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
    o.data.materials.append(m)
    bpy.ops.object.shade_smooth()
    return o


# Four life-size horses abreast, facing -y (the front facade), the outer two turned out a little.
for hx in (-2.1, -0.7, 0.7, 2.1):
    y0 = -0.6
    turn = 0.12 * hx / 2.1
    body_z = Q + 1.45
    parts.append(sphere("horse_body", (hx, y0, body_z), 1.0, GOLD, (0.34, 0.95, 0.42)))
    chest = (hx - turn * 0.8, y0 - 0.75, body_z + 0.15)
    poll = (hx - turn * 1.2, y0 - 1.15, body_z + 1.05)
    parts.append(limb("horse_neck", chest, poll, 0.26, 0.15, GOLD))
    parts.append(limb("horse_head", poll, (hx - turn * 1.4, y0 - 1.6, body_z + 0.75), 0.15, 0.09, GOLD))
    parts.append(limb("horse_tail", (hx, y0 + 0.9, body_z + 0.15), (hx, y0 + 1.15, body_z - 0.55), 0.08, 0.04, GOLD))
    for ly, lift in ((-0.55, 0.35), (0.55, 0)):  # front legs raised a little (prancing)
        for lx in (-0.16, 0.16):
            top = (hx + lx, y0 + ly, body_z - 0.2)
            parts.append(limb("horse_leg", top, (hx + lx, y0 + ly - lift * 0.6, Q + lift), 0.1, 0.06, GOLD))
# Chariot (a drum behind the horses) and the standing figure with a laurel wreath (sceptre).
parts.append(cyl("chariot", 0, 1.1, Q + 0.4, 0.95, 1.1, GOLD, 24))
parts.append(cyl("peace_robe", 0, 1.0, Q + 1.4, 0.38, 1.4, GOLD, 16, r2=0.25))
parts.append(sphere("peace_head", (0, 1.0, Q + 3.05), 0.22, GOLD))
parts.append(cyl("sceptre", 0.45, 1.0, Q + 1.4, 0.04, 2.6, GOLD, 6))
for s in (-1, 1):
    parts.append(cyl("attendant", s * 2.6, 1.0, Q, 0.3, 1.9, GOLD, 12, r2=0.22))
    parts.append(sphere("attendant_head", (s * 2.6, 1.0, Q + 2.1), 0.18, GOLD))

# One object per material keeps draw calls low; flat stone, smooth columns already set.
by_mat = {}
for o in [o for o in bpy.data.objects if o.type == "MESH"]:
    by_mat.setdefault(o.data.materials[0].name, []).append(o)
for objs in by_mat.values():
    join(objs)

tris = sum(len(p.vertices) - 2 for o in bpy.data.objects if o.type == "MESH" for p in o.data.polygons)
lo = [min(v.co[i] for o in bpy.data.objects if o.type == "MESH" for v in o.data.vertices) for i in range(3)]
hi = [max(v.co[i] for o in bpy.data.objects if o.type == "MESH" for v in o.data.vertices) for i in range(3)]
bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", export_apply=True, export_yup=True)
print(f"arc-du-carrousel: {tris} tris, size {[round(h - l, 2) for l, h in zip(lo, hi)]} m -> {OUT}")
