"""An editable tidal court. Run from the copied source in a new workspace directory."""
from pathlib import Path
from math import pi

import bpy
from battlefield import camera, marker, render

folder = Path(__file__).parent
bpy.ops.wm.read_factory_settings(use_empty=True)
camera()
materials = {}


def paint(obj, name, color):
    obj.name = name
    if color not in materials:
        mat = bpy.data.materials.new(color)
        mat.diffuse_color = (*[(v/255)**2.2 for v in bytes.fromhex(color)], 1)
        mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = mat.diffuse_color
        materials[color] = mat
    obj.data.materials.append(materials[color])
    return obj


def slab(name, x, y, z, w, d, h, color):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, y, z))
    obj = paint(bpy.context.object, name, color)
    obj.dimensions = w, d, h
    return obj


def tower(name, x, y, z, base, tip, h, color, sides=8):
    bpy.ops.mesh.primitive_cone_add(vertices=sides, radius1=base, radius2=tip, depth=h,
                                    location=(x, y, z), rotation=(0, 0, pi/sides))
    return paint(bpy.context.object, name, color)


slab("Tidal channel", 0, 0, -1.1, 28, 20, .2, "207888")
slab("Sunken limestone court", 0, 0, -.55, 16.8, 11.1, 1, "907b70")
slab("Playing surface", 0, 0, -.047, 15.7, 10.4, .094, "625763")
for sign in (-1, 1):
    for i in range(-5, 6):
        slab("Coping", sign*8.12, i, .03, .52, .96, .11, "d7af74")
    for i in range(-7, 8):
        slab("Coping", i*1.04, sign*5.34, .03, 1.01, .38, .11, "d7af74")
    for i in range(5):
        slab("Bridge stair", sign*(8.6+i*.36), 0, -.1-i*.17, .36, 2.25, .2, "b6906c")
        slab("Landing", 0, sign*(5.66+i*.34), -.08-i*.16, 4.1, .34, .16, "c2986a")
    for end in (-1, 1):
        x, y = sign*8.72, end*4.35
        tower("Octagonal pier", x, y, -.05, 1.44, 1.28, 1.92, "70465c")
        tower("Cornice", x, y, .97, 1.38, 1.38, .22, "eab469")
        tower("Shrine", x, y, 1.55, .85, .85, 1, "a55845")
        tower("Glazed eaves", x, y, 2.27, 1.42, .56, .7, "17686e")
        tower("Glazed roof", x, y, 2.92, .66, .06, .68, "309388")
        tower("Brass spire", x, y, 3.52, .2, 0, .69, "ffc35b")
        for i in range(4):
            tx, ty = sign*(3.12+i*1.22), end*6.02
            slab("Quay", tx, ty, -.26, 1.22, 1.29, 1.6, "934e50")
            slab("Pier cap", tx, ty, .62, 1.2, 1.35, .2, "cda16f")
            if i in (0, 3):
                tower("Lamp", tx, ty, 1.1, .26, .38, .78, "553551")
                tower("Fire", tx, ty, 1.84, .32, .03, .75, "ff912f", 5)
        for i in range(3):
            tower("Cypress", sign*(9.54-i*.22), end*(1.7+i*.68), .25, .52, .05,
                  2.5+i*.48, ("245558", "31715b", "428263")[i], 6)

# Viewer-relative anchors live in Blender. Move or resize the hidden rectangles
# on the slab, save the scene and render again to reproject all four corners.
for side in ("friendly", "enemy"):
    # Offset each champion from its hand so even the middle card can rise.
    # Mirror both axes. Keep the two ranks on the quiet stone, inside the quays.
    def anchor(role, x, y, w, h):
        if side == "enemy":
            x, y = 1-x, 1-y
        marker(side+"_"+role, x, y, w, h)
    anchor("hero", .244, .150, .092, .15)
    anchor("minion_lane", .5, .393, .704, .18)
    anchor("hero_power", .364, .151, .088, .096)
    anchor("weapon", .145, .151, .08, .096)
    anchor("graveyard", .908, .342, .074, .119)
    anchor("deck", .908, .222, .074, .116)
    anchor("hand", .617, .127, .417, .25)
    anchor("mana", .301, .201, .04, .062)
marker("end_turn", .93, .5, .096, .088)
path = folder / "courtyard.blend"
bpy.context.preferences.filepaths.file_preview_type = "NONE"
bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True)
render(path)
