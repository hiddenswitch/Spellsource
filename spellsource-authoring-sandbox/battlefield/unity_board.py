"""Reconstruct visible Unity sprites and actual box colliders in Blender. No player or network needed."""
import base64
import json
from math import dist
from pathlib import Path
import tempfile

BOARDS = Path(__file__).with_name("boards")
SIDES = ("friendly", "enemy")


def span(board):
    """Center-to-center distance along the longest occupied rank in 50 PPU source pixels."""
    pitch = board["height"] / (100 * board["camera"]["orthoSize"])
    return max((dist(row[0], row[-1]) / pitch for row in board["slots"].values() if len(row) > 1), default=0)


def profiles():
    """List actual physical screen sizes, device pixel ratios and measured spans, widest first."""
    rows = []
    for path in sorted(BOARDS.glob("*.json")):
        board = json.loads(path.read_text())
        rows.append(dict(name=path.stem, width=board["width"], height=board["height"], dpr=board["dpr"],
                         span=round(span(board), 2), counts=[len(row) for row in board["slots"].values()]))
    # Projected positions are rounded to a tenth of a screen pixel.
    # Treat subpixel differences as ties and use the widest source grid.
    def rank(row):
        board = read(row["name"])
        width = 100 * board["camera"]["orthoSize"] * row["width"] / row["height"]
        return (-round(row["span"]), -width)
    return sorted(rows, key=rank)


def read(snapshot):
    if snapshot == "widest":
        snapshot = profiles()[0]["name"]
    path = Path(snapshot)
    if path.suffix != ".json":
        path = BOARDS / (str(path) + ".json")
    return json.loads(path.read_text())


def hull(points):
    def cross(p, a, b):
        return (a[0]-p[0])*(b[1]-p[1]) - (a[1]-p[1])*(b[0]-p[0])
    def chain(points):
        out = []
        for pt in points:
            while len(out) >= 2 and cross(out[-2], out[-1], pt) <= 0:
                out.pop()
            out.append(pt)
        return out[:-1]
    points = sorted(set(points))
    return chain(points) + chain(reversed(points))


def footprints(board, width, height):
    """Flat reservations under the real minion and hero bases, including a 2 texel margin.
    Invert Unity's centered physical pixel grid into the shared painting, top-left origin.
    """
    w, h = board["width"], board["height"]
    pitch = round(h / (100 * board["camera"]["orthoSize"]))
    left, bottom = round((w-width*pitch)/2), round((h-height*pitch)/2)
    def point(x, y):
        return (round((x-left)/pitch), round(height-(y-bottom)/pitch))
    for side in SIDES:
        for role, centers, size in (("minions", board["slots"][side], (42,25)),
                                    ("hero", [board["anchors"][side + "_hero"]], (45,22))):
            if not centers:
                continue
            dx, dy = ((n/2+2)*pitch for n in size)
            yield side + "_" + role, hull(point(x+i*dx,y+j*dy)
                for x,y in centers for i,j in ((1,0),(0,1),(-1,0),(0,-1)))


def safe_areas(width=960, height=600):
    paths = {}
    for profile in profiles():
        if profile["counts"] != [7,7]:
            continue
        for name, points in footprints(read(profile["name"]), width, height):
            paths.setdefault(name, []).extend(points)
    return {key:hull(points) for key,points in paths.items()}


def _mesh(group, name, points, faces):
    import bpy
    from mathutils import Vector
    center = sum(points, Vector()) / len(points)
    data = bpy.data.meshes.new(name)
    data.from_pydata([p-center for p in points], [], faces)
    obj = bpy.data.objects.new(name, data)
    group.objects.link(obj)
    obj.location = center
    return obj


