"""Render a converted landmark from the top, south and east to check its footprint and facing.

  /Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup \
    --python tools/models/landmarks/preview.py -- apps/web/public/landmarks/<id>.glb <out_prefix>

Writes <out_prefix>_top.png / _south.png / _east.png and prints the bounds plus x/y extents of
horizontal slices (to tell the main body from plinths and overhanging parts). Blender axes: the
"south" image looks from -Y, which is game +z (south) after the glTF export, so whatever faces
that camera faces south in the game at rotation 0.
"""

import sys

import bpy
from mathutils import Vector

src, out = sys.argv[sys.argv.index("--") + 1 :][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
pts = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
print("BOUNDS", tuple(round(v, 1) for v in lo), tuple(round(v, 1) for v in hi))
h = hi.z - lo.z
for f in (0.02, 0.1, 0.3, 0.5, 0.8):
    z = lo.z + f * h
    vs = [o.matrix_world @ v.co for o in objs for v in o.data.vertices if abs((o.matrix_world @ v.co).z - z) < h * 0.02]
    if vs:
        print(f"slice {f:.0%}: x {min(v.x for v in vs):.0f}..{max(v.x for v in vs):.0f}  y {min(v.y for v in vs):.0f}..{max(v.y for v in vs):.0f}")

sc = bpy.context.scene
sc.render.engine = "BLENDER_WORKBENCH"
sc.render.resolution_x, sc.render.resolution_y = 800, 600
sc.display.shading.color_type = "TEXTURE"
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
cam.data.clip_start, cam.data.clip_end = 0.1, 1e7
sc.collection.objects.link(cam)
sc.camera = cam
c = (lo + hi) / 2
d = max(hi - lo) * 1.6
for name, off in (("top", Vector((0, 0.001, d))), ("south", Vector((0, -d, d * 0.35))), ("east", Vector((d, 0, d * 0.35)))):
    cam.location = c + off
    cam.rotation_euler = (c - cam.location).to_track_quat("-Z", "Y").to_euler()
    sc.render.filepath = f"{out}_{name}.png"
    bpy.ops.render.render(write_still=True)
