"""Editable battlefield scenes and one-shot MCP sessions in the art workspace."""
import asyncio
import json
from pathlib import Path
import shutil
import subprocess
import sys
from math import radians

TOOLS = Path(__file__).resolve().parent
REGIONS = tuple(f"{side}_{part}" for side in ("friendly", "enemy") for part in
                ("hero", "minion_lane", "hero_power", "weapon", "graveyard", "deck", "hand", "mana")) + ("end_turn",)


def init(directory):
    """Start in a new directory. Running the starter again redraws its own .blend."""
    folder = Path(directory).resolve()
    if not folder.is_relative_to("/workspace/artifacts"):
        raise ValueError("Choose an artifact directory")
    folder.mkdir(parents=True, exist_ok=False)
    for name in ("courtyard.py", "layout.luau"):
        shutil.copyfile(TOOLS / name, folder / name)
    return folder


def camera(width=2048, height=1152, *, dimetric=False, span=20, tilt=28):
    """Create an orthographic view of the Z=0 slab, centered at the world origin."""
    import bpy
    from mathutils import Vector
    scene = bpy.context.scene
    scene.render.resolution_x, scene.render.resolution_y = width, height
    scene.render.resolution_percentage = 100
    cam = bpy.data.objects.new("BoardCamera", bpy.data.cameras.new("BoardCamera"))
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = span
    cam.rotation_euler = (radians(60 if dimetric else tilt), 0, radians(45 if dimetric else 0))
    cam.location = cam.rotation_euler.to_matrix() @ Vector((0, 0, span * 2))
    scene.collection.objects.link(cam)
    scene.camera = cam
    bpy.context.view_layer.update()
    return cam


def on_floor(x, y):
    """Back-project a normalized bottom-left camera point to the flat combat surface."""
    import bpy
    scene = bpy.context.scene
    cam = scene.camera
    points = [cam.matrix_world @ p for p in cam.data.view_frame(scene=scene)]
    p = points[2].lerp(points[1], x).lerp(points[3].lerp(points[0], x), y)
    ray = cam.matrix_world.to_3x3().col[2]
    return p - ray * (p.z / ray.z)


def marker(name, x, y, width, height, scale=1):
    """A non-rendered, editable planar rectangle with actual world-space corners."""
    import bpy
    if name not in REGIONS or name in bpy.data.objects:
        raise ValueError(f"Unknown or duplicate region {name}")
    group = bpy.data.collections.get("GameplayAnchors")
    if group is None:
        group = bpy.data.collections.new("GameplayAnchors")
        bpy.context.scene.collection.children.link(group)
    center = on_floor(x, y)
    data = bpy.data.meshes.new(name)
    data.from_pydata([on_floor(x + dx*width/2, y + dy*height/2) - center
                      for dx, dy in ((-1, -1), (1, -1), (1, 1), (-1, 1))], [], [(0, 1, 2, 3)])
    obj = bpy.data.objects.new(name, data)
    group.objects.link(obj)
    obj.location = center
    obj.hide_render = True
    obj.display_type = "WIRE"
    obj["scaleMultiplier"] = scale
    return obj


def render(blend):
    """Render in a fresh process so temporary materials never change the editable scene."""
    path = Path(blend).resolve(strict=True)
    if path.suffix != ".blend" or not path.is_relative_to("/workspace/artifacts"):
        raise ValueError("Choose a .blend under /workspace/artifacts")
    subprocess.run([sys.executable, "-I", str(TOOLS / "colored_sketch.py"), str(path)], check=True)
    return json.loads(path.with_name("layout.json").read_text())


