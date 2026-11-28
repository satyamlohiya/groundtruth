"""Convert downloaded models into small web-ready GLB files. Runs inside Blender:

  /Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup --python tools/models/convert.py -- <in_dir> <out_dir>

- assets/incoming/cars/*.glb|gltf|fbx|zip  -> public/models/cars/<name>.glb
  Each car is scaled to ~4.4 m long, put on the ground, faced along +X (game forward),
  decimated to ~25k triangles and given 1024 px textures.
- assets/incoming/props/<kind>.glb (lamp, bench, bin, hydrant, shelter) -> public/models/props/<kind>.glb
  Real-world height, base at y = 0 on the prop's origin, oriented to match the procedural props
  in features/game/scene/props.tsx (lamp arm along +X, bench / shelter backs on -X, length along Z).
- assets/incoming/trees/<species>[-<variant>].glb (broad, pine, palm) -> public/models/trees/<name>.glb
  Unit height (the game scales each tree to its own height), origin at the foot of the trunk.
  Not decimated: decimation tears the alpha-textured leaf cards.
- assets/incoming/heli/helicopter.glb -> public/models/vehicles/helicopter.glb
  Three meshes: "body", "rotor_main" (origin at the hub, spins about Y) and "rotor_tail" (origin at
  its hub, spins about Z). Nose along +X, skids at y = 0, real size (metres).
- assets/incoming/boats/<kind>.glb (BOATS table) -> public/models/boats/<kind>.glb
  Real length, bow along +X (narrower end, or the table's turn), centred, waterline at y = 0
  (hull bottom at -draft). One mesh, decimated.
- assets/incoming/characters/*.fbx (Mixamo, "With Skin") and animations/*.fbx ("Without Skin")
  -> public/models/people/<name>.glb with every animation as a named clip (walk, run, idle, ...).
"""
import math
import os
import re
import sys
import zipfile
import tempfile

import bpy

argv = sys.argv[sys.argv.index("--") + 1 :]
IN, OUT = argv[0], argv[1]
# Optional 3rd argument: only convert inputs whose file name contains one of these comma-separated words
# ("people" = just the characters).
ONLY = [w for w in argv[2].split(",") if w] if len(argv) > 2 else []


def wanted(f):
    return not ONLY or any(w in f for w in ONLY)
CAR_LENGTH = 4.4
MAX_TRIS = 60000  # cars: detailed enough up close (the player's own car fills the screen)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_any(path):
    ext = os.path.splitext(path)[1].lower()
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path, automatic_bone_orientation=True)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=path)
    else:
        raise ValueError(f"unsupported {path}")


def unzip_if_needed(path):
    if not path.lower().endswith(".zip"):
        return path
    d = tempfile.mkdtemp()
    zipfile.ZipFile(path).extractall(d)
    for root, _, files in os.walk(d):
        for f in sorted(files):
            if os.path.splitext(f)[1].lower() in (".glb", ".gltf", ".fbx", ".obj"):
                return os.path.join(root, f)
    raise ValueError(f"no model in {path}")


def meshes():
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def bounds(objs):
    import mathutils

    lo = mathutils.Vector((1e9, 1e9, 1e9))
    hi = -lo
    for o in objs:
        for c in o.bound_box:
            w = o.matrix_world @ mathutils.Vector(c)
            lo = mathutils.Vector(map(min, lo, w))
            hi = mathutils.Vector(map(max, hi, w))
    return lo, hi


def tri_count():
    n = 0
    for o in meshes():
        o.data.calc_loop_triangles()
        n += len(o.data.loop_triangles)
    return n


def shrink_images(max_px=1024):
    for img in bpy.data.images:
        if img.size[0] > max_px or img.size[1] > max_px:
            s = max_px / max(img.size)
            img.scale(max(1, int(img.size[0] * s)), max(1, int(img.size[1] * s)))


def matte_materials(rough=0.78):
    """Mixamo's non-PBR materials come out glossy like latex: make cloth/skin/hair matte."""
    for m in bpy.data.materials:
        if not m.use_nodes:
            continue
        for n in m.node_tree.nodes:
            if n.type != "BSDF_PRINCIPLED":
                continue
            for name, val in (("Roughness", rough), ("Metallic", 0.0)):
                inp = n.inputs.get(name)
                if inp is None:
                    continue
                for link in list(inp.links):
                    m.node_tree.links.remove(link)
                inp.default_value = val
            spec = n.inputs.get("Specular IOR Level") or n.inputs.get("Specular")
            if spec is not None and not spec.is_linked:
                spec.default_value = 0.25


