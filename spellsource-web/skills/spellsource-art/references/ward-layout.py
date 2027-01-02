from pathlib import Path
from subprocess import run
import json

d = Path("/workspace/artifacts/vfx/ward")
d.mkdir(parents=True, exist_ok=True)
layout = {
    "luauScript": {"source": """
return function(ctx)
    local dock = ctx.is_battlefield and "above_stats" or "middle_band"
    return {
        elements = {iconTray = {dock = dock}},
        trayIcons = {{id = "ward", sprite = "TideMark", order = 1}}
    }
end"""},
    "proceduralSprites": [{
        "name": "TideMark", "width": 9, "height": 9, "frameCount": 1,
        "source": """
return function(frame)
    for y = 0, 8 do
        local half = math.min(y, 8 - y)
        canvas.line("front", 4-half, y, 4+half, y, 42, 43, 98, 255)
        if half >= 1 then
            canvas.line("front", 5-half, y, 3+half, y, 74, 222, 232, 255)
        end
    end
    canvas.line("front", 4, 3, 4, 5, 255, 255, 234, 255)
end"""
    }]
}
raw = json.dumps(layout)
(d / "layout.json").write_text(raw)
run(["spellsource-vfx", "validate", "--card-layout", "-", "--proof", d / "mark.png"],
    input=raw, text=True, check=True)
