"""Small, palette-indexed animation primitives for the Shuriken authoring defaults.

One coordinate is one source pixel. Expansion, taper and fading are drawn into
successive cels so no emitter ever needs to scale or filter a mark.
"""
from __future__ import annotations

import math

from PIL import Image, ImageDraw

from .ase_ops import parse_hex_color


# Draw the nose and the receding tongues separately for each heading. Coordinates
# are on a 24 px stage. The bright mass sits slightly ahead of the shared pivot.
# The last two views are exact grid reflections of the shallow and level views.
_COMET = (
    (1, 6, (
        "        ii   iiii",
        "    s    isiisbbbi",
        "      iibbsbblllbbi",
        "  iiissbbllblwwwwlbi",
        "     isbllblwwwwwwli",
        " iissbbllblwwwwwwwli",
        "   iisbbblblwwwwwlbi",
        "    isbllbbllwwwllbi",
        " iibbsbbbsbbllllbbi",
        "    iiiisissbbbbbi",
        "        i   issii",
    )),
    (1, 4, (
        "             iiii",
        "           iisbbbi",
        "       iiisbblllbbi",
        "    i   isbllwwwlbi",
        "      iisbllwwwwwli",
        "   issbbblwwwwwwlli",
        "     isbllbwwwwllbi",
        "  iiisbbllbllwllbi",
        "   isbbblbbllllbi",
        " iisbllbbbsbbbbi",
        "  isbbssbbissii",
        " isbiisbsi",
        " i   isbi",
        "    isi",
        "    i",
    )),
    (3, 3, (
        "          iiii",
        "        iisbbi",
        "       isbllbbi",
        "     iisbllwwlbi",
        "      isblwwwwli",
        "    isbbllwwwwli",
        "   isblllwwwwlbi",
        "   isblbllwwllbi",
        "  isbblbblllbbi",
        "   ibllblbbbbi",
        " isbbblbbsiii",
        " isblbbsbi",
        " isbbisbi",
        " ibi isbi",
        " i  isi",
        "    i",
    )),
)


# Three views of a faceted vane. The two split ends echo the shards at impact.
_CRYSTAL = (
    (0, 5, (
        "     ii      i",
        "      ilii  ibi",
        "       ibliiblbi",
        "  iiii  ibblwllbii",
        "    ibbiisbllwwllbii",
        "      illblwwwwwlllbi",
        "  iiiibbllwwwwwwwwlllii",
        "   ibblbbllwwwwwllbbii",
        "       iisbbllwllbii",
        "     iiblbbbsblbii",
        "   iillbi  iblbi",
        "  ibi       ibi",
        "  i          i",
    )),
    (0, 4, (
        "          i",
        "          ibi",
        "    ii    illiii",
        "      iliiiblllbiiiiiii",
        "       ibllblwwwllllli",
        "   ii   ibllwwwwwllbi",
        "     ilibllwwwwwllbi",
        "       illwwwwwllbbi",
        "    iiilllbllwllbbi",
        "  iillbiisbblbbibbbi",
        "  ii    ibbbii    ii",
        "     iilbli",
        "   iibbi",
        "   i",
    )),
    (2, 2, (
        "                  ii",
        "             iiiilli",
        "        i iibbllllbi",
        "        ibbllllwlbi",
        "        ibllwwwllbi",
        "        ilwwwwwlbbi",
        "      iiilwwwwwlbi",
        "   iibblllwwwwllbi",
        "  ii   ibllwwllbbi",
        "      iblllbbbbbiii",
        "     illbiisbii    i",
        "    ibbi  ibli",
        "   ili    ilbi",
        "  ii      ibbi",
        "          ibi",
        "          ii",
    )),
)