def decimate_to(max_tris):
    tris = tri_count()
    if tris > max_tris:
        ratio = max_tris / tris
        for o in meshes():
            m = o.modifiers.new("decimate", "DECIMATE")
            m.ratio = ratio
    return tris


def export(path, animations=False, images="JPEG"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        # Applies modifiers (decimate) but never the armature: skinning is kept.
        export_apply=True,
        export_animations=animations,
        # JPEG is small but has no alpha; "AUTO" keeps PNG (leaf cards need their cut-outs).
        export_image_format=images,
        export_yup=True,
    )


def join_all_meshes():
    """One object per car (hundreds of parts would be hundreds of draw calls); drop lights/cameras."""
    import re

    for o in list(bpy.context.scene.objects):
        if o.type in ("LIGHT", "CAMERA"):
            bpy.data.objects.remove(o, do_unlink=True)
        # Leftover helper objects in the author's scene (a stray "Icosphere", ground "Plane"...)
        # would wreck the scaling: default primitive names with few faces aren't part of the car.
        elif o.type == "MESH" and re.match(r"^(Icosphere|Sphere|Cube|Plane|Cylinder|Circle|Torus|Grid)(\.\d+)?$", o.name) and len(o.data.polygons) < 2000:
            bpy.data.objects.remove(o, do_unlink=True)
        # Baked contact-shadow planes under the model ("gt_shadow", "Shadow"...) would count as its size.
        elif o.type == "MESH" and o.data.materials and all(m and re.search(r"shadow", m.name, re.I) for m in o.data.materials):
            bpy.data.objects.remove(o, do_unlink=True)
    objs = meshes()
    if not objs:
        return
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    # Bake parent transforms into the meshes, then merge (materials stay separate primitives).
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(objs) > 1:
        bpy.ops.object.join()
    for o in list(bpy.context.scene.objects):
        if o.type == "EMPTY":
            bpy.data.objects.remove(o, do_unlink=True)


INTERIOR = re.compile(
    r"(^|[_ .:])(int|interior|dash|seat|leather|floor|carpet|speaker|stitch|display|screen|engine|belt|pedal|steer|gauge|door_light|bolt|rotor|calip|calliper|manufactu|suliao)",
    re.IGNORECASE,
)


def material_key(m):
    """Materials that look the same get one key: textured ones by image, plain ones by colour/finish."""
    if m is None or not m.use_nodes:
        return ("none",)
    bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    images = sorted(n.image.name for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image)
    if images:
        return ("tex", tuple(images))
    if bsdf is None:
        return ("other", m.name)
    def val(name, default=0.0):
        i = bsdf.inputs.get(name)
        return i.default_value if i is not None else default
    col = tuple(round(c * 5) / 5 for c in list(val("Base Color", (0.5, 0.5, 0.5, 1)))[:3])
    alpha = round(val("Alpha", 1.0), 1)
    emit = val("Emission Strength", 0.0)
    ecol = tuple(round(c * 4) / 4 for c in list(val("Emission Color", (0, 0, 0, 1)))[:3]) if emit > 0 else ()
    return ("flat", col, round(val("Roughness", 0.5) * 4) / 4, round(val("Metallic", 0.0)), alpha, ecol)


