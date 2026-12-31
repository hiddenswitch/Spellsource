"""Target-sized cels and scene choreography. Each study owns its contact and exit."""

import json
import math
import os
from pathlib import Path

from layered_casts import Cel, emit, palette, play, strip
from splash_review import assess_scene

# Art pixels. Every drawing keeps a centred pivot and a clear gutter.
BODIES = [(15, 15), (22, 23), (21, 32), (28, 40), (43, 59), (54, 75)]


def point(rx, ry, degrees, x=0, y=0):
    a = math.radians(degrees)
    return round(x + rx * math.cos(a)), round(y + ry * math.sin(a))


def arc(p, color, rx, ry, start, end, x=0, y=0):
    """Draw a stepped contour. Avoid gaps even on a steep ellipse."""
    steps = max(3, math.ceil(abs(math.radians(end - start)) * max(rx, ry)))
    p.line(color, *(point(rx, ry, start + (end - start) * i / steps, x, y) for i in range(steps + 1)))


def fleck(p, x, y, size, color="l"):
    if size < 0:
        return
    if size == 0:
        p.dot(color, x, y)
    else:
        p.star(x, y, size, size + 1, color, "w")


def stamp(p, rows):
    p.stamp(-(len(rows[0]) // 2), len(rows) // 2, *rows)


# Preserve slot and depth when offsetting a scene attachment in camera pixels.
LIBRARY = """local function at(p, x, y)
    return {slot=p.slot, x=p.x + x, y=p.y + y}
end
local function mix(a, b, t, x, y)
    return {x=a.x + (b.x-a.x)*t + x, y=a.y + (b.y-a.y)*t + y}
end
local function fit(unit)
    local w = if unit.width_px > 0 then unit.width_px else 28
    local h = if unit.height_px > 0 then unit.height_px else 40
    local span = math.min(h, w*1.5)
    return if span < 19 then 15 elseif span < 28 then 23 elseif span < 36 then 32
        elseif span < 50 then 40 elseif span < 67 then 59 else 75
end
"""


def scene(card, title, seed, inks, cast, gesture, launch, *, anchor="feet", reaction="",
          extras=(), origin="center", frames=6, gravity=0.23, speed=37, category="IMPACT", flame=None, layout=None):
    os.chdir(Path(__file__).resolve().parent)
    colors = palette(**dict(zip("dbmlwat", inks.split(), strict=True)))

    def paint(name, side, count, draw):
        frames = [Cel(side, colors) for _ in range(count)]
        for i, p in enumerate(frames):
            draw(p, i)
        return strip(name, frames)

    def pin(p, i):
        fleck(p, 0, 0, 1 if i == 0 else 0, ["a", "w", "l"][i])

    def chip(p, i):
        stamp(p, [[".lwm", "lamb", ".mb."], [".l.", "amb", "md."], ["am", "b."], ["m"]][i])

    glints = paint("Pins", 6, 3, pin)
    pieces = paint("Chips", 8, 4, chip)
    charge = paint("Gesture", 42, 4, cast)
    for name, side, count, draw in extras:
        paint(name, side, count, draw)
    for w, h in BODIES:
        def pose(p, i, w=w, h=h):
            gesture(p, i, round(w * .54), round(h * .43))
        side = 2 * (max(round(w * .68), round(h * (.9 if origin != "center" else .56))) + 6)
        paint("Bloom" + str(h), side, frames, pose)
    cue = emit("Cast", charge, role="Cast")
    cue["children"] = [emit("CastFlecks", glints, count=5, radius=3, speed=(15, 32), drift=(0, 17))]
    scat = emit("Shards", pieces, radius=2, speed=(speed * .51, speed), gravity=gravity, life=3.4)
    light = emit("Lights", glints, radius=1, speed=(10, 24), drift=(0, 7), life=2.4)
    wake = emit("Wake", glints, rate=58, speed=(2, 15), life=1.5)
    if flame:
        ember = paint("Ember", 12, 4, flame)
        wake = emit("Wake", ember, rate=102, speed=(4, 17), drift=(0, 12), life=2.2, order=40)
        wake["children"] = [emit("Sparks", glints, rate=39, speed=(14, 28), life=2.3, order=41)]
    for n in (scat, light, wake):
        n["particleSystem"]["main"]["playOnAwake"] = False
    common = LIBRARY
    # Keep only the helpers this study calls, so coverage includes every definition.
    if "mix(" not in launch:
        common = common[:common.index("local function mix")] + common[common.index("local function fit"):]
    if "at(" not in launch:
        common = common[common.index("end\n") + 4:]
    plan = common + """return {
    plan_cast=function(ctx,p)
        p:tag(ctx.source, "Cast", 0)
        p:cue("Cast", ctx.source.""" + anchor + """, 0)
    end,
    plan_launch=function(ctx,p)
        local s = ctx.source
        for i,t in ipairs(ctx.targets) do
            local tier = fit(t)
            local small = tier <= 23
            local wait = math.min(i-1, 6)
""" + launch + """
        end
    end,
    plan_reaction=function(ctx,p)
        local t = ctx.targets[1]
        local step = if fit(t) <= 23 then 1 else 2
""" + reaction + """
    end
}
"""
    play(title, seed, None, cue, None, None, [scat, light, wake], plan, card=card,
         category=category, assess=assess_scene, layout=layout)


def ring(p, i):
    """A broken oval on the floor that contracts before release."""
    r = [6, 13, 16, 9][i]
    for a in [0, 180]:
        arc(p, "m", r, max(2, r // 3), a + 7, a + 165)
        arc(p, "l", r, max(2, r // 3), a + 13, a + 58)
        x, y = point(r, max(2, r // 3), a + i * 21)
        fleck(p, x, y, [1, 2, 1, 0][i], "a")


def pulse(p, i):
    if i < 3:
        p.star(0, 0, [2, 7, 3][i], [5, 10, 5][i])
    for k in range(4):
        x, y = point(5+i*2, 5+i*2, k*90+27+i*9)
        fleck(p, x, y, 1 if i < 2 else 0, "a")

def position(hero, lun, hand, allies, enemies, targets, *, enemy_hand=3, hp=23, enemy_hp=21, spent=0, aim=None, inputs=None):
    """An editable turn. Index into each player's board, -1 means the hero."""
    def team(champion, health, mana, board):
        return dict(heroCardId="hero_"+champion, hp=health, mana=mana, maxMana=lun,
                    boardMinions=[dict(cardId="minion_"+unit, **({"hp":life} if life else {}))
                                  for unit,life in board], deckCount=27-lun, graveyardCount=max(0,lun-4))
    enemy = "ascella_aeon" if hero=="zara" else "zara"
    return dict(turn=lun*2-1, requiresTarget=bool(targets) if aim is None else aim,
                **({"inputLuau":inputs} if inputs else {}),
                player0=dict(**team(hero,hp,lun-spent,allies), handCardIds=hand),
                player1=dict(**team(enemy,enemy_hp,lun-1,enemies), handCount=enemy_hand),
                targets=[dict(player=owner,index=idx,**({"exit":exit} if exit else {}))
                         for owner,idx,exit in targets])
