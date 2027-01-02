"""Cycles passes and three-tone compositor for Krea 2 illustration references.

Matches the colored blockouts in datasets-spellsource/pipeline/dimetric_3d.
Keep the authored camera and derive the game regions in this same render.
"""
import hashlib
import json
import math
from pathlib import Path
import sys
import tempfile

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector
import numpy as np
import OpenEXR
from PIL import Image

from battlefield import REGIONS


def project(scene, name):
    obj = scene.objects.get(name)
    if not obj or not obj.hide_render or obj.type not in {"MESH", "EMPTY"}:
        raise ValueError(f"Missing hidden guide mesh or Empty for {name}")
    camera = scene.camera
    def view(point):
        p = world_to_camera_view(scene, camera, point)
        if not camera.data.clip_start <= p.z <= camera.data.clip_end:
            raise ValueError(f"{name} is outside the camera clipping range")
        return p
    if obj.type == "MESH":
        points = [view(obj.matrix_world @ v.co) for v in obj.data.vertices]
        left, right = min(p.x for p in points), max(p.x for p in points)
        bottom, top = min(p.y for p in points), max(p.y for p in points)
        x, y, w, h = (left+right)/2, (bottom+top)/2, right-left, top-bottom
    else:
        center = view(obj.matrix_world.translation)
        x, y, w, h = center.x, center.y, obj["width"], obj["height"]
    scale = obj.get("scaleMultiplier", 1)
    if not (.125 <= scale <= 4 and 0 < w <= 1 and 0 < h <= 1 and
            w/2-1e-6 <= x <= 1-w/2+1e-6 and h/2-1e-6 <= y <= 1-h/2+1e-6):
        raise ValueError(f"Move {name} fully inside the camera or check its size")
    return dict(name=name, x=round(x, 7), y=round(y, 7), width=round(w, 7),
                height=round(h, 7), scale=scale)


def passes(scene, output):
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 1
    scene.cycles.max_bounces = 0
    scene.cycles.use_denoising = False
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.seed = 0
    scene.render.filter_size = scene.cycles.filter_width = .01
    scene.render.threads_mode = "FIXED"
    scene.render.threads = 2
    scene.render.use_border = scene.render.use_compositing = scene.render.use_sequencer = False
    scene.render.film_transparent = True
    scene.render.image_settings.media_type = "MULTI_LAYER_IMAGE"
    scene.render.image_settings.file_format = "OPEN_EXR_MULTILAYER"
    scene.render.image_settings.color_depth = "32"
    scene.render.image_settings.exr_codec = "ZIP"
    layer = bpy.context.view_layer
    layer.use_pass_normal = layer.use_pass_diffuse_color = layer.use_pass_z = layer.use_pass_object_index = True
    layer.material_override = None
    for other in scene.view_layers:
        other.use = other == layer
    objects = [o for o in scene.objects if o.type == "MESH" and not o.hide_render]
    if not objects:
        raise ValueError("Add the slab and perimeter geometry before rendering")
    for i, obj in enumerate(objects, 1):
        obj.pass_index = i
        # One flat local albedo per primitive. Preserve linked instances.
        src = obj.active_material
        bsdf = src.node_tree.nodes.get("Principled BSDF") if src and src.node_tree else None
        color = (bsdf.inputs["Base Color"].default_value if bsdf else
                 src.diffuse_color if src else obj.color)
        mat = bpy.data.materials.new("Sketch")
        tree = mat.node_tree
        tree.nodes.clear()
        diffuse = tree.nodes.new("ShaderNodeBsdfDiffuse")
        diffuse.inputs["Color"].default_value = color
        tree.links.new(diffuse.outputs[0], tree.nodes.new("ShaderNodeOutputMaterial").inputs[0])
        if not obj.material_slots:
            obj.data.materials.append(None)
        for slot in obj.material_slots:
            slot.link, slot.material = "OBJECT", mat
    scene.render.filepath = str(output)
    bpy.ops.render.render(write_still=True)
    exr = OpenEXR.File(str(output), separate_channels=True)
    return {key[len(layer.name)+1:]: c.pixels for part in exr.parts for key, c in part.channels.items()
            if key.startswith(layer.name + ".") and ".Combined." not in key}