def flatten_small_textured(o, keep=3):
    """Small textured parts (badges, lights, grilles, plates) become flat average colours, so they can
    merge with similar materials; only the `keep` largest textured materials keep their image."""
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(o.data)
    area = {}
    for f in bm.faces:
        area[f.material_index] = area.get(f.material_index, 0.0) + f.calc_area()
    bm.free()
    textured = []
    for i, slot in enumerate(o.material_slots):
        m = slot.material
        if m and m.use_nodes and any(n.type == "TEX_IMAGE" and n.image for n in m.node_tree.nodes):
            textured.append((area.get(i, 0.0), i))
    textured.sort(reverse=True)
    for _, i in textured[keep:]:
        m = o.material_slots[i].material
        bsdf = next((x for x in m.node_tree.nodes if x.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue
        inp = bsdf.inputs["Base Color"]
        # Only the image that actually feeds Base Colour carries colour (normal / roughness /
        # occlusion maps don't): walk upstream from the input to find it.
        colour_img = None
        stack = [l.from_node for l in inp.links]
        seen = set()
        while stack:
            n = stack.pop()
            if n in seen:
                continue
            seen.add(n)
            if n.type == "TEX_IMAGE" and n.image:
                colour_img = n.image
                break
            for socket in n.inputs:
                stack.extend(l.from_node for l in socket.links)
        if colour_img is not None:
            img = colour_img.copy()
            try:
                img.scale(8, 8)
                px = list(img.pixels)
                n = len(px) // 4
                avg = [sum(px[c::4]) / n for c in range(3)]
            except Exception:
                avg = [0.5, 0.5, 0.5]
            bpy.data.images.remove(img)
            for link in list(inp.links):
                m.node_tree.links.remove(link)
            inp.default_value = (*avg, 1.0)
        # Drop every image (colour handled above; detail maps are invisible at game distance).
        for node in [x for x in m.node_tree.nodes if x.type == "TEX_IMAGE"]:
            m.node_tree.nodes.remove(node)


def bake_flat_to_vertex_colours(o):
    """All plain (untextured, opaque, non-glowing) materials -> two shared materials (plastic, metal)
    with the colour stored per vertex. Body paint stays separate so the game can recolour it."""
    import bmesh

    def info(m):
        if m is None or not m.use_nodes:
            return None
        if any(n.type == "TEX_IMAGE" and n.image for n in m.node_tree.nodes):
            return None
        if re.search(r"paint|carcolor|livery", m.name, re.IGNORECASE):
            return None
        b = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if b is None:
            return None
        def v(name, d):
            i = b.inputs.get(name)
            return i.default_value if i is not None and not i.is_linked else d
        ec = list(v("Emission Color", (0, 0, 0, 1)))[:3]
        glowing = v("Emission Strength", 0.0) * max(ec) > 0.02
        if v("Alpha", 1.0) < 0.98 or glowing or getattr(m, "blend_method", "OPAQUE") == "BLEND":
            return None
        c = list(v("Base Color", (0.5, 0.5, 0.5, 1)))[:3]
        return (c, v("Metallic", 0.0) > 0.5)

    infos = [info(sl.material) for sl in o.material_slots]
    print(f"  plain materials baked to vertex colours: {sum(1 for x in infos if x)} of {len(infos)}")
    if sum(1 for x in infos if x) < 2:
        return
    def shared(name, metal):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        b = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
        ca = nt.nodes.new("ShaderNodeVertexColor")
        ca.layer_name = "Col"
        nt.links.new(ca.outputs["Color"], b.inputs["Base Color"])
        b.inputs["Metallic"].default_value = 0.9 if metal else 0.0
        b.inputs["Roughness"].default_value = 0.25 if metal else 0.55
        o.data.materials.append(m)
        return len(o.data.materials) - 1
    i_plastic = shared("flat_plastic", False)
    i_metal = shared("flat_metal", True)
    if "Col" not in o.data.color_attributes:
        o.data.color_attributes.new(name="Col", type="FLOAT_COLOR", domain="CORNER")
    bm = bmesh.new()
    bm.from_mesh(o.data)
    layer = bm.loops.layers.float_color.get("Col") or bm.loops.layers.float_color.new("Col")
    for f in bm.faces:
        x = infos[f.material_index] if f.material_index < len(infos) else None
        col = (1.0, 1.0, 1.0, 1.0)
        if x:
            col = (*x[0], 1.0)
            f.material_index = i_metal if x[1] else i_plastic
        for l in f.loops:
            l[layer] = col
    bm.to_mesh(o.data)
    bm.free()
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.material_slot_remove_unused()


def strip_and_merge_materials():
    """Fewer draw calls: delete interior faces (invisible at game distance), merge look-alike materials."""
    import bmesh

    for o in meshes():
        flatten_small_textured(o)
        mats = [s.material for s in o.material_slots]
        drop = {i for i, m in enumerate(mats) if m is not None and INTERIOR.search(m.name) and "paint" not in m.name.lower()}
        # Merge identical-looking materials onto the first slot with that key.
        first = {}
        remap = {}
        for i, m in enumerate(mats):
            k = material_key(m)
            remap[i] = first.setdefault(k, i)
        bm = bmesh.new()
        bm.from_mesh(o.data)
        dead = [f for f in bm.faces if f.material_index in drop]
        # Some authors put wheels and chassis under an "Interior" material: only strip real interiors.
        if len(dead) > 0.3 * len(bm.faces):
            print(f"  kept 'interior' materials: {len(dead)} of {len(bm.faces)} faces is more than a cabin")
            dead, drop = [], set()
        bmesh.ops.delete(bm, geom=dead, context="FACES")
        for f in bm.faces:
            f.material_index = remap.get(f.material_index, f.material_index)
        bm.to_mesh(o.data)
        bm.free()
        bpy.context.view_layer.objects.active = o
        o.select_set(True)
        bpy.ops.object.material_slot_remove_unused()
        bake_flat_to_vertex_colours(o)
        print(f"  materials {len(mats)} -> {len(o.material_slots)} (dropped {len(drop)} interior)")


# Per-car turn (degrees about the vertical) when the model's front ends up facing -X instead of +X.
CAR_YAW = {}
yaw_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), "car_yaw.txt")
if os.path.exists(yaw_file):
    for line in open(yaw_file):
        parts = line.split()
        if len(parts) == 2 and not line.startswith("#"):
            CAR_YAW[parts[0]] = float(parts[1])


