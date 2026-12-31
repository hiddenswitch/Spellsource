"""Shared drawing, Aseprite, Luau and Unity helpers for a single study.py invocation."""

import argparse
import base64
import hashlib
import io
import json
import math
import subprocess
from pathlib import Path

from PIL import Image, ImageDraw
from spellsource_art_mcp.aseprite_codec import (
    AsepriteCel,
    AsepriteDocument,
    AsepriteFrame,
    AsepriteLayer,
    AsepriteTag,
    cel_duration_ms,
    read_aseprite,
    write_aseprite,
)
from spellsource_art_mcp.vfx_builder import (
    _build_vfx_particle_node,
    _constant_curve,
    _sprite_refs,
    _vec3,
)


def palette(**inks):
    return {k: "#" + v for k, v in inks.items()}


class Cel:
    """Integer coordinates from the tile centre, right and up positive."""

    def __init__(self, width, ink, heading=0):
        self.image = Image.new("RGBA", (width, width))
        self.pen = ImageDraw.Draw(self.image)
        self.ink = ink
        self.pivot = width // 2
        self.c = math.cos(heading * math.pi / 8)
        self.s = math.sin(heading * math.pi / 8)

    def point(self, x, y):
        return (self.pivot + round(x * self.c - y * self.s), self.pivot - round(x * self.s + y * self.c))

    def dot(self, color, x, y):
        self.pen.point(self.point(x, y), self.ink[color])

    def line(self, color, *pts):
        self.pen.line([self.point(x, y) for x, y in pts], self.ink[color])

    def shape(self, color, *pts):
        self.pen.polygon([self.point(x, y) for x, y in pts], self.ink[color])

    def stamp(self, x, y, *rows):
        for i, row in enumerate(rows):
            for j, mark in enumerate(row):
                if mark != ".":
                    self.dot(mark, x + j, y - i)

    def star(self, x, y, rx, ry, rim="l", tip="w"):
        self.line(rim, (x - rx, y), (x + rx, y))
        self.line(rim, (x, y - ry), (x, y + ry))
        if min(rx, ry) >= 3:
            self.shape(rim, (x - 2, y), (x, y + 2), (x + 2, y), (x, y - 2))
        self.line(tip, (x - rx // 2, y), (x + rx // 2, y))
        self.line(tip, (x, y - ry // 2), (x, y + ry // 2))


def make_sheet(name, poses):
    """Export a new strip once. Existing Aseprite files are always the editable source."""
    folder = Path("cels")
    folder.mkdir(exist_ok=True)
    path = folder / (name + ".aseprite")
    frames = [p.image for p in poses]
    w, h = frames[0].size
    count = len(frames)
    if not path.exists():
        doc = AsepriteDocument(w, h, layers=[AsepriteLayer(name)])
        for i, frame in enumerate(frames):
            layer = AsepriteCel(0, width=w, height=h, raw_pixels=frame.tobytes())
            doc.frames.append(AsepriteFrame(duration_ms=cel_duration_ms(i), cels=[layer]))
        if name == "Head":
            doc.tags = [
                AsepriteTag(angle, 2 * i, 2 * i + 1)
                for i, angle in enumerate(("right", "22.5", "45", "67.5", "up"))
            ]
        with path.open("xb") as output:
            output.write(write_aseprite(doc))
    doc = read_aseprite(path.read_bytes())
    if (doc.width, doc.height, len(doc.frames)) != (w, h, count) or any(
        f.duration_ms not in (83, 84) for f in doc.frames
    ):
        raise ValueError(f"{name} needs {count} cels of {w}×{h} at 12 FPS")
    strip = Image.new("RGBA", (w * count, h))
    for i in range(count):
        strip.paste(doc.composite_frame(i), (i * w, 0))
    proofs.append(strip)
    png = io.BytesIO()
    strip.save(png, "PNG")
    return {
        "name": name,
        "gridCols": count,
        "gridRows": 1,
        "pixelsPerUnit": 50,
        "base64Png": base64.b64encode(png.getvalue()).decode(),
    }


def emit(
    name,
    art,
    *,
    count=1,
    radius=0,
    speed=(0, 0),
    drift=(0, 0),
    gravity=0,
    start=0,
    pos=(0, 0),
    order=44,
    rate=0,
    life=None,
    role=None,
):
    """Positions and radius in pixels. Speeds in px/s, time in cels, gravity in Unity multiples."""
    indices = list(range(art["gridCols"]))
    life = (life or len(indices)) / 12
    node = _build_vfx_particle_node(
        node_name=name,
        sheet_spec=art,
        indices=indices,
        palette_hexes=["#ffffff", "#ffffff"],
        role=role,
        lifetime_sec=life,
        burst_count=0 if rate else count,
        radius=radius / 50,
        speed_min=speed[0] / 50,
        speed_max=speed[1] / 50,
        sorting_order=order,
        loop=bool(rate),
        rate_over_time=rate,
    )
    node["localPosition"] = _vec3(pos[0] / 50, pos[1] / 50)
    ps = node["particleSystem"]
    if rate:
        ps["main"]["simulationSpace"] = "World"
    ps["main"]["gravityModifier"] = _constant_curve(gravity)
    ps["main"]["startDelay"] = _constant_curve(start / 12)
    if drift != (0, 0):
        ps["velocityOverLifetime"].update(
            enabled=True, x=_constant_curve(drift[0] / 50), y=_constant_curve(drift[1] / 50)
        )
    return node


def small_art(ink, glyphs, effect, accent):
    """A narrow flight core, a pin trail and an impact that opens around a 15px face."""
    poses = [Cel(14, ink) for _ in glyphs]
    for frame, rows in zip(poses, glyphs):
        frame.stamp(-(len(rows[0]) // 2), len(rows) // 2, *rows)
    strip("SmallHead", poses)
    strike = [Cel(24, ink) for _ in range(5)]
    for i, frame in enumerate(strike):
        effect(frame, i)
    strip("SmallHit", strike)
    pins = [Cel(6, ink) for _ in range(3)]
    pins[0].stamp(-1, 0, "mlw", ".m.")
    pins[1].stamp(-1, 0, "ml")
    pins[2].dot("m", 0, 0)
    pin = strip("Pin", pins)
    trail = emit("ShortTrail", pin, rate=86, life=0.66, speed=(3, 15), order=41)
    trail["children"] = [emit("ShortAccent", accent, rate=28, radius=2, life=0.68, speed=(8, 32), order=42)]
    scatter = emit("Scatter", pin, count=1, speed=(16, 27), radius=2, life=3, gravity=0.16, drift=(0, 8))
    for node in [trail, *trail["children"], scatter]:
        node["particleSystem"]["main"]["playOnAwake"] = False
    return [trail, scatter]


def motion(x1, y1, x2, y2, large, medium, *, charge=False, recoil=True):
    """Y handles are pixel offsets. Large and medium are travel ticks over the 150 px lane."""
    reaction = (
        """
    plan_reaction = function(ctx, p)
        local actor = ctx.targets[1]
        p:tag(actor, "Hit", 0)
        local step = if actor.height_px < 25 then 1 else 2
        p:offset(actor, {x = math.sign(actor.torso.x) * step, y = 0}, 0, 2)
    end,"""
        if recoil
        else ""
    )
    bend1 = f"{'+' if y1 >= 0 else '-'} {abs(y1)}"
    bend2 = f"{'+' if y2 >= 0 else '-'} {abs(y2)}"
    return f"""return {{
    plan_cast = function(ctx, p)
        p:tag(ctx.source, "Cast", 0)
        p:cue("Cast", ctx.source.cast, 0)
    end,

    plan_launch = function(ctx, p)
        local a = ctx.source.cast
        for i, actor in ipairs(ctx.targets) do
            local b = actor.torso
            local dx, dy = b.x - a.x, b.y - a.y
            local span = math.sqrt(dx*dx + dy*dy)
            local lift = math.min(1, span / 110)
            local h = actor.height_px
            local tiny = h > 0 and h <= 24
            local pace = if tiny then 8 elseif h > 0 and h <= 40 then {medium} else {large}
            local ticks = math.clamp(math.round(span * pace / 150), 4, 16)
            local at = ctx.release_tick + i{" - 1" if not charge else ""}
            local c1 = {{x = a.x + dx * {x1}, y = a.y + dy * {x1} {bend1} * lift}}
            local c2 = {{x = a.x + dx * {x2}, y = a.y + dy * {x2} {bend2} * lift}}
            if tiny then
                local bolt = p:flight("SmallHead", a, c1, c2, b, at, ticks, "ShortTrail")
                local hit = p:contact(actor, bolt)
                p:clip("SmallHit", b, hit)
                p:burst("Scatter", b, hit, 5)
            else
                local bolt = p:flight("Missile", a, c1, c2, b, at, ticks)
                local hit = p:contact(actor, bolt)
                p:cue("Hit", b, hit)
            end
        end
    end,{reaction}
}}
"""


def play(title, seed, head, cast, missile, hit, extras, plan, *, card="spell_preview", assess=None, category="PROJECTILE", layout=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--card", default=card)
    parser.add_argument("--target", default="Dreadnaught")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if not Path("plan.luau").exists():
        with open("plan.luau", "x") as f:
            f.write(plan)
    if missile is not None:
        refs = _sprite_refs(head, range(head["gridCols"]))
        missile["spriteRenderer"].update(
            enabled=True, sprite=refs[0], animatedSprites=refs, facingDirection="Quadrant5", sortingOrder=49
        )
    root = {
        "name": args.card,
        "active": True,
        "layer": 0,
        "isRectTransform": False,
        "localPosition": _vec3(),
        "localEulerAngles": _vec3(),
        "localScale": _vec3(1, 1, 1),
        "children": [node for node in [cast, missile, hit, *extras] if node is not None],
    }
    if layout and extras:
        # Unity copies individual emitters for each scheduled track. The catalogue
        # itself must stay dormant, including looping children with playOnAwake.
        library = dict(root, name="Templates", active=False, children=extras)
        root["children"] = [node for node in (cast, missile, hit, library) if node is not None]
    proof = Image.new(
        "RGBA", (max(tex.width for tex in proofs), sum(tex.height + 2 for tex in proofs)), "#383850"
    )
    y = 1
    for tex in proofs:
        proof.alpha_composite(tex, (0, y))
        y += tex.height + 2
    proof.resize((proof.width * 2, proof.height * 2), Image.Resampling.NEAREST).save("cels.png")
    spec = {
        "schemaVersion": "1.0",
        "effectCategory": "SpellVfx",
        "author": "spellsource-art",
        "description": title,
        "root": root,
        "inlineTextures": strips,
        "luauScript": {"apiVersion": 3, "seed": seed, "source": Path("plan.luau").read_text()},
    }
    path = Path("effect.json")
    path.write_text(json.dumps(spec, separators=(",", ":")) + "\n")
    probe = ["--spell-card-id", args.card]

    def run(*argv):
        result = subprocess.run(["spellsource-vfx", *argv], stdout=subprocess.PIPE, text=True, check=False)
        if result.returncode:
            raise SystemExit(result.stdout or "Check the spellsource-vfx diagnostics")
        return json.loads(result.stdout)

    report = run("validate", path, *probe)["luauValidation"]
    Path("coverage.json").write_text(json.dumps(report, indent=2))
    print(
        json.dumps(
            {"missedLines": {p["name"]: (p["coverage"] or {}).get("missed") for p in report["programs"]}}
        )
    )
    metrics = []
    if not args.check:
        shot = run(
            "render",
            path,
            *probe,
            "--category",
            category,
            "--target",
            args.target,
            "--out-dir",
            "review",
            "--frames",
            "12",
            "--review",
            "--json",
        )
        metrics = ["--metrics", shot["metricsPath"]]
        print(
            json.dumps(
                {
                    k: shot["metrics"].get(k)
                    for k in (
                        "playback",
                        "motionFps",
                        "celFps",
                        "contacts",
                        "peakOpaqueActorPct",
                        "afterEndOccupiedPixels",
                        "warnings",
                    )
                }
            )
        )
    result = subprocess.run(
        ["spellsource-vfx", "lint", path, *probe, *metrics], stdout=subprocess.PIPE, text=True, check=False
    )
    if result.returncode not in (0, 1):
        raise SystemExit(result.stdout or "Check spellsource-vfx diagnostics")
    lint = json.loads(result.stdout)
    Path("lint.json").write_text(json.dumps(lint, indent=2))
    if assess and metrics:
        capture = json.loads(Path(shot["metricsPath"]).read_text())
        result = assess(capture, lint)
        Path("splash.json").write_text(json.dumps(result, indent=2))
        print(json.dumps(result))
        if not result["ok"]:
            raise SystemExit("Review splash.json and lint.json")
    elif not lint["ok"]:
        raise SystemExit(json.dumps(lint["issues"]))
    print(
        json.dumps(
            dict(
                cardKey=args.card,
                effectCategory=category,
                target=args.target,
                hierarchyPath=str(path.resolve()),
                hierarchySha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                **({"validateOnly": True} if args.check else {"previewOnly": True}),
                **({"battlefieldStudy": layout} if layout and not args.check else {}),
            )
        )
    )


def strip(name, poses):
    texture = make_sheet(name, poses)
    strips.append(texture)
    return texture


strips = []
proofs = []
