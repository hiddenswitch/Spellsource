"""Exercise each supported square sprite size against a running Unity capture worker.

Usage: python3 check_pixel_pitch.py http://localhost:8096 /tmp/hand-pixel-audit
Requires Pillow. The audit writes a labeled contact sheet and the measured framebuffer
pitch of every source sprite. Source textures use the same center marks at every size.
"""
import base64
import csv
import hashlib
import io
import json
import sys
import urllib.request
from pathlib import Path

from PIL import Image, ImageDraw, ImageChops

swatches = [(247, 5, 247, 255), (4, 251, 239, 255), (241, 245, 3, 255), (9, 242, 31, 255)]
endpoint = sys.argv[1].rstrip("/") + "/render"
output = Path(sys.argv[2])
output.mkdir(parents=True, exist_ok=True)
rows = []
sheet = Image.new("RGB", (16 * 58, 32 * 88), "#28242e")
draw = ImageDraw.Draw(sheet)
# The Workshop accepts one megapixel of decoded artwork, so 1024 is its largest square.
for size in range(2, 1025, 2):
    source = Image.new("RGBA", (size, size), (79, 52, 116, 255))
    brush = ImageDraw.Draw(source)
    brush.rectangle((0, 0, size - 1, size - 1), outline=(163, 141, 186, 255))
    center = size // 2 - 1
    for i, color in enumerate(swatches):
        source.putpixel((center + i % 2, center + i // 2), color)
    data = io.BytesIO()
    source.save(data, format="PNG")
    png = data.getvalue()
    key = hashlib.sha256(png).hexdigest()
    payload = {"spritePng": base64.b64encode(png).decode(), "entity": {
        "id": 1, "cardId": "spell_pixel_grid", "name": "Pixel grid", "description": "Deal 2 damage.",
        "cardType": "SPELL", "entityType": "CARD", "art": {"sprite": {"named": "/art/" + key + ".png"}},
    }}
    req = urllib.request.Request(endpoint, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as response:
        card = Image.open(io.BytesIO(response.read())).convert("RGBA")
    # Compare the exact output colors, which also detects bilinear filtering.
    channels = card.split()
    for color in swatches:
        parts = [channel.point(lambda v, want=want: 255 if v == want else 0) for channel, want in zip(channels, color)]
        mask = ImageChops.darker(ImageChops.darker(parts[0], parts[1]), ImageChops.darker(parts[2], parts[3]))
        bounds = mask.getbbox()
        if bounds is None:
            raise AssertionError(f"{size}px source: missing center texel {color}")
        pitch = (bounds[2] - bounds[0], bounds[3] - bounds[1])
        # 100 canvas units / 50 atlas PPU × 4 physical capture pixels per canvas unit.
        if pitch != (8, 8) or mask.histogram()[255] != 64:
            raise AssertionError(f"{size}px source: expected 8×8 framebuffer pixels per texel, found {pitch} at {bounds}")
    rows.append((size, *pitch))
    index = len(rows) - 1
    x, y = index % 16 * 58, index // 16 * 88
    tile = card.resize((46, 70), Image.Resampling.NEAREST)
    sheet.paste(tile, (x, y), tile)
    draw.text((x, y + 70), str(size), fill="white")
    if size in (2, 16, 32, 48, 64, 96, 128, 256, 512, 1024):
        card.save(output / f"card-{size}.png")
with (output / "physical-texel-pitch.csv").open("w") as f:
    writer = csv.writer(f)
    writer.writerow(("source_size", "physical_texel_width", "physical_texel_height"))
    writer.writerows(rows)
sheet.save(output / "all-square-sprites.png")
print(f"{len(rows)} captures verified at 8×8 physical pixels per source texel.")