def convert_car(path):
    reset()
    import_any(unzip_if_needed(path))
    join_all_meshes()
    objs = meshes()
    lo, hi = bounds(objs)
    size = hi - lo
    # Longest horizontal axis is the car's length; rotate so it runs along X (Blender X = game +x).
    root = bpy.data.objects.new("car", None)
    bpy.context.scene.collection.objects.link(root)
    for o in bpy.context.scene.objects:
        if o.parent is None and o is not root:
            o.parent = root
    name0 = os.path.splitext(os.path.basename(path))[0].lower().replace(" ", "-")
    turn = 1.5708 if size.y > size.x else 0.0
    root.rotation_euler[2] = turn + math.radians(CAR_YAW.get(name0, 0.0))
    bpy.context.view_layer.update()
    lo, hi = bounds(objs)
    s = CAR_LENGTH / max(hi.x - lo.x, 1e-3)
    root.scale = (s, s, s)
    bpy.context.view_layer.update()
    lo, hi = bounds(objs)
    root.location = (-(lo.x + hi.x) / 2, -(lo.y + hi.y) / 2, -lo.z)
    strip_and_merge_materials()
    tris = tri_count()
    if tris > MAX_TRIS:
        ratio = MAX_TRIS / tris
        for o in objs:
            m = o.modifiers.new("decimate", "DECIMATE")
            m.ratio = ratio
    shrink_images(2048)
    name = os.path.splitext(os.path.basename(path))[0].lower().replace(" ", "-")
    export(os.path.join(OUT, "cars", f"{name}.glb"))
    print(f"car {name}: {tris} tris -> scale {s:.3f}")


def convert_people(char_dir, anim_dir):
    anims = sorted(f for f in os.listdir(anim_dir) if f.lower().endswith(".fbx")) if os.path.isdir(anim_dir) else []
    for c in sorted(os.listdir(char_dir)):
        if not c.lower().endswith(".fbx"):
            continue
        reset()
        import_any(os.path.join(char_dir, c))
        arm = next(o for o in bpy.context.scene.objects if o.type == "ARMATURE")
        # Some Mixamo characters name bones "mixamorig8:Hips" etc.; the animations use "mixamorig:".
        # Unify them, or the clips don't bind and the character stays in the T-pose.
        for bone in arm.data.bones:
            bone.name = re.sub(r"^mixamorig\d+:", "mixamorig:", bone.name)
        if arm.animation_data is None:
            arm.animation_data_create()
        # Each animation FBX brings its own armature + action: keep the action, drop the rest.
        for a in anims:
            before = set(bpy.data.actions)
            existing = set(bpy.context.scene.objects)
            import_any(os.path.join(anim_dir, a))
            new_actions = [x for x in bpy.data.actions if x not in before]
            for o in set(bpy.context.scene.objects) - existing:
                bpy.data.objects.remove(o, do_unlink=True)
            if not new_actions:
                continue
            act = new_actions[0]
            act.name = os.path.splitext(a)[0].lower().replace(" ", "-")
            act.use_fake_user = True
            track = arm.animation_data.nla_tracks.new()
            track.name = act.name
            track.strips.new(act.name, 1, act)
        # Crowds: ~9k triangles and 512 px textures are plenty at street distance.
        tris = decimate_to(9000)
        matte_materials()
        shrink_images(512)
        name = os.path.splitext(c)[0].lower().replace("_nonpbr", "").replace(" ", "-")
        export(os.path.join(OUT, "people", f"{name}.glb"), animations=True)
        print(f"person {name}: {tris} -> ~9000 tris, {len(anims)} animations")


# Per-landmark reduction for very heavy models: parts (object names containing a word) to drop,
# and decimate ratios per part, applied before merging. Parts not listed are kept as they are.
LANDMARK_PARTS = {
    # 2.4M triangles: invisible rivet heads go, the fine lacing is thinned hard, girders stay sharp.
    "eiffel-tower": {
        "drop": ("rivet heads",),
        "ratio": {
            "fine diagonal lacing": 0.07,
            "arch scrollwork": 0.12,
            "built-up lattice beams": 0.5,
            "railings and cornice": 0.3,
            "connection plates": 0.4,
            "double decorative arches": 0.5,
        },
    },
}


