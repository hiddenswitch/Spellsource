"""After copying the Unity fixture JSON into boards/, run with Blender's Python and Aseprite on PATH."""
import json
from pathlib import Path
import subprocess
import tempfile
import unity_board as u

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "starter"


def guides(board):
    w,h = board["width"],board["height"]
    pitch = h / (100 * board["camera"]["orthoSize"])
    width, height = round(w/pitch), round(h/pitch)
    slots = {}
    def diamond(x,y,dx,dy):
        x,y = round(x/pitch), round(height-y/pitch)
        return [(x-dx,y),(x,y-dy),(x+dx,y),(x,y+dy)]
    for side in u.SIDES:
        slots[side+"_minions"] = [diamond(x,y,21,12) for x,y in board["slots"][side]]
        slots[side+"_hero"] = [diamond(*board["anchors"][side+"_hero"],22,11)]
    controls = []
    for name,(x,y,*extent) in board["anchors"].items():
        if name.endswith(("_minion_lane","_hero")):
            continue
        if not extent:
            role = name.split("_",1)[-1]
            extent = {"hand":(156,76),"graveyard":(34,52),"hero_power":(38,38),
                      "weapon":(38,38),"deck":(42,30)}.get(role,(48,48))
            # Above fallback sizes were measured at two display pixels per texel.
            extent = [n * pitch / 2 for n in extent]
        dx,dy = (n / (2*pitch) for n in extent)
        x,y = x/pitch,height-y/pitch
        controls.append([(min(width-1,max(0,round(x+i*dx))),min(height-1,max(0,round(y+j*dy)))) for i,j in ((-1,-1),(1,-1),(1,1),(-1,1))])
    return dict(width=width,height=height,slots=slots,reserve=u.safe_areas(width,height),controls=controls)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp)/"guides.json"
        path.write_text(json.dumps(guides(u.read("widest"))))
        subprocess.run(["aseprite","-b","--script-param",f"guides={path}",
                        "--script-param",f"outfile={OUT}/safe-regions.aseprite",
                        "--script-param",f"proof={OUT}/safe-regions.png",
                        "--script",str(ROOT/"safe-regions.lua")],check=True)
        u.build(Path(temp)/"board.blend").replace(OUT/"board.blend")