def _comet(palette, drawings):
    frames = []
    for heading in range(5):
        left, top, rows = drawings[min(heading, 4-heading)]
        for beat in range(2):
            frame = Image.new("RGBA", (24, 24))
            for row, line in enumerate(rows):
                for column, key in enumerate(line):
                    if key == " ":
                        continue
                    x, y = left+column, top+row
                    # Flicker travels down the exhaust. Leave the nose registered across beats.
                    if beat and x < 10:
                        x += (2, -1, 0, 1)[(row // 2) % 4]
                        if x < 2:
                            continue
                    if beat and key == "w" and x+y < 23:
                        key = "l"
                    if heading > 2:
                        x, y = 23-y, 23-x
                    frame.putpixel((x, y), palette[key])
            frames.append(frame)
    return frames


def _strike(colors, arcane, extent):
    """A hand-placed contact, break and release. The visible gaps at the third
    and fourth poses let the actor's eyes and weapon read through the explosion."""
    ink = parse_hex_color("#1d1e5f")
    shade, body, edge = colors[0], colors[len(colors)//3], colors[len(colors)//2]
    light = colors[-1]
    compact = extent <= 40
    white = parse_hex_color("#ffffff" if arcane else "#fffce6")
    frames = []
    for age in range(5):
        center = 20 if compact else 32
        frame = Image.new("RGBA", (2*center, 2*center))
        d = ImageDraw.Draw(frame)

        def pixel(x, y):
            return (center+x, center+y)

        def face(color, *points):
            d.polygon([pixel(x, y) for x, y in points], color)

        def spark(x, y, r, bright):
            d.line((pixel(x-r, y), pixel(x+r, y)), edge)
            d.line((pixel(x, y-r-1), pixel(x, y+r+1)), body)
            if r > 1:
                face(edge, (x-r+1, y), (x, y-2), (x+r-1, y), (x, y+2))
            d.point(pixel(x, y), white if bright else light)

        def chip(x, y, u, v, thick):
            # A bevel along the sunward edge, a point tapering back to the strike.
            a, b = (1, 0) if abs(v) > abs(u) else (0, 1)
            tip, tail = (x+u, y+v), (x-u, y-v)
            left, right = (x-a*thick, y-b*thick), (x+a*thick, y+b*thick)
            face(shade, tail, left, tip, right)
            face(edge, tail, left, tip, (x, y))
            d.line([pixel(x, y), pixel(*tip)], light)
            d.point(pixel(x, y), white)

        if extent <= 23:
            # On the Eye, send the light below the pupil, then split it over
            # the two shoulders. Even the last cinders have distinct trajectories.
            if age == 0:
                face(shade, (-8, 5), (-3, 1), (-4, -2), (0, 1), (5, -4), (3, 1),
                     (7, 3), (2, 4), (0, 7), (-2, 4))
                face(edge, (-6, 4), (-1, 1), (3, -1), (2, 2), (5, 3), (0, 4))
                d.line((pixel(-4, 4), pixel(3, 0)), white)
            elif age < 4:
                for sign in (-1, 1):
                    x, y = sign * (5+age), 4 - 2*age + sign
                    if arcane:
                        chip(x, y, sign * 2, -2, 1)
                    else:
                        face(body, (x, y+3), (x-sign*2, y), (x+sign, y-4), (x+sign, y))
                        d.line((pixel(x, y+1), pixel(x, y-1)), light)
                    if age < 3:
                        d.line([pixel(x, y+2), pixel(x-sign, y+4), pixel(3*sign, 7)], edge)
                if age == 1:
                    spark(-1, 6, 1, True)
            else:
                spark(-8, -6, 1, False)
                d.point(pixel(8, -4), light)
                d.point(pixel(5, 5), body)
        elif compact:
            # A smaller drawing, with a low strike and an open centre from the second beat.
            if age == 0:
                face(ink, (-12, 0), (-4, -1), (-2, -7), (1, -2), (8, -6), (5, 0),
                     (12, 4), (3, 4), (1, 9), (-3, 5), (-9, 7), (-6, 3))
                face(body, (-10, 0), (-2, 0), (-2, -5), (1, 0), (6, -4), (3, 1),
                     (10, 4), (2, 3), (1, 7), (-2, 4), (-7, 6), (-5, 2))
                face(white, (-6, 1), (1, 1), (4, -2), (2, 2), (6, 3), (-4, 3))
            elif age <= 3:
                for sign in (-1, 1):
                    x = sign * (7 + 3*age)
                    y = 3 + sign*2
                    if age < 3:
                        face(edge, (x, y-2), (x+sign*2, y+1), (x, y+4), (sign*2, y+6),
                             (x-sign, y+2))
                        d.line([pixel(x+sign, y+1), pixel(x-sign, y+4)], light)
                    if arcane:
                        chip(x, -3*age, sign*2, -4+age, max(1, 3-age))
                        chip(x-sign*4, y+6+age, sign, 2, 1)
                    else:
                        y -= 4*age
                        face(shade, (x, y+4), (x-sign*3, y-2), (x, y-8), (x, y-3),
                             (x+sign*3, y-4), (x+sign*2, y+1))
                        face(body, (x, y+3), (x-sign*2, y-2), (x, y-6), (x, y-1),
                             (x+sign*2, y-3))
                        d.line([pixel(x, y), pixel(x, y+2)], light)
                if age == 1:
                    spark(-4, 3, 2, True)
                    spark(4, 1, 1, False)
            else:
                spark(-15, -11, 1, False)
                spark(14, 7, 2, True)
                spark(12, -12, 1, False)
        elif age == 0:
            # Unequal spikes keep the point of contact off the two diagonals.
            face(ink, (-17, -4), (-5, -4), (-7, -11), (-1, -6), (4, -15),
                 (6, -5), (15, -9), (8, -1), (18, 4), (6, 5), (8, 13),
                 (0, 8), (-6, 11), (-6, 5), (-13, 6), (-8, 0))
            face(body, (-15, -4), (-4, -3), (-6, -9), (-1, -4), (4, -13),
                 (5, -3), (13, -8), (6, 0), (16, 4), (4, 4), (7, 11),
                 (0, 6), (-5, 10), (-5, 4), (-11, 5), (-6, 0))
            face(edge, (-11, -3), (-3, -2), (3, -10), (4, -2), (11, -6),
                 (4, 0), (13, 3), (3, 3), (5, 9), (-1, 4), (-9, 4), (-5, 1))
            face(white, (-9, -2), (-3, -3), (3, -7), (3, -2), (8, 2),
                 (3, 3), (4, 7), (-2, 3), (-7, 3), (-4, 0))
        elif age <= 2:
            # Draw two opposed crescents in the horizontal plane. Dark lower lip
            # and a bright leading step, with short runs of open air between.
            for side in (-1, 1):
                for x0, y0, x1, y1 in ((-17,-2,-13,-5), (-13,-5,-6,-7),
                                        (-17,-2,-16,1), (-16,1,-9,4), (-9,4,1,6)):
                    scale = 1 if age == 1 else 1.42
                    a = pixel(side*round(x0*scale), side*round(y0*scale))
                    b = pixel(side*round(x1*scale), side*round(y1*scale))
                    if age == 2 and x1 == 1:
                        continue
                    for offset, color in ((2, shade), (1, body), (0, light)):
                        if age == 2 and offset == 2:
                            continue
                        d.line([a[0], a[1]+offset, b[0], b[1]+offset], color)

            if arcane:
                if age == 1:
                    # Refracted blades fan away from a sharp, offset strike.
                    face(shade, (-11, 15), (-3, 1), (-7, -8), (0, -6), (12, -23),
                         (5, -6), (10, -9), (5, 1), (9, 10), (2, 6))
                    face(edge, (-10, 14), (-2, 0), (-6, -7), (0, -4), (11, -21),
                         (4, -3), (8, -6), (3, 0), (8, 9), (1, 4))
                    face(white, (-8, 11), (0, -2), (9, -17), (2, 1))
                    d.line([pixel(-18, -4), pixel(16, 4)], white)
                for x, y, u, v, width in ((-11,-12,-4,-6,3), (-4,-16,0,-4,1),
                        (14,-9,6,-4,2), (12,11,4,5,2), (0,14,-1,6,2), (-13,8,-5,4,1)):
                    chip(x+u*(age-1), y+v*(age-1), u, v, width+1-age if width > 1 else 1)
            else:
                # A low left flare, hooked middle tongue and a split curling tip.
                lift = 5*(age-1)
                for sign, cx, cy, h, w in ((-1,-9,-1,14,5),(1,7,1,16,5),(1,-2,-3,21,7)):
                    def flame(color, inset):
                        y = cy-lift+inset
                        span = w-inset-(age-1)*2
                        height = h-inset*3
                        face(color, (cx-span, y+4), (cx-span, y-4),
                             (cx+sign*2, y-height+5), (cx, y-height),
                             (cx+sign*span, y-height+4), (cx+sign*2, y-6),
                             (cx+span, y-8), (cx+span, y+1), (cx, y+6))
                    flame(shade, 0)
                    flame(body, 1)
                    flame(edge, 2)
                    flame(light, 3)
                if age == 1:
                    face(white, (-7, 0), (-3, -4), (-1, -11), (2, -2), (7, -4), (3, 3), (-5, 3))
        elif age == 3:
            for x, y, u, v in ((-24,-4,-3,-1),(-16,-19,-2,-3),(5,-23,1,-3),
                               (19,-13,3,-2),(23,5,3,1),(13,16,1,2),(-17,12,-2,2)):
                if arcane:
                    chip(x, y, u, v, 1)
                else:
                    face(body, (x, y-4), (x+2, y), (x, y+2), (x-1, y))
                    d.line([pixel(x, y-1),pixel(x, y+1)], light)
            if arcane:
                # The leading edge peels into a pair of broken blue facets.
                face(body, (-12, -15), (-5, -17), (2, -16), (-4, -15), (-8, -13))
                face(edge, (-10, -15), (-6, -17), (-2, -16))
                face(body, (12, 9), (8, 13), (0, 15), (7, 12))
                d.line([pixel(8, 12), pixel(12, 9)], light)
            else:
                # Detach the top of the fire and let one last tongue curl into the smoke.
                for x, y, sign in ((-8, -9, 1), (7, -5, -1)):
                    def curl(color, *points):
                        face(color, *((x+sign*a, y+b) for a, b in points))
                    curl(shade, (-2, 3), (-5, -2), (-2, -10), (-2, -14), (2, -10),
                         (0, -4), (4, -6), (3, 1))
                    curl(body, (-2, 2), (-4, -2), (0, -10), (-1, -13), (1, -10),
                         (-1, -3), (3, -5), (1, 1))
                    curl(edge, (-2, 1), (-3, -2), (-1, -5), (-1, -1), (1, -2))
                    d.point(pixel(x-sign, y), light)
            spark(-7, -18, 2, True)
            spark(20, -4, 1, True)
        else:
            spark(-20, -21, 1, False)
            spark(20, -16, 2, True)
            spark(-16, 14, 1, False)
            for x, y in ((-23,-13), (10,-24), (26,2), (-22,10), (16,19)):
                d.point(pixel(x, y), edge)
        frames.append(frame)
    return frames


def _contact(colors, nova, host):
    """A cut opens diagonally. A nova rolls out along the ground under the actor."""
    ink = parse_hex_color("#21215c")
    shade, body, edge = colors[0], colors[len(colors)//3], colors[len(colors)//2]
    light = colors[-1]

    scale = min(1, max(host) / (58 if nova else 44))
    half = 48 if nova else 32
    cx, cy = half, half + (round(host[1] * .25) if nova else 0)
    frames = []
    for age in range(7 if nova else 5):
        frame = Image.new("RGBA", (half * 2, half * 2))
        d = ImageDraw.Draw(frame)

        def xy(x, y):
            # Snap vertices, then draw at native pitch. Even the smallest silhouette
            # keeps the same one-pixel bevels and detached sparks as the full size.
            return cx + round(x * scale), cy + round(y * scale)

        def facet(color, *points):
            d.polygon([xy(*p) for p in points], color)

        def glint(x, y, r):
            x, y = xy(x, y)
            r = round(r * scale)
            if r:
                d.line((x-r, y, x+r, y), edge)
                d.line((x, y-r-1, x, y+r+1), body)
            d.point((x, y), light)

        if nova:
            # The front of the low ellipse arrives first. The long left lip
            # survives the near edge by one drawing. Each curl peels upwards.
            radius = (8, 21, 33, 39, 42, 43, 44)[age]
            for index, (start, sweep) in enumerate(((8, 58), (70, 81), (157, 47), (209, 60), (276, 76))):
                length = sweep - (age * (6, 11, 5, 8, 10)[index])
                if length < 6 or age > 4:
                    continue
                for j in range(length + 1):
                    angle = math.radians(start + 5*age + j)
                    x, y = xy(math.cos(angle)*radius, math.sin(angle)*radius*.48)
                    thickness = round((4-age)*math.sin(math.pi*j/length)*scale)
                    if thickness:
                        d.line((x, y, x, y+thickness), shade if age < 3 else body)
                        d.point((x, y+1), body)
                    d.point((x, y), light if thickness > 1 else edge)
            if age == 0:
                facet(body, (-8, 1), (-3, -2), (-4, -10), (0, -5), (3, -17),
                      (4, -4), (10, -6), (6, 1), (0, 3))
                facet(light, (-4, 0), (1, -8), (1, -2), (5, -3), (2, 1))
            else:
                for i, (angle, rise) in enumerate(((9, 12), (49, 8), (127, 5), (169, 17), (212, 8), (326, 12))):
                    a = math.radians(angle + 2*age)
                    x = round(radius * math.cos(a))
                    y = round(radius * .48 * math.sin(a))
                    sign = 1 if x > 0 else -1
                    h = rise - abs(age - 2)*4 - 2*age
                    if h > 3:
                        facet(shade, (x-6*sign, y+1), (x, y-2), (x+4*sign, y-h),
                              (x+3*sign, y-1), (x, y+2))
                        facet(edge, (x-5*sign, y), (x+2*sign, y-h+3), (x+sign, y))
                        d.point(xy(x, y-1), light)
                    elif age < 5 or (i+age) % 3 == 1:
                        glint(x, y-3*age+6, max(0, 3-age+i%2))
        elif age == 0:
            # A hard contact with one long axis and a short counter-stroke.
            facet(ink, (-22, 16), (-6, 1), (-14, -7), (-2, -4), (4, -14),
                  (5, -8), (23, -17), (8, -2), (17, 4), (4, 3), (1, 13), (-4, 6))
            facet(body, (-18, 13), (-4, 1), (-10, -5), (0, -2), (3, -10),
                  (4, -6), (19, -14), (6, -1), (13, 3), (3, 2), (1, 9), (-3, 4))
            facet(edge, (-17, 12), (4, -5), (19, -14), (2, 2))
            facet(light, (-13, 9), (1, -3), (15, -11), (3, 0), (7, 1), (0, 1))
            glint(-2, 0, 4)
        elif age <= 2:
            # Clear the centre immediately. Two hooked edges shear past the face.
            for sign in (1, -1):
                def wing(color, *vertices):
                    facet(color, *((sign*(x+5*(age-1)), sign*(y-2*(age-1))) for x, y in vertices))
                if age == 1:
                    wing(shade, (-6, 13), (6, 9), (15, 2), (18, -6), (24, -13),
                         (20, 2), (11, 10), (3, 13))
                    wing(body, (-6, 12), (8, 7), (16, 0), (22, -10), (18, 2), (8, 10))
                    wing(light, (-1, 10), (10, 6), (16, 0), (11, 7))
                else:
                    wing(body, (4, 12), (13, 6), (17, 1), (14, 7))
                    wing(edge, (14, 4), (20, -6), (18, 0))
            glint(15+age*3, -13-age*2, 3-age)
            glint(-17-age*2, 10+age*2, 2-age)
        else:
            for i, (x, y) in enumerate(((-22, 14), (22, -18), (-11, -12), (15, 8))):
                if age == 3 or i < 2:
                    glint(x, y-(age-3)*3, (i+1) % 3 if age == 3 else 0)
        frames.append(frame)
    return frames


def motif(role: str, palette: list[str], host: tuple[int, int] = (43, 59)) -> list[Image.Image]:
    colors = sorted(map(parse_hex_color, palette), key=lambda c: 3*c[0] + 6*c[1] + c[2])
    ink = parse_hex_color("#21215c")
    shadow, body, light = colors[0], colors[len(colors)//2], colors[-1]
    white = parse_hex_color("#fffce6")
    if role in ("nova", "hit"):
        return _contact(colors, role == "nova", host)
    if role in ("prism", "blaze"):
        return _strike(colors, role == "prism", max(host))
    if role in ("head", "crystal"):
        return _comet(dict(i=ink, s=shadow, b=colors[len(colors)//3], l=body, w=light),
                      _CRYSTAL if role == "crystal" else _COMET)
    if role == "spark":
        # Leave one-pixel pieces of the outer rim on the path after the core has gone.
        frames = []
        for color in (light, body, colors[len(colors)//3], shadow):
            frame = Image.new("RGBA", (4, 4))
            frame.putpixel((2, 2), color)
            frames.append(frame)
        return frames
    if role == "smoke":
        # A hot lip breaks away from a cool hollow. The last pose is two separate flecks.
        clouds = (
            ("  llll  ", " lwbbbl ", " lbsssb ", " bbsssb ", "  bbbb  "),
            ("  bbbb  ", " bssilb ", "bsiiisb ", "bsiissb ", " siisbs ", "  ssbs  "),
            ("   ss   ", "  siis  ", " isiss  ", " iisi   ", "  si    "),
            ("   s    ", "  i     ", "        ", "     s  "),
        )
        frames = []
        for rows in clouds:
            frame = Image.new("RGBA", (8, 8))
            for y, row in enumerate(rows):
                for x, key in enumerate(row):
                    if key != " ":
                        frame.putpixel((x, y+1), dict(i=ink, s=shadow, b=colors[len(colors)//3], l=body, w=light)[key])
            frames.append(frame)
        return frames
    if role == "cinder":
        # A chipped 5x5 silhouette becomes a 3x3 ember, then cools to a single pin.
        frames = []
        for shape in (("....e", "..el.", ".elb.", ".bs..", "s...."),
                      (".....", "...l.", "..eb.", "..s..", "....."),
                      (".....", ".....", "..b..", ".....", "....."),
                      (".....", ".....", "..s..", ".....", ".....")):
            frame = Image.new("RGBA", (8, 8))
            ramp = {"l": light, "e": body, "b": colors[len(colors)//3], "s": shadow}
            for y, row in enumerate(shape):
                for x, key in enumerate(row):
                    if key in ramp:
                        frame.putpixel((x+2, y+2), ramp[key])
            frames.append(frame)
        return frames
    if role == "wake":
        frames = []
        for t in range(4):
            frame = Image.new("RGBA", (8, 8))
            draw = ImageDraw.Draw(frame)
            # A small, solid lozenge breaks up into a single trailing pixel.
            r = (2, 1, 0, 0)[t]
            color = (body, body, colors[len(colors)//3], shadow)[t]
            draw.line((4-r, 4, 4+r, 4), color)
            draw.line((4, 4-r, 4, 4+r), color)
            if t < 2:
                draw.point((4, 4), light)
            frames.append(frame)
        return frames

    side = {"sigil": 40, "cast": 36, "aura": 64}[role]
    if role == "aura":
        side = max(side, 2 * (max(host) // 2 + 10))
    c = side // 2
    frames = []
    for t in range({"sigil": 3, "cast": 3, "aura": 10}[role]):
        frame = Image.new("RGBA", (side, side))
        draw = ImageDraw.Draw(frame)

        def glint(x, y, r):
            if r < 1:
                draw.point((x, y), light)
                return
            draw.polygon([(x-r, y), (x-1, y-1), (x, y-r-1), (x+1, y-1),
                          (x+r, y), (x+1, y+1), (x, y+r+1), (x-1, y+1)], body)
            draw.line((x-r+1, y, x+r-1, y), light)
            draw.line((x, y-r, x, y+r), light)
            draw.point((x, y), white)

        def radial(angle, radius, aspect=1):
            return c + round(math.cos(angle)*radius), c + round(math.sin(angle)*radius*aspect)

        if role == "sigil" and max(host) <= 23:
            glint(c, c, (4, 7, 1)[t])
            for sign in (-1, 1):
                glint(c + sign * (8-2*t), c - sign * (3+2*t), (2, 1, 0)[t])
        elif role == "sigil":
            # Two hooks coil toward the casting hand, then scatter upwards.
            if t == 0:
                for sign in (-1, 1):
                    def hook(color, *points):
                        draw.polygon([(c+sign*x, c+sign*y) for x,y in points], color)
                    hook(ink, (-14, 5), (-15, 0), (-12,-7), (-8,-9), (-3,-10),
                         (-7,-7), (-9,-4), (-11,-4), (-12,3), (-10,9))
                    hook(colors[len(colors)//3], (-14, 3), (-14,0), (-11,-6),
                         (-6,-9), (-10,-5), (-12,1), (-11,6))
                    draw.line([(c-13*sign, c), (c-11*sign, c-5*sign),
                               (c-8*sign, c-7*sign)], body)
                glint(c, c, 5)
                glint(c+8, c-7, 2)
            elif t == 1:
                glint(c, c, 10)
                draw.line((c-5,c+4,c+5,c-4), white)
                glint(c-11, c-3, 1)
                glint(c+8, c+6, 1)
            else:
                for x, y in ((-7,-10), (5, -6), (1, 4), (7, -13)):
                    glint(c+x,c+y,1 if x == -7 else 0)
        elif role == "cast":
            for i in range(6):
                x, y = radial(i*math.pi/3 + 0.36, [13, 8, 4][t])
                glint(x, y, [1, 0, 0][t])
            glint(c, c, [5, 12, 3][t])
            if t == 1:
                draw.line((c-4, c+4, c+4, c-4), white)
                draw.line((c-4, c-4, c+4, c+4), white)
        elif role == "aura":
            # Draw at the silhouette's native dimensions. The two arcs trade glints every half loop.
            w, h = host
            radius = w // 2
            small = h < 32
            for sign in (-1, 1):
                for i in range(2 if small else 3):
                    age = (t + i*3 + (5 if sign < 0 else 0)) % 10
                    sway = round((1 if small else 2) * math.sin(age * math.pi / 5))
                    x = c + sign * (radius + (i * 2 - 1 if small else (-2, 3, -1)[i]) + sway)
                    y = c + round(h * (4 - age) / 12)
                    if not small and 2 <= age <= 6:
                        draw.line((x, y + 2, x, y + 6), shadow)
                    peak = [0, 0, 1, 1, 2, 3, 2, 1, 0, 0][age]
                    glint(x, y, min(1, peak) if small else peak)
                for j in range(2 if small else 4, radius + 1):
                    x, y = c + sign*j, c + h//2 - j//2
                    if (j + t*2) % 20 < 14:
                        draw.point((x, y), body if j % 5 else light)
        frames.append(frame)
    return frames