def reduce_parts(plan):
    for o in meshes():
        n = o.name.lower()
        if any(w in n for w in plan.get("drop", ())):
            bpy.data.objects.remove(o, do_unlink=True)
            continue
        ratio = next((r for w, r in plan.get("ratio", {}).items() if w in n), None)
        if ratio is None:
            continue
        bpy.context.view_layer.objects.active = o
        m = o.modifiers.new("decimate", "DECIMATE")
        m.ratio = ratio
        with bpy.context.temp_override(object=o, active_object=o):
            bpy.ops.object.modifier_apply(modifier=m.name)


def convert_landmark(path):
    """Big hand-made models (Eiffel Tower, Taj Mahal...): one mesh, centred, base on the ground.
    Orientation and real height are set per landmark in public/landmarks/landmarks.json."""
    reset()
    import_any(unzip_if_needed(path))
    name = os.path.splitext(os.path.basename(path))[0].lower().replace(" ", "-")
    plan = LANDMARK_PARTS.get(name)
    if plan:
        reduce_parts(plan)
    join_all_meshes()
    objs = meshes()
    lo, hi = bounds(objs)
    for o in objs:
        o.location.x -= (lo.x + hi.x) / 2
        o.location.y -= (lo.y + hi.y) / 2
        o.location.z -= lo.z
    bpy.context.view_layer.update()
    # Already reduced part by part: don't decimate the whole thing again.
    tris = tri_count() if plan else decimate_to(150000)
    shrink_images(2048)
    os.makedirs(os.path.join(os.path.dirname(OUT), "landmarks"), exist_ok=True)
    export(os.path.join(os.path.dirname(OUT), "landmarks", f"{name}.glb"))
    print(f"landmark {name}: {tris} tris, size {tuple(round(v, 1) for v in (hi - lo))} (model units)")


# kind: (height m, max triangles, long side along game z?, facing rule[, extra turn in degrees])
#   "arm+x": the top of the model (lamp head) points +X; origin at the foot of the pole.
#   "top-x": the top part (bench backrest) sits on -X.   "mid-x": the wall mass at mid height on -X.
PROPS = {
    "lamp": (8.0, 3000, False, "arm+x"),
    "bench": (0.85, 3000, True, "top-x"),
    "bin": (1.0, 2500, False, None),
    "hydrant": (0.8, 2500, False, None),
    # The wall-mass rule leaves this one backwards (its kerb bollards weigh more): turn it round.
    "shelter": (2.7, 6000, True, "mid-x", 180),
    # Parked two-wheelers: "long+x" lays the long side (wheel to wheel) along X.
    "bicycle": (1.05, 4000, False, "long+x"),
    # Rideable: seen up close, so far more detail than the street furniture.
    # The game expects bikes with the front towards -x (motorbike.tsx MODEL_YAW turns them round).
    "scooter": (1.15, 30000, False, "long+x", 180),
    "motorbike": (1.1, 40000, False, "long+x", 180),
    # More bikes (variants of the two kinds, picked per parked bike).
    "motorbike-2": (1.15, 40000, False, "long+x", 180),
    "motorbike-3": (1.1, 40000, False, "long+x", 180),
    "motorbike-4": (1.1, 40000, False, "long+x"),
    "scooter-2": (1.1, 30000, False, "long+x", 180),
    # Squares and parks.
    # Photo scans: one per square, so they can keep more detail.
    "statue": (4.2, 16000, False, None),
    "fountain": (3.4, 16000, False, None),
    "planter": (1.4, 3000, False, None),
    # Extra litter-bin designs (the game mixes them with "bin" so a street doesn't repeat one model).
    "bin-wood": (1.0, 2500, False, None),
    "bin-litter": (1.05, 2500, False, None),
    "bin-post": (1.0, 2500, False, None),
}


# Parts of a prop model to drop before measuring (object names containing these words).
PROP_DROP = {
    # The fountain comes with an underground well chamber and a 9 m paved disc around it.
    "fountain": ("well_building", "well_door", "well_step", "groundplate"),
    # The Honda NR750 sits on a 7 m showroom floor.
    "motorbike-2": ("floor_floor",),
}


