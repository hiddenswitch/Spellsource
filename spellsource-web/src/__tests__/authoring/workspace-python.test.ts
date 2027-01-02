/** @jest-environment node */
import {execFileSync} from "node:child_process";
import os from "node:os";
import {workspacePythonCode, workspacePythonInput, workspacePythonRunner, workspaceBlenderRunner} from "../../server/authoring/workspace-python";

function run(code: string) {
  const runner = workspacePythonRunner.replace('cwd="/workspace"', "cwd=" + JSON.stringify(os.tmpdir()));
  return JSON.parse(execFileSync("python3", ["-I", "-c", runner], {
    input: JSON.stringify({code}) + "\n", encoding: "utf8",
    env: {...process.env, WORKER_SENTINEL: "must stay outside the child"},
  }));
}

test("Python keeps the workspace command order, isolation and limits when VFX is installed", () => {
  const result = run(`
import os, resource, shutil, sys
original = os.defpath + ":/workspace/.gradle/workspace-tools/bin"
assert os.environ["PATH"] == original + ":/opt/spellsource-vfx/bin"
for name in ["python3", "pip", "pip3", "java", "gradle"]:
    assert shutil.which(name) == shutil.which(name, path=original), name
assert "WORKER_SENTINEL" not in os.environ
assert sys.flags.isolated
assert resource.getrlimit(resource.RLIMIT_CPU) == (12, 14)
assert resource.getrlimit(resource.RLIMIT_FSIZE) == (32 << 20, 32 << 20)
print(sum([1, 2, 3]))
`);
  expect(result).toEqual({exitCode:0, output:"6\n", truncated:false, timedOut:false});
  const long = run('print("x" * 20000)');
  expect(long.truncated).toBe(true);
  expect(long.output).toHaveLength(16384);
});

test("ordinary workspace calls receive no VFX code or environment changes", () => {
  const code = "assert 'write_vfx_study' not in globals()";
  expect(workspacePythonCode({code})).toBe(code);
  expect(run(code).exitCode).toBe(0);
  expect(workspacePythonInput.safeParse({code, vfxStudy: "../another-file"}).success).toBe(false);
  expect(() => workspacePythonCode({code: "x".repeat(32000), vfxStudy: "briarheart"})).toThrow("shorter call");
});

test.each([
  ["moon-cut", "actorEvents"],
  ["jade-benediction", "Jade Benediction"],
  ["sunstone-cleave", "Sunstone Cleave"],
  ["glacier-chisel", "Glacier Chisel"],
  ["briarheart", "Briarheart"],
])("only the requested %s source enters a new study folder", (vfxStudy, title) => {
  const request = workspacePythonInput.parse({vfxStudy, code: `
from pathlib import Path
from tempfile import TemporaryDirectory
with TemporaryDirectory() as tmp:
    folder = Path(tmp) / "study"
    script = write_vfx_study(folder)
    assert script == folder / "study.py"
    assert sorted(f.name for f in folder.iterdir()) == ["layered_casts.py", "study.py"]
    for path in folder.iterdir():
        compile(path.read_text(), str(path), "exec")
    assert "${title}" in script.read_text()
    script.write_text("artist edits")
    try:
        write_vfx_study(folder)
        raise AssertionError("An existing folder was reused")
    except FileExistsError:
        assert script.read_text() == "artist edits"
`});
  const code = workspacePythonCode(request);
  expect(workspacePythonInput.parse({code}).code).toBe(code);
  expect(run(code)).toEqual({exitCode: 0, output: "", truncated: false, timedOut: false});
});

const catalogue = [
  ["8th-heaven-formation", "spell_8th_heaven_formation"],
  ["chaos-bolts", "spell_chaos_bolts"],
  ["soundwaves", "spell_soundwaves"],
  ["asteroid-impact", "spell_asteroid_impact"],
  ["lightning-strike", "spell_lightning_strike"],
  ["poison-dart", "spell_poison_dart"],
  ["coin-toss", "spell_coin_toss"],
  ["web-wrap", "spell_web_wrap"],
  ["lunstone", "spell_lunstone"],
  ["earthshake", "spell_earthshake"],
  ["grim-vortex", "spell_grim_vortex"],
  ["winds-grace", "spell_wind_s_grace"],
  ["healing-word", "spell_healing_word"],
];

