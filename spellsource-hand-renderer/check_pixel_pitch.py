"""Capture each supported square sprite in the hand as an illustration and a spell.

Usage: python3 check_pixel_pitch.py http://localhost:8096 /tmp/hand-pixel-audit
Requires Pillow. The CSV records actual framebuffer measurements. The contact sheets
show the 10% rules matte on illustrations and on live spell portraits.
"""
import base64
import csv
import hashlib
import io
import json
import sys
import urllib.request
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

endpoint = sys.argv[1].rstrip("/") + "/render"
output = Path(sys.argv[2])
output.mkdir(parents=True, exist_ok=True)
swatches = [(247, 5, 247, 255), (4, 251, 239, 255), (241, 245, 3, 255), (9, 242, 31, 255)]
fixture = Path(__file__).resolve().parents[1] / "spellsource-web/src-dev/stories/card-fixtures.json"
spark = next(card["cardDesc"] for card in json.loads(fixture.read_text()) if card["cardKey"] == "spell_index_spark")
effect = json.loads(spark["art"]["particleHierarchyJson"])
system = effect["root"]["particleSystem"]
system["main"].update(
    startLifetime={"mode": "Constant", "constant": 2},
    startSpeed={"mode": "Constant", "constant": 0},
    startSize={"mode": "Constant", "constant": 0.01}, loop=True, duration=2,
)
for module in ("shape", "noise", "velocityOverLifetime", "sizeOverLifetime", "colorOverLifetime"):
    system[module]["enabled"] = False
# Exactly one opaque burst. Two overlapping particles at 10% would composite to 19%.
system["emission"]["rateOverTime"] = {"mode": "Constant", "constant": 0}
system["emission"]["bursts"] = [{"time": 0, "minCount": 1, "maxCount": 1, "cycleCount": 1, "probability": 1}]


def render(source, kind):
    buf = io.BytesIO()
    source.save(buf, format="PNG")
    raw = buf.getvalue()
    encoded = base64.b64encode(raw).decode()
    art = {}
    body = {"entity": {
        "id": 1, "cardId": "spell_pixel_grid", "name": "Pixel grid", "manaCost": 1,
        "description": "Deal 2 damage.", "cardType": "SPELL", "entityType": "CARD", "art": art,
    }}
    if kind == "effect":
        effect["inlineTextures"][0]["base64Png"] = encoded
        art["particleHierarchyJson"] = json.dumps(effect)
    else:
        art["sprite"] = {"named": "/art/" + hashlib.sha256(raw).hexdigest() + ".png"}
        body["spritePng"] = encoded
    req = urllib.request.Request(endpoint, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as response:
        return Image.open(io.BytesIO(response.read())).convert("RGBA")


def validate(card, control, kind, size):
    # The 124x190 hand face is captured at 4x. Both portraits can extend behind
    # the rules. A live effect is confined to the inner Glass rect.
    bands = [(0, 660, 496, 760), (0, 0, 496, 16), (0, 0, 16, 760), (480, 0, 496, 760)]
    if kind == "effect":
        bands.extend([(0, 0, 496, 140), (0, 140, 48, 660), (448, 140, 496, 660)])
    for band in bands:
        delta = ImageChops.difference(card.crop(band), control.crop(band))
        if any(channel.getbbox() for channel in delta.split()):
            raise AssertionError(f"Artwork escaped the portrait into {band}")
    # A solid source at 10% over the glass (alpha 210) adds 4.5 alpha levels.
    # Verify the whole rules band and a clear point under the glyphs. A hard
    # clip would also keep the lettering clean, but would fail the second check.
    rules = (48, 568, 464, 660)
    alpha = ImageChops.difference(card.crop(rules).getchannel("A"), control.crop(rules).getchannel("A"))
    if alpha.getextrema()[1] > 6:
        raise AssertionError("Portrait exceeds the 10% matte behind the rules")
    if size >= 64 and not 4 <= alpha.getpixel((156 - rules[0], 620 - rules[1])) <= 5:
        raise AssertionError("Expected visible 10% portrait ink below the text")
    channels = card.split()
    for color in swatches:
        parts = [channel.point(lambda v, want=want: 255 if v == want else 0) for channel, want in zip(channels, color)]
        mask = ImageChops.darker(ImageChops.darker(parts[0], parts[1]), ImageChops.darker(parts[2], parts[3]))
        bounds = mask.getbbox()
        if bounds is None:
            raise AssertionError(f"Missing probe texel {color}")
        pitch = (bounds[2] - bounds[0], bounds[3] - bounds[1])
        # 100 reference PPU / 50 frame PPU × 4 framebuffer pixels per canvas unit.
        if pitch != (8, 8) or mask.histogram()[255] != 64:
            raise AssertionError(f"Expected one 8×8 block of {color}, found {pitch} at {bounds}")
    return pitch


for kind in ("assigned", "effect"):
    control = render(Image.new("RGBA", (2, 2)), kind)
    rows = []
    sheet = Image.new("RGB", (16 * 58, 32 * 88), "#28242e")
    draw = ImageDraw.Draw(sheet)
    # The Workshop accepts one megapixel of decoded artwork, so 1024 is its largest square.
    for size in range(2, 1025, 2):
        source = Image.new("RGBA", (size, size), (79, 52, 116, 255))
        ImageDraw.Draw(source).rectangle((0, 0, size - 1, size - 1), outline=(163, 141, 186, 255))
        center = size // 2 - 1
        probe_y = min(size - 2, 28) if kind == "assigned" else center
        for i, color in enumerate(swatches):
            source.putpixel((center + i % 2, probe_y + i // 2), color)
        card = render(source, kind)
        try:
            pitch = validate(card, control, kind, size)
        except AssertionError as error:
            card.save(output / f"failed-{kind}-{size}.png")
            raise AssertionError(f"{kind} {size}px: {error}") from error
        rows.append((size, *pitch))
        index = len(rows) - 1
        x, y = index % 16 * 58, index // 16 * 88
        tile = card.resize((46, 70), Image.Resampling.NEAREST)
        sheet.paste(tile, (x, y), tile)
        draw.text((x, y + 70), str(size), fill="white")
        if size in (2, 16, 32, 48, 64, 96, 128, 256, 512, 1024):
            card.save(output / f"{kind}-{size}.png")
    with (output / f"{kind}-pitch.csv").open("w") as f:
        writer = csv.writer(f)
        writer.writerow(("source_size", "physical_texel_width", "physical_texel_height"))
        writer.writerows(rows)
    sheet.save(output / f"{kind}-matrix.png")
    print(f"{kind}: {len(rows)} rendered sizes with the correct pitch and clear card chrome.", flush=True)