def convert_prop(path):
    import mathutils

    name = os.path.splitext(os.path.basename(path))[0].lower()
    if name not in PROPS:
        print(f"prop {name}: unknown kind, skipped")
        return
    height, max_tris, long_z, facing, *extra = PROPS[name]
    reset()
    import_any(unzip_if_needed(path))
    for o in [o for o in meshes() if any(w in o.name.lower() for w in PROP_DROP.get(name, ()))]:
        bpy.data.objects.remove(o, do_unlink=True)
    join_all_meshes()
    o = meshes()[0]
    me = o.data

    def pts():
        return [v.co.copy() for v in me.vertices]

    def bb(ps):
        lo = mathutils.Vector((min(p.x for p in ps), min(p.y for p in ps), min(p.z for p in ps)))
        hi = mathutils.Vector((max(p.x for p in ps), max(p.y for p in ps), max(p.z for p in ps)))
        return lo, hi

    def transform(m):
        me.transform(m)
        me.update()

    lo, hi = bb(pts())
    # Long side along game z (= Blender -Y): turn 90 degrees when it runs along X.
    if long_z and (hi.x - lo.x) > (hi.y - lo.y):
        transform(mathutils.Matrix.Rotation(math.pi / 2, 4, "Z"))
    if facing == "long+x" and (hi.y - lo.y) > (hi.x - lo.x):
        transform(mathutils.Matrix.Rotation(math.pi / 2, 4, "Z"))
    ps = pts()
    lo, hi = bb(ps)
    h = hi.z - lo.z
    foot = [p for p in ps if p.z < lo.z + 0.05 * h] or ps
    flo, fhi = bb(foot)
    base = (flo + fhi) / 2 if facing == "arm+x" else (lo + hi) / 2
    transform(mathutils.Matrix.Translation((-base.x, -base.y, -lo.z)))
    ps = pts()
    if facing == "arm+x":
        top = [p for p in ps if p.z > 0.85 * h]
        c = sum(top, mathutils.Vector()) / len(top)
        transform(mathutils.Matrix.Rotation(-math.atan2(c.y, c.x), 4, "Z"))
    elif facing in ("top-x", "mid-x"):
        band = [p for p in ps if p.z > 0.6 * h] if facing == "top-x" else [p for p in ps if 0.3 * h < p.z < 0.75 * h]
        c = sum(band, mathutils.Vector()) / max(len(band), 1)
        if c.x > 0:
            transform(mathutils.Matrix.Rotation(math.pi, 4, "Z"))
    if extra:
        transform(mathutils.Matrix.Rotation(math.radians(extra[0]), 4, "Z"))
    s = height / max(h, 1e-6)
    transform(mathutils.Matrix.Scale(s, 4))
    tris = decimate_to(max_tris)
    shrink_images(1024 if name.startswith(("motorbike", "scooter")) else 512)
    export(os.path.join(OUT, "props", f"{name}.glb"))
    lo, hi = bb(pts())
    print(f"prop {name}: {tris} tris, size {tuple(round(v, 2) for v in (hi - lo))} m")


# Boats: name -> (length m, draft m, max triangles, texture px, extra turn degrees or None = auto bow).
BOATS = {
    "speedboat": (8.2, 0.35, 16000, 1024, None),
    "motoryacht": (13.0, 0.8, 12000, 1024, None),
    "sailboat": (11.0, 1.4, 10000, 1024, None),
    "yacht": (42.0, 2.0, 20000, 1024, None),
    "ferry": (34.0, 1.3, 10000, 1024, None),
    "barge": (75.0, 2.0, 14000, 1024, None),
    "cargo": (135.0, 6.5, 24000, 1024, None),
    "cruise": (230.0, 7.0, 30000, 2048, None),
}


def convert_boat(path):
    import mathutils

    name = os.path.splitext(os.path.basename(path))[0].lower()
    if name not in BOATS:
        print(f"boat {name}: not in BOATS, skipped")
        return
    length, draft, max_tris, px, turn = BOATS[name]
    reset()
    import_any(unzip_if_needed(path))
    bpy.context.scene.frame_set(0)
    join_all_meshes()
    o = meshes()[0]
    me = o.data

    def transform(m):
        me.transform(m)
        me.update()

    def bb():
        xs = [v.co.x for v in me.vertices]
        ys = [v.co.y for v in me.vertices]
        zs = [v.co.z for v in me.vertices]
        return mathutils.Vector((min(xs), min(ys), min(zs))), mathutils.Vector((max(xs), max(ys), max(zs)))

    lo, hi = bb()
    # Length along X (Blender X = game +x; Blender Z is up).
    if (hi.y - lo.y) > (hi.x - lo.x):
        transform(mathutils.Matrix.Rotation(math.pi / 2, 4, "Z"))
    lo, hi = bb()
    c = (lo + hi) / 2
    transform(mathutils.Matrix.Translation((-c.x, -c.y, -lo.z)))
    lo, hi = bb()
    L = hi.x - lo.x
    if turn is None:
        # Bow = the end whose hull is narrower in the lower third (sterns are wide and flat).
        h = hi.z - lo.z

        def width(sign):
            ys = [v.co.y for v in me.vertices if sign * v.co.x > L * 0.42 and v.co.z < lo.z + h * 0.35]
            return (max(ys) - min(ys)) if ys else 0.0

        if width(1) > width(-1):
            transform(mathutils.Matrix.Rotation(math.pi, 4, "Z"))
    elif turn:
        transform(mathutils.Matrix.Rotation(math.radians(turn), 4, "Z"))
    s = length / L
    transform(mathutils.Matrix.Scale(s, 4))
    transform(mathutils.Matrix.Translation((0, 0, -draft)))
    tris = decimate_to(max_tris)
    shrink_images(px)
    export(os.path.join(OUT, "boats", f"{name}.glb"))
    lo, hi = bb()
    print(f"boat {name}: {tris} tris, size {tuple(round(v, 1) for v in (hi - lo))} m")