test.each(catalogue)("the %s starter ships its art, plan and splash checks inside a bounded call", (vfxStudy, id) => {
  const code = workspacePythonCode(workspacePythonInput.parse({vfxStudy, code: `
from pathlib import Path
from tempfile import TemporaryDirectory
with TemporaryDirectory() as tmp:
    script = write_vfx_study(Path(tmp) / "spell")
    assert "${id}" in script.read_text()
    helper = "scene_cast.py" if "from scene_cast import" in script.read_text() else "spell_study.py"
    assert sorted(f.name for f in script.parent.iterdir()) == ["layered_casts.py", helper, "splash_review.py", "study.py"]
    for f in script.parent.iterdir():
        compile(f.read_text(), str(f), "exec")
`}));
  expect(code.length).toBeLessThan(32768 - 2048);
  expect(run(code)).toEqual({exitCode: 0, output: "", truncated: false, timedOut: false});
});

test("a volley can span the lane but cannot hide an oversized hit, missed reset or pitch failure", () => {
  const code = workspacePythonCode({vfxStudy: "chaos-bolts", code: `
import runpy, tempfile
from pathlib import Path
with tempfile.TemporaryDirectory() as tmp:
    folder = write_vfx_study(Path(tmp) / "bolts").parent
    check = runpy.run_path(str(folder / "splash_review.py"))["assess_splash"]
cues = [dict(kind="Flight", ms=start, ticks=7, delivered=True) for start in (83,250)]
cues.append(dict(kind="Contact", ms=833, delivered=True))
m = dict(cues=cues, target="Cat", actorSizePx=32, contacts=1, minHeadPixels=22, clippedFrames=0,
         afterEndOccupiedPixels=0, effectToActorSizeRatio=2.7, warnings=["oversized_effect"])
def frame(ms, span, opaque=0):
    return dict(ms=ms, effectToActorSizeRatio=span, phase="flight" if ms<833 else "impact",
                opaqueActorPct=opaque, targetOffsetPx=[0,0])
frames=[frame(417,2.7),frame(833,1.1,31),frame(1000,.7,14),frame(1500,0)]
lint=dict(issues=[dict(node="Unity",kind="footprint",message="oversized_effect. Check bounds")])
def result():
    return check(dict(metrics=m, frames=frames),lint)
assert result()["ok"] and result()["impactToActor"]==1.1 and result()["peakDuringVolley"]
assert result()["unityWarnings"]==["oversized_effect"]
for key,value in (("effectToActorSizeRatio",1.8),("opaqueActorPct",39),("targetOffsetPx",[1,0])):
    step=frames[-1] if key=="targetOffsetPx" else frames[2]
    old=step[key]
    step[key]=value
    assert not result()["ok"]
    step[key]=old
cues[1]["delivered"]=False
assert not result()["ok"]
cues[1]["delivered"]=True
lint["issues"].append(dict(node="Head",kind="pitch",message="wrong pitch"))
assert result()["issues"]==["wrong pitch"]
`});
  expect(run(code)).toEqual({exitCode: 0, output: "", truncated: false, timedOut: false});
});