def mcp(blend=None, *calls):
    """Use one private Blender Lab stdio session. No calls lists the available tools."""
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    async def session():
        args = ["--blend", str(blend)] if blend else []
        params = StdioServerParameters(command="/usr/local/bin/blender-mcp-bridge", args=args)
        async with stdio_client(params) as streams, ClientSession(*streams) as client:
            await client.initialize()
            if not calls:
                return [tool.name for tool in (await client.list_tools()).tools]
            results = []
            for name, arguments in calls:
                result = await client.call_tool(name, arguments)
                if result.isError:
                    raise RuntimeError(str(result.content)[:1000])
                results.append(result.structuredContent or [part.text for part in result.content if part.type == "text"])
            return results
    return asyncio.run(session())


def retouch(manifest, art, destination):
    """Bind a reviewed, opaque native painting to the original projected layout."""
    from hashlib import sha256
    from PIL import Image
    original, png, out = [Path(p).resolve() for p in (manifest, art, destination)]
    if not all(p.is_relative_to("/workspace/artifacts") for p in (original,png,out)):
        raise ValueError("Use paths in /workspace/artifacts")
    if out.suffix != ".json" or png.suffix != ".png" or out.exists():
        raise ValueError("Choose a fresh .json destination and a .png painting")
    doc = json.loads(original.read_text())
    if png == Path(doc["artPath"]).resolve():
        raise ValueError("Keep the original painting and work on a new file")
    with Image.open(png) as image:
        if (image.format != "PNG" or image.size != (doc["layout"]["width"],doc["layout"]["height"])
            or image.convert("RGBA").getchannel("A").getextrema() != (255,255) or getattr(image,"n_frames",1) != 1):
            raise ValueError("The board must remain the original size and opaque. Separate overlays may be transparent.")
    doc.update(artPath=str(png), artSha256=sha256(png.read_bytes()).hexdigest())
    with out.open("x") as handle:
        json.dump(doc,handle,separators=(",",":"))
    return str(out)


def scale_guide(snapshot="widest", canvas=(960,600), *, person_px=60, height_cm=170):
    """A standing figure in source pixels, physical display pixels and native background pixels.

    Use for vertical billboard extents. Ground distances need floor projection.
    Changing the artwork canvas never changes the game actor's scale.
    """
    from unity_board import read
    board = read(snapshot)
    w,h = board["width"], board["height"]
    if min(person_px, height_cm, *canvas) <= 0:
        raise ValueError("Expected positive figure and canvas dimensions")
    pitch = round(h / (100 * board["camera"]["orthoSize"]))
    left = -round((w - canvas[0]*pitch)/2) / pitch
    top = canvas[1] + (round((h - canvas[1]*pitch)/2) - h) / pitch
    return dict(person_cm=height_cm, source_px=person_px, physical_px=person_px*pitch,
                native_px=person_px, native_px_per_cm=person_px/height_cm,
                native_seat_width=40, sprite_pitch=pitch, background_pitch=pitch,
                visible_native=(left, top, left+w/pitch, top+h/pitch))


def unity_views():
    """Available Unity fixture JSON files, starting with the greatest measured rank span."""
    from unity_board import profiles
    return profiles()


def from_unity(directory, *, snapshot="widest", background=None):
    """Create an editable Unity board with packed sprite art, wire hit boxes and hidden anchors.
    Pass an installed view name or your own JSON export, plus an optional PNG board.
    """
    import unity_board
    folder = Path(directory).resolve()
    if not folder.is_relative_to("/workspace/artifacts"):
        raise ValueError("Choose an artifact directory")
    folder.mkdir(parents=True, exist_ok=False)
    return unity_board.build(folder / "board.blend", snapshot, background)


def shot(blend, *, overview=False, collision=False, guides=True):
    """Render a private Blender proof. The saved file and its hidden guide settings stay unchanged."""
    import unity_board
    path = Path(blend).resolve(strict=True)
    if path.suffix != ".blend" or not path.is_relative_to("/workspace/artifacts"):
        raise ValueError("Choose a .blend under /workspace/artifacts")
    return unity_board.shot(path, path.with_name("overview.png" if overview else "board.png"),
                            overview=overview, collision=collision, guides=guides)