def convert_heli(path):
    """Helicopter: keep the rotors as separate meshes (the game spins them), drop anything else
    (pilot figures, skeletons), nose to +X, skids on the ground."""
    import mathutils

    reset()
    import_any(unzip_if_needed(path))
    bpy.context.scene.frame_set(0)
    for o in list(bpy.context.scene.objects):
        o.animation_data_clear()

    def under(o, word):
        p = o
        while p is not None:
            if word in p.name.lower():
                return True
            p = p.parent
        return False

    keep = [o for o in meshes() if under(o, "ec135")]
    for o in list(bpy.context.scene.objects):
        if o.type in ("MESH", "ARMATURE", "LIGHT", "CAMERA") and o not in keep:
            bpy.data.objects.remove(o, do_unlink=True)
    groups = {"rotor_tail": [], "rotor_main": [], "body": []}
    for o in keep:
        # The rotor head ("3DGeom-1") turns with the blades.
        main = under(o, "dummy_rotor") or under(o, "3dgeom-1_")
        groups["rotor_tail" if under(o, "dummy_rotorarr") else "rotor_main" if main else "body"].append(o)
    # Bake world transforms into each mesh, then join per group.
    for o in keep:
        me = o.data.copy()
        me.transform(o.matrix_world)
        o.data = me
        o.parent = None
        o.matrix_world = mathutils.Matrix.Identity(4)
    for o in list(bpy.context.scene.objects):
        if o.type == "EMPTY":
            bpy.data.objects.remove(o, do_unlink=True)
    objs = {}
    for name, os_ in groups.items():
        if not os_:
            raise ValueError(f"no {name} meshes")
        bpy.ops.object.select_all(action="DESELECT")
        for o in os_:
            o.select_set(True)
        bpy.context.view_layer.objects.active = os_[0]
        if len(os_) > 1:
            bpy.ops.object.join()
        o = bpy.context.view_layer.objects.active
        o.name = name
        objs[name] = o

    def bbox(o):
        ps = [v.co for v in o.data.vertices]
        lo = mathutils.Vector((min(p.x for p in ps), min(p.y for p in ps), min(p.z for p in ps)))
        hi = mathutils.Vector((max(p.x for p in ps), max(p.y for p in ps), max(p.z for p in ps)))
        return lo, hi

    def each(m):
        for o in objs.values():
            o.data.transform(m)
            o.data.update()

    # Up: Blender Z. Tail rotor towards -X (nose +X).
    blo, bhi = bbox(objs["body"])
    tlo, thi = bbox(objs["rotor_tail"])
    bc = (blo + bhi) / 2
    tc = (tlo + thi) / 2
    each(mathutils.Matrix.Rotation(math.pi - math.atan2(tc.y - bc.y, tc.x - bc.x), 4, "Z"))
    # Already in metres (the pilot figure that came with it is 1.88 m tall): no rescale.
    # Skids on the ground, fuselage centred.
    blo, bhi = bbox(objs["body"])
    each(mathutils.Matrix.Translation((-(blo.x + bhi.x) / 2, -(blo.y + bhi.y) / 2, -blo.z)))
    # Rotor origins at their hubs (centre of their bounding boxes).
    for name in ("rotor_main", "rotor_tail"):
        o = objs[name]
        lo, hi = bbox(o)
        c = (lo + hi) / 2
        o.data.transform(mathutils.Matrix.Translation(-c))
        o.location = c
    tris = decimate_to(40000)
    shrink_images(1024)
    export(os.path.join(OUT, "vehicles", "helicopter.glb"))
    lo, hi = bbox(objs["body"])
    print(f"helicopter: {tris} tris, body {tuple(round(v, 2) for v in (hi - lo))} m, "
          f"main hub {tuple(round(v, 2) for v in objs['rotor_main'].location)}, tail hub {tuple(round(v, 2) for v in objs['rotor_tail'].location)}")