const image = process.env.SPELLSOURCE_BLENDER_IMAGE;
const kit = process.env.SPELLSOURCE_KIT_PATH;
const mounts = kit ? [
  "--mount", "type=bind,src="+kit+"/battlefield,dst=/opt/battlefield/tools,readonly",
  "--mount", "type=bind,src="+kit+"/examples,dst=/opt/spellsource-examples,readonly",
] : [];
(image ? test : test.skip)("the offline image renders and reopens a deterministic battlefield with Blender MCP", () => {
  const code = `
import json, sys, subprocess, shutil, resource
import bpy, battlefield as board
assert sys.version_info[:2] == (3,13) and bpy.app.version == (5,2,1)
assert all(shutil.which(name) for name in ("blender", "blender-mcp", "blender-mcp-bridge", "spellsource-vfx"))
assert resource.getrlimit(resource.RLIMIT_FSIZE) == (32 << 20, 32 << 20)
folder = board.init("/workspace/artifacts/court")
subprocess.run([sys.executable, "-I", str(folder/"courtyard.py")], check=True)
scene = folder/"courtyard.blend"
first = json.loads((folder/"layout.json").read_text())
assert first == board.render(scene)
assert len(first["regions"]) == 17 and first["width"] == 512
from PIL import Image
img = Image.open(folder/"colored_sketch.png")
assert img.mode == "RGB" and img.size == (2048,1152)
assert len(set(img.getdata())) > 15 and any(r > g + 20 for r,g,b in img.getdata())
obj, check = board.mcp(scene, ("get_object_detail_summary", {"name":"friendly_hero"}),
    ("execute_blender_code", {"code":"import bpy\\nresult = {'count':len(bpy.data.collections['GameplayAnchors'].objects)}"}))
assert obj["result"]["name"] == "friendly_hero" and check["result"]["count"] == 17

# Reopen packed art, reproject all the actual collider centers, then substitute a painting.
from pathlib import Path
from math import dist
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view
assets = Path("/opt/battlefield/tools")
examples = Path("/opt/spellsource-examples")
assert json.loads((examples/"custom-mechanic-and-card/references/minion_cinderplate_sentinel.json").read_text())["type"] == "MINION"
assert (examples/"spellsource-art/references/ember-recall.luau").is_file()
assert (examples/"catalogue/weapon_silvershot_pistol.json").is_file()
views = board.unity_views()
assert len(views) >= 15 and views[0]["name"] == "1920x1080" and views[0]["span"] > 367
assert (assets/"starter/safe-regions.aseprite").stat().st_size > 1000
import jaggies
guide = board.scale_guide()
assert guide["person_cm"] == 170 and guide["physical_px"] == 120 and guide["native_px"] == 60
assert guide["native_seat_width"] == 40 and guide["visible_native"] == (0,30,960,570)
for size in [(512,288), (960,600), (1024,576)]:
    zoom = board.scale_guide("2048x1152", canvas=size)
    assert zoom["native_px"] == 60 and zoom["physical_px"] == 180
    assert zoom["sprite_pitch"] == zoom["background_pitch"] == 3
assert board.scale_guide(canvas=(1024,576))["visible_native"] == (32,18,992,558)
assert jaggies.scan(assets/"starter/safe-regions.png")["width"] == 960
assert not __import__("os").access(assets,__import__("os").W_OK)
plain = folder/"plain.png"
img = Image.new("RGB",(512,288))
img.save(plain)
manifest = folder/"original.json"
manifest.write_text(json.dumps(dict(layout=first,artPath=str(folder/"old.png"))))
retouched = board.retouch(manifest,plain,folder/"retouched.json")
assert json.loads(Path(retouched).read_text())["artSha256"] == __import__("hashlib").sha256(plain.read_bytes()).hexdigest()
bpy.ops.wm.open_mainfile(filepath=str(assets/"starter/board.blend"), load_ui=False, use_scripts=False)
assert all(img.packed_file for img in bpy.data.images if img.type == "IMAGE")
assert len(bpy.data.collections["GameplayAnchors"].objects) == 17
for view in views:
    snap = json.loads((assets / "boards" / (view["name"]+".json")).read_text())
    path = board.from_unity("/workspace/artifacts/"+view["name"],snapshot=view["name"])
    scene = bpy.context.scene
    hits = bpy.data.collections["Unity · Collision boxes"].objects
    assert len(hits) == len(snap["geometry"]["boxes"])
    assert len(bpy.data.collections["Unity · Visible sprites"].objects) == len(snap["geometry"]["billboards"])
    for side, label in (("friendly","Local"),("enemy","Opposing")):
        for index, slot in enumerate(snap["slots"][side],1):
            name = label+" Battlefield/Minion "+str(index)+" "
            box = next(o for o in hits if o["unity_path"].startswith(name))
            p = world_to_camera_view(scene,scene.camera,box.location)
            assert dist((p.x*view["width"],p.y*view["height"]),slot)<.2, (name,view,p,slot)
    if view["name"]=="2560x1440":
        assert board.shot(path).stat().st_size <= 2*1024*1024
    if view["name"]=="1280x720":
        assert board.shot(path,collision=True,overview=True).stat().st_size > 1000
        assert len(board.render(path)["regions"]) == 17
replacement = board.from_unity("/workspace/artifacts/replacement",snapshot="sparse",background=folder/"colored_sketch.png")
assert board.shot(replacement).stat().st_size > 1000
# Full city pitch. Prove that the real EXR and PNG pass through sandbox size and memory limits.
bpy.ops.wm.open_mainfile(filepath=str(folder/"courtyard.blend"),load_ui=False,use_scripts=False)
bpy.context.scene.render.resolution_x, bpy.context.scene.render.resolution_y = 3840, 2400
big = folder / "city.blend"
bpy.ops.wm.save_as_mainfile(filepath=str(big))
city = board.render(big)
assert (city["width"],city["height"]) == (960,600)
assert Image.open(folder/"colored_sketch.png").size == (3840,2400)
print("passed")
`;
  const response = JSON.parse(execFileSync("docker", ["run","--rm","-i","--network","none","--read-only",
    "--cap-drop","ALL","--cpus","2","--memory","3g","--tmpfs","/tmp:rw,exec,size=128m,mode=1777",
    "--tmpfs","/workspace:rw,size=128m,uid=1000,gid=1000","--entrypoint","python3",
    ...mounts, image!, "-I","-c",workspaceBlenderRunner], {input: JSON.stringify({code})+"\n",encoding:"utf8",timeout:90000}));
  expect(response).toMatchObject({exitCode:0, timedOut:false, output:expect.stringContaining("passed")});
}, 95000);
