"""Target-sized pixel drawing and choreography for the ten catalogue studies."""

import json
import math
import os
from pathlib import Path

from layered_casts import Cel, emit, palette, play, strip
from splash_review import assess_splash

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


def choreography(lanes, offsets, release, hostile):
    # Each lane has a launch delay, two normal offsets, and travel ticks over 150px.
    paths = json.dumps(lanes).replace("[", "{").replace("]", "}")
    impulses = "\n".join(
        f"        p:offset(unit, {{x = side * px({x}), y = px({y})}}, {at}, {duration})"
        for x, y, at, duration in offsets
    )
    taps = (
        """
                -- One two-cel spark per early arrival, even for paired missiles.
                if last and last.arrival + 2 <= flight.arrival then
                    p:clip("Tap", b, last.arrival)
                end"""
        if len(lanes) > 1
        else ""
    )
    damage = 'p:tag(unit, "Hit", 0)' if hostile else ""
    return f"""-- One contact per resolved occurrence. A fan in a single-target study
-- is decorative. Multi-target play assigns one path per supplied occurrence.
local paths = {paths}
local splashes = {{"Bloom15","Bloom23","Bloom32","Bloom40","Bloom59","Bloom75"}}

local function fit(unit)
    local w = if unit.width_px > 0 then unit.width_px else 28
    local h = if unit.height_px > 0 then unit.height_px else 40
    local span = math.min(h, w * 1.5)
    local index = 1
    for _, cut in ipairs({{19, 28, 36, 50, 67}}) do
        index += if span >= cut then 1 else 0
    end
    return index
end

return {{
    plan_cast = function(ctx, p)
        p:tag(ctx.source, "Cast", 0)
        p:cue("Cast", ctx.source.cast, 0)
    end,

    plan_launch = function(ctx, p)
        local a = ctx.source.cast
        for i, unit in ipairs(ctx.targets) do
            local b = unit.torso
            local dx, dy = b.x - a.x, b.y - a.y
            local range = math.sqrt(dx*dx + dy*dy)
            local bend = math.min(1, range / 110)
            local nx, ny = -dy / math.max(1, range), dx / math.max(1, range)
            local tier = fit(unit)
            local tiny = tier <= 2
            local speed = if tier <= 4 then 1.15 else 1
            local function handle(t, lift)
                return {{x=a.x + dx*t + nx*lift*bend, y=a.y + dy*t + ny*lift*bend}}
            end
            local last = nil
            local n = if #ctx.targets == 1 then #paths else 1
            for j=1,n do
                local lane = paths[1 + (i+j-2) % #paths]
                local t = ctx.release_tick + {release} + lane[1] + math.min(6, math.floor((i-1)/2))
                local ticks = math.clamp(math.round(range * lane[4] * speed / 150), if tier == 1 then 9 elseif tier == 3 then 10 else 4, 15)
                local c1 = handle(0.27, lane[2])
                local c2 = handle(0.72, lane[3])
                local flight
                if tiny then
                    flight = p:flight("SmallHead", a, c1, c2, b, t, ticks, "FineTrail")
                else
                    flight = p:flight("Missile", a, c1, c2, b, t, ticks)
                end{taps}
                last = flight
            end
            local hit = p:contact(unit, last)
            p:clip(splashes[tier], b, hit)
            p:burst(if tier <= 3 then "Dust" else "Debris", b, hit, tier + 1)
            p:burst(if tier <= 3 then "Dust" else "Lights", b, hit + 1, tier * 2)
        end
    end,

    plan_reaction = function(ctx, p)
        local unit = ctx.targets[1]
        {damage}
        local side = math.sign(unit.torso.x)
        local limit = math.clamp(math.floor(fit(unit) * 0.8), 1, 4)
        local function px(d) return math.clamp(d, -limit, limit) end
{impulses}
    end,
}}
"""


def make(
    card,
    title,
    seed,
    inks,
    head,
    small,
    fragment,
    charge,
    bloom,
    lanes,
    offsets,
    *,
    hostile=True,
    release=0,
    gravity=0.33,
    drift=24,
    speed=42,
    shine="a",
    trail=2.0,
):
    """Run one study in its own folder. Edit the Aseprite strips or plan on reruns."""
    os.chdir(Path(__file__).resolve().parent)
    colors = palette(**dict(zip("dbmlwat", inks.split(), strict=True)))

    def poses(name, size, count, draw):
        frames = [Cel(size, colors) for _ in range(count)]
        for i, p in enumerate(frames):
            draw(p, i)
        return strip(name, frames)

    full = [Cel(28, colors, a) for a in range(5) for _ in range(2)]
    for i, p in enumerate(full):
        head(p, i % 2)
    body = strip("Head", full)
    poses("SmallHead", 14, 2, lambda p, i: stamp(p, small[i]))
    chips = poses("Chips", 10, 4, fragment)

    def ray(p, i):
        p.line("m", (-4 + i * 2, 0), (2 - i, 0))
        if i != 2:
            p.line("l", (-1 + i, 0), (2 - i, 0))
            p.dot("w", 2 - i, 0)
            p.dot("m", 0, 1)

    streak = poses("Streak", 10, 3, ray)
    glints = poses("Glints", 6, 3, lambda p, i: fleck(p, 0, 0, 1 if not i else 0, shine if i != 2 else "m"))
    if len(lanes) > 1:
        poses("Tap", 16, 2, lambda p, i: p.star(0, 0, 6 - 2 * i, 4 - i, shine, "w"))
    hand = poses("Anticipation", 36, 5, charge)
    for w, h in BODIES:

        def draw(p, i, w=w, h=h):
            bloom(p, i, round(w * 0.54), round(h * 0.43))

        poses("Bloom" + str(h), 2 * (max(round(w * 0.6), round(h * 0.55)) + 5), 6, draw)

    cast = emit("Cast", hand, role="Cast")
    cast["children"] = [
        emit("ChargeLight", glints, count=6, radius=3, speed=(14, 42), drift=(0, drift), order=43),
        emit("Offcuts", chips, count=3, radius=4, speed=(17, 38), gravity=gravity, order=40),
    ]
    bolt = emit("Missile", streak, role="Missile", rate=78, life=trail, speed=(2, 12), order=41)
    bolt["children"] = [
        emit("Flecks", chips, rate=22, life=trail + 0.35, speed=(9, 28), gravity=gravity, radius=2, order=42),
        emit("Pinpoints", glints, rate=37, life=trail, speed=(7, 28), drift=(0, drift), radius=3, order=43),
    ]
    hit = emit("Hit", glints, role="Hit")
    fine = emit("FineTrail", glints, rate=72, speed=(4, 13), life=0.75, order=41)
    fine["children"] = [emit("FineChip", chips, rate=19, speed=(3, 14), life=0.85, order=42)]
    pieces = emit("Debris", chips, radius=2, speed=(speed * 0.4, speed), gravity=gravity, life=4, order=45)
    motes = emit("Lights", glints, radius=3, speed=(8, speed * 0.83), drift=(0, drift), life=4, order=46)
    dust = emit("Dust", glints, radius=2, speed=(13, 27), life=2.1, order=46)
    for obj in [dust, fine, *fine["children"], pieces, motes]:
        obj["particleSystem"]["main"]["playOnAwake"] = False
    plan = choreography(lanes, offsets, release, hostile)
    play(
        title, seed, body, cast, bolt, hit, [fine, pieces, motes, dust], plan, card=card, assess=assess_splash
    )