def colour_maps_only():
    """Drop every texture that doesn't feed Base Color / Alpha (normal, roughness, AO maps)."""
    for m in bpy.data.materials:
        if not m.use_nodes:
            continue
        bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue
        keep, stack = set(), [l.from_node for name in ("Base Color", "Alpha") for l in bsdf.inputs[name].links]
        while stack:
            n = stack.pop()
            if n in keep:
                continue
            keep.add(n)
            for socket in n.inputs:
                stack.extend(l.from_node for l in socket.links)
        for n in [n for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n not in keep]:
            m.node_tree.nodes.remove(n)


def convert_tree(path):
    import mathutils

    name = os.path.splitext(os.path.basename(path))[0].lower()
    reset()
    import_any(unzip_if_needed(path))
    join_all_meshes()
    o = meshes()[0]
    me = o.data
    zs = [v.co.z for v in me.vertices]
    lo, hi = min(zs), max(zs)
    h = hi - lo
    # Origin at the trunk: centre of the lowest 3 % of the vertices (crowns are rarely centred on it).
    foot = [v.co for v in me.vertices if v.co.z < lo + 0.03 * h]
    cx = sum(p.x for p in foot) / len(foot)
    cy = sum(p.y for p in foot) / len(foot)
    me.transform(mathutils.Matrix.Translation((-cx, -cy, -lo)))
    me.transform(mathutils.Matrix.Scale(1 / max(h, 1e-6), 4))
    me.update()
    colour_maps_only()
    shrink_images(1024)
    tris = tri_count()
    export(os.path.join(OUT, "trees", f"{name}.glb"), images="AUTO")
    xs = [v.co.x for v in me.vertices]
    ys = [v.co.y for v in me.vertices]
    print(f"tree {name}: {tris} tris, crown width {max(max(xs) - min(xs), max(ys) - min(ys)):.2f} x height"
          + ("  (heavy: thousands of trees are drawn)" if tris > 8000 else ""))


trees_dir = os.path.join(IN, "trees")
for f in sorted(os.listdir(trees_dir)) if os.path.isdir(trees_dir) else []:
    if os.path.splitext(f)[1].lower() in (".glb", ".gltf", ".fbx", ".obj", ".zip") and wanted(f):
        try:
            convert_tree(os.path.join(trees_dir, f))
        except Exception as e:
            print(f"tree {f} failed: {e}")

props_dir = os.path.join(IN, "props")
for f in sorted(os.listdir(props_dir)) if os.path.isdir(props_dir) else []:
    if os.path.splitext(f)[1].lower() in (".glb", ".gltf", ".fbx", ".obj", ".zip") and wanted(f):
        try:
            convert_prop(os.path.join(props_dir, f))
        except Exception as e:
            print(f"prop {f} failed: {e}")

boats_dir = os.path.join(IN, "boats")
for f in sorted(os.listdir(boats_dir)) if os.path.isdir(boats_dir) else []:
    if os.path.splitext(f)[1].lower() in (".glb", ".gltf", ".fbx", ".obj", ".zip") and wanted(f):
        try:
            convert_boat(os.path.join(boats_dir, f))
        except Exception as e:
            print(f"boat {f} failed: {e}")

heli_dir = os.path.join(IN, "heli")
for f in sorted(os.listdir(heli_dir)) if os.path.isdir(heli_dir) else []:
    if os.path.splitext(f)[1].lower() in (".glb", ".gltf", ".fbx", ".obj", ".zip") and wanted(f):
        try:
            convert_heli(os.path.join(heli_dir, f))
        except Exception as e:
            print(f"helicopter {f} failed: {e}")

landmarks = os.path.join(IN, "landmarks")
for f in sorted(os.listdir(landmarks)) if os.path.isdir(landmarks) else []:
    if os.path.splitext(f)[1].lower() in (".glb", ".gltf", ".fbx", ".obj", ".zip") and wanted(f):
        try:
            convert_landmark(os.path.join(landmarks, f))
        except Exception as e:
            print(f"landmark {f} failed: {e}")

cars = os.path.join(IN, "cars")
for f in sorted(os.listdir(cars)) if os.path.isdir(cars) else []:
    if os.path.splitext(f)[1].lower() in (".glb", ".gltf", ".fbx", ".obj", ".zip") and wanted(f):
        try:
            convert_car(os.path.join(cars, f))
        except Exception as e:  # keep going with the others
            print(f"car {f} failed: {e}")
# `people` as the filter converts only the characters (+ their animations).
if not ONLY or "people" in ONLY:
    convert_people(os.path.join(IN, "characters"), os.path.join(IN, "animations"))
