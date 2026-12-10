"""Package rendered Unity UI layers, catalogue class palettes and sprite dimensions.

In a disposable Spellsource Unity checkout, copy ExportLargeCardLayers.cs into
Assets/Scripts/Editor. Export Assets/Prefabs/Pixel/Large Card.prefab from
6f273675 (blob fa47390248499c12dab161d667ff151fa4c54337) to an asset path. Run

  CARD_FACE_PREFAB=Assets/... CARD_FACE_LAYER_DIR=/tmp/card-face-layers \
    Unity -batchmode -projectPath . -executeMethod ExportLargeCardLayers.Export -quit
  python3 bake.py /tmp/card-face-layers

Requires Pillow. These are the layers of the authored card editor and collection
prefab in the December 8 AGY capture, before the subsequent rarity-tray revision.
"""
import base64
import io
import json
import sys
from pathlib import Path

from PIL import Image

web = Path(__file__).resolve().parents[2]
output = web / "src/lib/card-face"
source = Path(sys.argv[1])


def png(image):
    stream = io.BytesIO()
    image.save(stream, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(stream.getvalue()).decode()


def save(filename, data):
    (output / filename).write_text(json.dumps(data, separators=(",", ":")) + "\n")


layers = []
icons = {}
for file in sorted(source.glob("*.txt"), key=lambda path: int(path.stem) if path.stem.isdigit() else -1):
    if not file.stem.isdigit():
        continue
    path, *tints = file.read_text().splitlines()
    name = path.split("/")[-1]
    if name == "Outline for 0":
        continue
    layer = file.with_suffix(".png")
    if layer.exists():
        image = Image.open(layer).convert("RGBA")
        box = image.getbbox()
        if box:
            x, y, right, bottom = box
            image = image.crop(box).resize(((right-x)//2, (bottom-y)//2), Image.Resampling.NEAREST)
            layers.append(dict(name=name,x=x//2,y=y//2,w=image.width,h=image.height,
                               tint=tints[0] if tints else "",src=png(image)))
    icon = source / ("icon-" + file.stem + ".png")
    if icon.exists() and "/Icon Tray/" in path:
        image = Image.open(icon).convert("RGBA")
        tray = Image.open(source / ("tray-" + file.stem + ".png"))
        x, y = map(int, (source / ("tray-" + file.stem + ".txt")).read_text().split())
        box = tray.getbbox()
        cropped = tray.crop(box)
        cropped = cropped.resize((cropped.width//2, cropped.height//2), Image.Resampling.NEAREST)
        icons[name] = dict(w=image.width*2,h=image.height*2,x=box[0]//2-x,y=box[1]//2-y,
                           imageWidth=cropped.width,imageHeight=cropped.height,src=png(cropped))
save("prefab-layers.json", layers)
save("prefab-icons.json", icons)


def rgb(color):
    return "#" + "".join(f"{round(color[c]*255):02x}" for c in "rgb")


palettes = {}
for project in ("spellsource-game", "spellsource-cards-git"):
    for file in (web.parent / project).rglob("class_*.json"):
        card = json.loads(file.read_text())
        art = card.get("art", {})
        if card.get("type") == "CLASS" and art.get("primary"):
            colors = {k: rgb(v) for k,v in art.items() if k in ("primary","secondary","highlight","shadow")}
            colors["body"] = rgb(art.get("body", {}).get("vertex", dict(r=1,g=1,b=1)))
            palettes[card["heroClass"]] = colors
save("prefab-palettes.json", dict(sorted(palettes.items())))
sizes = {f.stem: Image.open(f).size for f in (web / "public/static/card-images/art").rglob("*.png")}
save("portrait-sizes.json", dict(sorted(sizes.items())))