def shade(data, camera):
    ids = data["Object Index.X"]
    depth = data["Depth.Z"]
    valid = ids > 0
    if not valid.any():
        raise ValueError("The camera sees no geometry")
    near, far = depth[valid].min(), depth[valid].max()
    z = np.where(valid, (depth-near)/max(1e-5, far-near), 1)
    normal = np.stack([data["Normal."+k] for k in "XYZ"], axis=2)
    linear = np.stack([data["Diffuse Color."+k] for k in "RGB"], axis=2).clip(0, 1)
    color = np.where(linear < .0031308, 12.92*linear, 1.055*linear**(1/2.4)-.055)
    light = camera.matrix_world.to_3x3() @ Vector((-.46, .54, .70)).normalized()
    intensity = normal @ np.asarray(light, dtype=np.float32)
    out = color * .94
    bright = intensity >= .56
    out[bright] = color[bright]*1.08 + .025
    dark = intensity < .16
    out[dark] = color[dark]*(.70, .72, .79)
    out[~valid] = (.11, .12, .16)
    silhouette = np.zeros_like(valid)
    crease = np.zeros_like(valid)
    for a, b in ((np.s_[:, :-1], np.s_[:, 1:]), (np.s_[:-1, :], np.s_[1:, :])):
        dz = np.abs(z[a] - z[b])
        dn = 1 - np.einsum("ijk,ijk->ij", normal[a], normal[b])
        dc = np.max(np.abs(color[a] - color[b]), axis=2)
        edge = ((ids[a] != ids[b]) & ((dz > .0015) | (dn > .04) | (dc > .03))) | (dz > .045)
        silhouette[a] |= edge & (z[a] <= z[b]) & valid[a]
        silhouette[b] |= edge & (z[b] < z[a]) & valid[b]
        crease[a] |= ~edge & valid[a] & valid[b] & (dn > .12)
    ink = np.array([.08, .08, .13], dtype=np.float32)
    for mask, amount in ((crease & ~silhouette, .46), (silhouette, .76)):
        out[mask] = out[mask]*(1-amount) + ink*amount
    return Image.fromarray(np.rint(out.clip(0, 1)*255).astype(np.uint8))


def main(path):
    bpy.ops.wm.open_mainfile(filepath=str(path), load_ui=False, use_scripts=False)
    scene = bpy.context.scene
    # Never bake a snapshot's actors, reference art or guides into a new board.
    if "source_viewport" in scene:
        for obj in scene.objects:
            if "unity_path" in obj or obj.name == "Reference · Board art":
                obj.hide_render = True
        scene.objects["Board · Z = 0"].hide_render = False
    camera = scene.camera
    if not camera or camera.data.type != "ORTHO":
        raise ValueError("Choose an active orthographic camera")
    scene.render.resolution_percentage = 100
    w, h = scene.render.resolution_x, scene.render.resolution_y
    if (any(n % 16 or not 256 <= n <= 3840 for n in (w, h)) or w * h > 3840 * 2400
            or scene.render.pixel_aspect_x != scene.render.pixel_aspect_y):
        raise ValueError("Use square pixels, 16-aligned dimensions from 256 through 3840 and up to 9,216,000 pixels")
    bpy.context.view_layer.update()
    axis = camera.matrix_world.to_3x3().col[2].normalized()
    dimetric = abs(axis.z-.5) < .001 and abs(abs(axis.x)-abs(axis.y)) < .001
    if not dimetric and not math.cos(math.radians(35.01)) <= axis.z <= 1:
        raise ValueError("Use a 2:1 dimetric camera or a top-down camera tilted by at most 35 degrees")
    layout = dict(version=1, width=w//4, height=h//4, camera="dimetric" if dimetric else "top_down",
                  regions=[project(scene, name) for name in REGIONS])
    with tempfile.TemporaryDirectory() as scratch:
        image = shade(passes(scene, Path(scratch)/"passes.exr"), camera)
    sketch = path.with_name("colored_sketch.png")
    image.save(sketch)
    layout["sketchSha256"] = hashlib.sha256(sketch.read_bytes()).hexdigest()
    path.with_name("layout.json").write_text(json.dumps(layout, indent=2)+"\n")
    print(f"Saved {sketch} at {w}x{h} and projected {len(REGIONS)} regions")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
