"""Editable melee timing study. Run once, edit cels/*.aseprite, run again."""
import hashlib
import json
import os
from pathlib import Path

from PIL import Image
from layered_casts import Cel, make_sheet, palette, proofs

os.chdir(Path(__file__).resolve().parent)
ink = palette(w="fffada", l="94fbff", m="50b8ed", d="6751ac", p="f08dd3")


def sweep(radius):
    # Separate poses at each size. A clear inner edge, a single trailing
    # filament and a few broken reflections leave the defender visible.
    frames = [Cel(radius * 2 + 3, ink) for _ in range(5)]
    r = radius
    mid = round(.55 * r)
    low = round(.22 * r)
    frames[0].star(r - 3, r - 3, 2, 3)
    frames[0].line("m", (1, low), (mid, mid))
    frames[1].shape("m", (-r, -mid), (-2, 0), (mid, mid), (r, r), (mid, low), (0, -2))
    frames[1].line("w", (-r, -mid), (0, 0), (mid, mid), (r, r))
    frames[1].star(0, 0, 3, 5)
    frames[2].line("d", (-r, -mid), (0, -low), (mid, 2))
    frames[2].line("l", (-r, -mid), (-low, -1), (low, low))
    frames[2].line("w", (-r, -mid), (-mid, -low))
    frames[2].dot("l", mid, r - 2)
    frames[2].stamp(-mid, low + 1, "mw", "l.")
    frames[2].stamp(low, -low, "wm", ".l")
    frames[3].line("m", (-r, -mid), (-mid, -low - 1))
    frames[3].star(-r + 2, -mid, 2, 2)
    for x, y in [(-mid, mid), (mid, -mid)]:
        frames[3].dot("w", x, y)
        frames[3].dot("p", x + 1, y - 1)
        frames[4].dot("d", x + (1 if x > 0 else -1), y)
    frames[4].dot("l", -r + 1, -mid)
    return frames


glint = [Cel(11, ink) for _ in range(3)]
glint[0].dot("l", 0, 0)
glint[1].star(0, 0, 3, 5)
glint[2].star(0, 0, 2, 2)
sheets = [make_sheet("Glint", glint), make_sheet("Nick", sweep(7)), make_sheet("Cut", sweep(13))]
program = """return {
    plan_launch = function(ctx, p)
        local target = ctx.targets[1]
        local small = target.height_px < 30
        p:clip("Glint", ctx.source.cast, 0)
        local impact = p:contact(target, 2)
        p:clip(if small then "Nick" else "Cut", target.torso, impact - 1)
        p:offset(target, {x = 0, y = if small then 1 else 2}, impact, 2)
    end
}"""
# Keep the ordinary lunge. Switch to replace for a ranged, stationary slash.
spec = {"actorEvents": {"attack": {"mode": "augment", "hierarchy": {
    "schemaVersion": "1.0", "effectCategory": "SpellVfx", "root": {"name": "MoonCut"},
    "inlineTextures": sheets, "luauScript": {"apiVersion": 3, "source": program},
}}}}
out = Path("actor.json")
out.write_text(json.dumps(spec, indent=2) + "\n")
proof = Image.new("RGBA", (max(p.width for p in proofs), sum(p.height + 2 for p in proofs)), "#312442")
y = 1
for strip in proofs:
    proof.alpha_composite(strip, (0, y))
    y += strip.height + 2
proof.resize((proof.width * 4, proof.height * 4), Image.Resampling.NEAREST).save("cels.png")
print(json.dumps({"hierarchyPath": str(out.resolve()), "hierarchySha256": hashlib.sha256(out.read_bytes()).hexdigest()}))