def _paint(obj, image, color, cache, *, extension="CLIP"):
    import bpy
    data = obj.data
    uv = data.uv_layers.new()
    for loop in data.loops:
        uv.data[loop.index].uv = ((0,0),(1,0),(1,1),(0,1))[loop.vertex_index]
    key = (image.name, color, extension)
    if key not in cache:
        mat = bpy.data.materials.new(image.name + " " + color)
        nodes = mat.node_tree.nodes
        nodes.clear()
        link = mat.node_tree.links.new
        tex = nodes.new("ShaderNodeTexImage")
        tex.image = image
        tex.interpolation = "Closest"
        tex.extension = extension
        mul = nodes.new("ShaderNodeMixRGB")
        mul.blend_type = "MULTIPLY"
        mul.inputs[0].default_value = 1
        rgb = [(c/255)**2.2 for c in bytes.fromhex(color)[:3]]
        mul.inputs[2].default_value = (*rgb, 1)
        link(tex.outputs["Color"], mul.inputs[1])
        light = nodes.new("ShaderNodeEmission")
        link(mul.outputs[0], light.inputs[0])
        mix = nodes.new("ShaderNodeMixShader")
        link(tex.outputs["Alpha"], mix.inputs[0])
        link(nodes.new("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[1])
        link(light.outputs[0], mix.inputs[2])
        link(mix.outputs[0], nodes.new("ShaderNodeOutputMaterial").inputs[0])
        cache[key] = mat
    data.materials.append(cache[key])


def _guides(board):
    import battlefield as api
    w, h = board["width"], board["height"]
    pitch = h / (100 * board["camera"]["orthoSize"])
    # Anchors and slots are measured. These initial editable guide sizes reserve
    # art and controls, independently of the actual wireframe physics targets.
    sizes = dict(hero=(45,22), hero_power=(19,19), weapon=(19,19), mana=(24,24), deck=(21,15),
                 graveyard=(17,26), hand=(78,38), end_turn=(24,24))
    for name in api.REGIONS:
        x, y, *extent = board["anchors"][name]
        role = name.split("_", 1)[1] if name != "end_turn" else name
        if role == "minion_lane":
            centers = board["slots"][name.split("_")[0]]
            if centers:
                x, y = [(min(axis)+max(axis))*.5 for axis in zip(*centers)]
            extent = [(max(a)-min(a) if a else 0)+n*pitch for a,n in
                      (([p[0] for p in centers],42), ([p[1] for p in centers],25))]
        elif not extent:
            extent = [n*pitch for n in sizes[role]]
        dx, dy = min(extent[0]/w,.99), min(extent[1]/h,.99)
        u, v = min(max(x/w, dx/2),1-dx/2), min(max(y/h, dy/2),1-dy/2)
        obj = api.marker(name,u,v,dx,dy)
        obj["unity_anchor_px"] = [float(x),float(y)]
        obj.show_name = True


def build(output, snapshot="widest", background=None):
    """Replace the current Blender scene with a Unity capture. Save all artwork packed."""
    import bpy
    import battlefield as api
    from mathutils import Vector, Matrix
    board = read(snapshot)
    geo = board["geometry"]
    w,h = board["width"],board["height"]
    def xyz(p):
        return Vector((p[0], p[2], p[1]))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.name = "Spellsource · Unity battlefield"
    scene["source_viewport"] = [w,h]
    scene["rank_span_px"] = span(board)
    scene["device_pixel_ratio"] = board["dpr"]
    camera = board["camera"]
    # Blender measures the long dimension, Unity the vertical half-extent.
    cam = api.camera(w,h,dimetric=True,span=2*camera["orthoSize"]*max(1,w/h))
    cam.matrix_world = Matrix([xyz(camera["right"]),xyz(camera["up"]),-xyz(camera["forward"])]).transposed().to_4x4()
    # Unity permits negative orthographic near planes. Blender clips them.
    # Retreat along the view ray only, preserving exact screen coordinates.
    cam["unity_position"] = xyz(camera["position"])
    cam.location = xyz(camera["position"]) - xyz(camera["forward"])*max(20,cam.data.ortho_scale*2)
    cam.name = "Unity · Game camera"
    bpy.context.view_layer.update()

    def group(name):
        coll = bpy.data.collections.new(name)
        scene.collection.children.link(coll)
        return coll
    art = group("Unity · Visible sprites")
    boxes = group("Unity · Collision boxes")
    floor = group("Design · Floor and scenery")
    reserve = group("Guides · Keep flat across screen sizes")
    _guides(board)
    images, cache = [], {}
    with tempfile.TemporaryDirectory() as scratch:
        for i, entry in enumerate(geo["art"]):
            path = Path(scratch) / f"sprite-{i}.png"
            path.write_bytes(base64.b64decode(entry["png"], validate=True))
            image = bpy.data.images.load(str(path))
            image.name = entry["name"] or f"Outline {i}"
            image.pack()
            image.filepath = "//textures/" + path.name
            images.append(image)
    for plane in geo["billboards"]:
        image = images[plane["art"]]
        name = plane["path"].replace("Local Battlefield/", "Friendly · ").replace("Opposing Battlefield/", "Enemy · ")
        name = name.replace("Card/Bury Mover/Character",image.name)
        obj = _mesh(art, name, [xyz(p) for p in plane["corners"]], [(0,1,2,3)])
        obj["unity_path"] = plane["path"]
        obj["sorting_order"] = plane["order"]
        obj["sorting_layer"] = plane.get("layer","Default")
        obj["sorting_layer_value"] = plane.get("layerValue",0)
        obj["sprite"] = image.name
        _paint(obj,image,plane["color"],cache)
        # These shader inputs are invisible when Unity composites its outlines.
        obj.hide_render = image.name == "Outline ReadWrite" or "/Outline for " in plane["path"]
        if obj.hide_render:
            obj.hide_set(True)
    for box in geo["boxes"]:
        obj = _mesh(boxes, "Hit · "+box["path"], [xyz(p) for p in box["corners"]],
                    [(0,3,2,1),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)])
        obj["unity_path"] = box["path"]
        obj.display_type = "WIRE"
        obj.color = (.98,.64,.15,1)
        obj.hide_render = True
        if box["path"] == "Floor":
            obj.hide_set(True)
    # Reference dimensions are screen-facing, like the gameplay art. Never
    # rescale Unity's transforms or apply the measure to stat icons or bases.
    scale = group("Scale · 170 cm / 60 px")
    scene["figure_height_cm"] = 170
    scene["figure_source_px"] = 60
    for side in SIDES:
        x,y = board["anchors"][side+"_hero"][:2]
        feet = api.on_floor(x/w, y/h)
        right, up = xyz(camera["right"])/50, xyz(camera["up"])/50
        outline = [(-20,0),(20,0),(20,60),(-20,60)]
        measure = _mesh(scale, "Standing adult · "+side, [feet+right*a+up*b for a,b in outline], [(0,1,2,3)])
        measure.display_type = "WIRE"
        measure.show_in_front = True
        measure.hide_render = True
        measure["height_cm"] = 170
        measure["sprite_px"] = [40,60]
        measure.color = (.2,.7,1,1)
    pitch = round(h / (100 * camera["orthoSize"]))
    view_w, view_h = w/pitch, h/pitch
    for name, points in safe_areas(view_w, view_h).items():
        obj = _mesh(reserve, "Reserve · " + name, [api.on_floor(x/view_w,1-y/view_h) for x,y in points],
                    [tuple(range(len(points)))])
        obj.display_type = "WIRE"
        obj.show_in_front = True
        obj.hide_render = True
    slab = _mesh(floor,"Board · Z = 0",[api.on_floor(x,y) for x,y in ((0,0),(1,0),(1,1),(0,1))],[(0,1,2,3)])
    slab.color = (.055,.047,.094,1)
    slab.display_type = "WIRE"
    slab.hide_render = True
    scene.world = bpy.data.worlds.new("Slate")
    scene.world.node_tree.nodes["Background"].inputs["Color"].default_value = (.054,.047,.099,1)
    if background:
        image = bpy.data.images.load(str(Path(background).resolve(strict=True)))
        image.pack()
        # Keep the actual gameplay plane at Z=0. Place only the image behind
        # the artwork along the orthographic view ray to preserve its framing.
        slab = _mesh(floor,"Reference · Board art",[api.on_floor(x,y) for x,y in ((0,0),(1,0),(1,1),(0,1))],[(0,1,2,3)])
        slab.location += xyz(camera["forward"])*1.8
        drawn_w, drawn_h = image.size[0]*pitch, image.size[1]*pitch
        left, bottom = round((w-drawn_w)/2), round((h-drawn_h)/2)
        mode = "REPEAT" if w > 3*drawn_w or h > 3*drawn_h else "MIRROR"
        _paint(slab, image, "FFFFFFFF", cache, extension=mode)
        for item in slab.data.uv_layers.active.data:
            u,v = item.uv
            item.uv = ((u*w-left)/drawn_w, (v*h-bottom)/drawn_h)
    # An orthographic overview is useful for seeing the billboard angle and collider depth.
    overview = cam.copy()
    overview.data = cam.data.copy()
    overview.name = "Overview · Inspect the ranks"
    scene.collection.objects.link(overview)
    center = api.on_floor(.5,.5)
    overview.location = center + Vector((1,-10,10))
    overview.rotation_euler = (center-overview.location).to_track_quat("-Z","Y").to_euler()
    overview.data.ortho_scale = max(12,cam.data.ortho_scale)
    scene.render.engine = "CYCLES"
    # Keep flat palette colors exact and full-resolution proofs below the
    # workspace image limit, even on the 2560 × 1440 profile.
    scene.render.dither_intensity = 0
    scene.cycles.samples = 1
    scene.cycles.use_denoising = False
    scene.cycles.transparent_max_bounces = 48
    scene.cycles.filter_width = .01
    scene.render.threads_mode, scene.render.threads = "FIXED", 2
    scene.view_settings.view_transform = "Standard"
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    for area in bpy.context.screen.areas:
        if area.type == "VIEW_3D":
            area.spaces.active.region_3d.view_perspective = "CAMERA"
            area.spaces.active.shading.color_type = "TEXTURE"
    scene.camera = cam
    bpy.context.view_layer.update()
    bpy.ops.wm.save_as_mainfile(filepath=str(output), compress=True)
    return Path(output)


def shot(blend, output, *, overview=False, collision=False, guides=True):
    """Open a saved capture without running scripts. Render a private shot, never save display changes."""
    import bpy
    bpy.ops.wm.open_mainfile(filepath=str(blend), load_ui=False, use_scripts=False)
    scene = bpy.context.scene
    if overview:
        scene.camera = bpy.data.objects["Overview · Inspect the ranks"]
    def flat(name, color):
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = (*color,1)
        nodes = mat.node_tree.nodes
        nodes.clear()
        light = nodes.new("ShaderNodeEmission")
        light.inputs[0].default_value = (*color,1)
        mat.node_tree.links.new(light.outputs[0], nodes.new("ShaderNodeOutputMaterial").inputs[0])
        return mat
    def outline(obj, color, radius):
        data = bpy.data.curves.new(obj.name, "CURVE")
        data.dimensions = "3D"
        data.bevel_depth = radius
        data.bevel_resolution = 0
        for edge in obj.data.edges:
            spline = data.splines.new("POLY")
            spline.points.add(1)
            for p,i in zip(spline.points, edge.vertices):
                p.co = (*(obj.matrix_world @ obj.data.vertices[i].co),1)
        wire = bpy.data.objects.new(obj.name, data)
        data.materials.append(color)
        scene.collection.objects.link(wire)
    if not scene.world:
        scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (.018,.014,.04)
    mint = flat("Friendly",(.26,1,.79))
    coral = flat("Enemy",(1,.29,.38))
    gold = flat("Collision",(1,.64,.14))
    # Unity sorts the champion in front of its platform and silhouette masks
    # behind the actor. Separate those layers along the original view ray only
    # for the proof, without changing the stored transforms.
    towards_camera = bpy.data.objects["Unity · Game camera"].matrix_world.to_3x3().col[2]
    for obj in bpy.data.collections["Unity · Visible sprites"].objects:
        if "Board art · " in obj["unity_path"] and not overview:
            order = obj["sorting_order"]
            obj.location += towards_camera*((.3 if order > 0 else -.05) + order*.0001)
        if "Character Pivot Point/Character" in obj["unity_path"] and not overview:
            obj.location += towards_camera*.25
        if obj["unity_path"].endswith("/Minion Edge"):
            obj.location -= towards_camera*.005
    if collision:
        for obj in list(bpy.data.collections["Unity · Collision boxes"].objects):
            if obj.get("unity_path") not in ("Floor", "Rightmost Summon"):
                outline(obj,gold,.007)
    if guides:
        for obj in list(bpy.data.collections["Guides · Keep flat across screen sizes"].objects):
            outline(obj, mint if "friendly" in obj.name else coral,.008)
    scene.render.filepath = str(output)
    bpy.ops.render.render(write_still=True)
    return Path(output)
