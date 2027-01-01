"""The native tests run against a local built player or the configured renderer service."""
import base64
import io
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest
from PIL import Image

from spellsource_art_mcp.vfx_builder import (
    _validate_hierarchy_fixed_gradients_and_ppu,
    art_vfx_build_spell_hierarchy,
)

ROOT = Path(__file__).resolve().parents[3]
ASSETS = ROOT / "spellsource-web/skills/spellsource-art/assets"
REFERENCES = ASSETS.parent / "references"
CLI = ROOT / "spellsource-authoring-sandbox/vfx/spellsource-vfx"
NATIVE = os.environ.get("SPELLSOURCE_UNITY_RENDERER_BIN") or os.environ.get("SPELLSOURCE_VFX_RENDERER_URL")
native = pytest.mark.skipif(not NATIVE, reason="Set SPELLSOURCE_UNITY_RENDERER_BIN to run the Unity player")


def library(name, **params):
    return dict(name=name, aseprite_base64=base64.b64encode((ASSETS / (name + ".aseprite")).read_bytes()).decode(),
                **params)


def spec(category="PROJECTILE", *sprites, **params):
    return art_vfx_build_spell_hierarchy(effect_category=category, sprites=list(sprites),
                                         **params)["particleHierarchySpec"]


def cels(node):
    return [r["frameIndex"] for r in node["particleSystem"]["textureSheetAnimation"]["sprites"]]


def test_tagged_arcane_sheet_has_distinct_roles_and_a_short_world_wake():
    cast, bolt, hit = spec("PROJECTILE", library("spell_arcane_missile"), duration_seconds=.8)["root"]["children"]
    assert cels(cast) == [0, 2, 3]
    assert [r["frameIndex"] for r in bolt["spriteRenderer"]["animatedSprites"]] == [4, 5, 6, 7]
    assert cels(bolt) == [8, 9, 10, 11]
    assert cels(hit) == [12, 13, 14, 15]
    main = bolt["particleSystem"]["main"]
    assert main["simulationSpace"] == "World"
    assert main["startLifetime"]["constant"] < hit["particleSystem"]["main"]["duration"]
    assert main["startSize"]["constant"] == 20 / 50
    assert main["startColor"]["color"] == dict(r=1, g=1, b=1, a=1)
    with pytest.raises(ValueError, match="at least 0.6"):
        spec(duration_seconds=.4)


def test_directional_atlas_can_supply_the_body_or_sit_under_an_animated_core():
    cast, missile, hit = spec()["root"]["children"]
    head = missile["spriteRenderer"]
    assert head["facingDirection"] == "Quadrant5"
    assert len(head["animatedSprites"]) == 10
    assert missile["missileView"]["m_Speed"] == 6
    assert hit["particleSystem"]["main"]["duration"] == pytest.approx(5 / 12, abs=1e-6)
    smoke, cinders = hit["children"]
    assert smoke["particleSystem"]["main"]["gravityModifier"]["constant"] < 0
    assert cinders["particleSystem"]["main"]["gravityModifier"]["constant"] > 0
    assert cels(spec(duration_seconds=.8)["root"]["children"][2]) == [0, 1, 3, 4]
    sparks, = missile["children"]
    assert sparks["name"] == "Sparks"
    assert sparks["particleSystem"]["main"]["simulationSpace"] == "World"
    layered = spec("PROJECTILE", library("spell_arcane_missile"))["root"]["children"][1]
    flame = next(c for c in layered["children"] if c["name"] == "Flame")["spriteRenderer"]
    assert flame["sortingOrder"] < layered["spriteRenderer"]["sortingOrder"]
    assert flame["facingDirection"] == "Quadrant5"
    assert len(flame["animatedSprites"]) == 10

    png = io.BytesIO()
    Image.new("RGBA", (48, 120), (255, 0, 0, 255)).save(png, "PNG")
    clip = dict(role="head", directional=True, name="bolt", grid_cols=2, grid_rows=5,
                base64_png=base64.b64encode(png.getvalue()).decode())
    custom = spec("PROJECTILE", clip)["root"]["children"][1]["spriteRenderer"]
    assert custom["facingDirection"] == "Quadrant5"
    assert [r["frameIndex"] for r in custom["animatedSprites"]] == list(range(10))
    for invalid in [dict(clip, role="wake"), dict(clip, frame_count=9)]:
        with pytest.raises(ValueError, match="five equal clips"):
            spec("PROJECTILE", invalid)


def test_arcane_and_ember_have_distinct_native_silhouettes_in_each_direction():
    def masks(data, name):
        tex = next(item for item in data["inlineTextures"] if item["name"] == name)
        with Image.open(io.BytesIO(base64.b64decode(tex["base64Png"]))) as strip:
            assert strip.size == (240, 24)
            return [strip.getchannel("A").crop((x, 0, x+24, 24)).tobytes() for x in range(0, 240, 24)]

    crystal = masks(spec("PROJECTILE", library("spell_arcane_missile")), "pixel_crystal")
    fire = masks(spec(), "pixel_head")
    for a, b in zip(crystal, fire):
        assert set(a) == set(b) == {0, 255}
        assert sum(x != y for x, y in zip(a, b)) >= 24


def test_mix_besprited_tags_with_padded_png_without_duplication_or_tint():
    png = io.BytesIO()
    Image.new("RGBA", (32, 24), (100, 2, 6, 255)).save(png, "PNG")
    head = dict(role="head", name="comet", base64_png=base64.b64encode(png.getvalue()).decode(),
                grid_cols=2, grid_rows=2, frame_count=3)
    library_cast = library("spell_arcane_missile", role="cast", tag="missile_cast_flare")
    library_hit = library("spell_arcane_missile", role="hit", tag="missile_hit_burst")
    built = spec("PROJECTILE", library_cast, head, library_hit, duration_seconds=.8)
    assert len(built["inlineTextures"]) == 3  # Shared arcane atlas, PNG and the generated wake
    cast, bolt, hit = built["root"]["children"]
    assert cels(cast)[0] == 0 and cels(hit)[-1] == 15
    refs = bolt["spriteRenderer"]["animatedSprites"]
    assert [r["spriteName"] for r in refs] == ["comet_0", "comet_1", "comet_2"]
    refs[-1]["frameIndex"] = 4
    with pytest.raises(ValueError, match="unresolved inline cel"):
        _validate_hierarchy_fixed_gradients_and_ppu(built)
    with pytest.raises(ValueError, match="repeated"):
        spec("PROJECTILE", head, head)
    with pytest.raises(ValueError, match="divide evenly"):
        spec("PROJECTILE", dict(head, grid_cols=3))
    with pytest.raises(ValueError, match="unknown tag"):
        spec("PROJECTILE", dict(library_hit, tag="unknown"))


def test_aura_uses_one_shell_and_impact_has_no_flight():
    status = spec("STATUS_AURA", library("status_frozen_ice"))
    assert status["effectCategory"] == "OngoingStatus"
    root = status["root"]
    assert cels(root) == [5]
    assert root["particleSystem"]["main"]["loop"]
    assert root["particleSystem"]["emission"]["bursts"][0]["maxCount"] == 1
    impact = spec("AOE_NOVA", library("spell_frost_nova"))["root"]
    assert impact["missileView"] is None
    assert not impact["particleSystem"]["main"]["loop"]
    assert impact["particleSystem"]["main"]["startSize"]["constant"] == 96 / 50
    ring, left, right = impact["children"]
    assert cels(ring) == [4]
    assert ring["particleSystem"]["main"]["duration"] == pytest.approx(1 / 12, abs=1e-6)
    assert cels(left) == cels(right) == [0, 1, 2, 3]
    assert left["localPosition"]["x"] < 0 < right["localPosition"]["x"]


def render(path, hierarchy, *args):
    run = subprocess.run([sys.executable, str(CLI), "render", "-", "--name", "capture",
                          "--json", "--out-dir", str(path), *args],
                         input=json.dumps(hierarchy), text=True, capture_output=True, timeout=65)
    assert run.returncode == 0, run.stderr
    data = json.loads(run.stdout)
    assert data["renderer"] == "unity-headless"
    return data


@native
@pytest.mark.parametrize("category,name", [
    ("PROJECTILE", None), ("PROJECTILE", "spell_arcane_missile"), ("IMPACT", "spell_buff_applied"),
    ("AOE_NOVA", "spell_frost_nova"), ("STATUS_AURA", "status_frozen_ice"),
    ("STATUS_AURA", "status_enchanted_aura"), ("STATUS_AURA", "status_shroud_veil"),
])
def test_live_renderer_contact_sheet_does_not_retime_animation(tmp_path, category, name):
    data = spec(category, library(name)) if name else spec(category)
    result = render(tmp_path, data, "--frames", "4")
    metrics = result["metrics"]
    assert metrics["warnings"] == []
    assert metrics["texelToScreenRatio"] == 1
    assert metrics["afterEndOccupiedPixels"] == 0
    assert sum(f["inFilmstrip"] for f in result["frames"]) == 4
    status = category == "STATUS_AURA"
    frames = result["frames"]
    assert metrics["motionFps"] == 60 and metrics["celFps"] == 12
    samples = 60 if category == "PROJECTILE" else 50
    expected = [round(i * 1000 / 60) for i in range(samples+1)]
    if status:
        expected.append(round((samples+5) * 1000 / 60))
    assert [f["ms"] for f in frames] == expected
    if status:
        assert metrics["loopSeamChangedPixels"] == 0
        assert metrics["peakOpaqueActorPct"] < 35
    with Image.open(result["animatedWebpPath"]) as animation:
        # WebP may coalesce identical held poses.
        assert animation.n_frames > 1
        total = 0
        for i in range(animation.n_frames):
            animation.seek(i)
            animation.load()
            assert animation.info["duration"] >= 16
            total += animation.info["duration"]
        assert total == round((samples + int(not status)) * 1000 / 60)
    if category == "PROJECTILE":
        assert metrics["visibleFlightFrames"] == 6
        assert 110 <= metrics["minHeadPixels"] <= metrics["peakHeadPixels"] <= 200
        flight = [f for f in frames if f["headPixels"]]
        assert [f["ms"] for f in flight] == expected[5:35]
        assert [f["headCel"] for f in flight] == [i // 5 for i in range(30)]
        assert len({round(f["headCenterPx"][0]) for f in flight}) == 30
        assert metrics["totalFlightTravelPx"] > 90
        assert metrics["peakImpactPixels"] > metrics["castPixels"] > 0
        assert metrics == render(tmp_path, data, "--frames", "9")["metrics"]


@native
def test_unusual_pitch_and_short_window_raise_specific_warnings(tmp_path):
    data = spec(duration_seconds=1.2)
    assert render(tmp_path, data)["frames"][-1]["ms"] == 1167
    data["root"]["children"][1]["localScale"]["x"] = 2
    result = render(tmp_path, data, "--duration", ".4", "--target", "Cat")
    assert {"non_native_pitch", "missing_impact"} <= set(result["metrics"]["warnings"])
    assert result["metrics"]["target"] == "Cat"


@native
def test_full_wake_cannot_conceal_a_transparent_head(tmp_path):
    data = spec()
    sheet = next(t for t in data["inlineTextures"] if t["name"] == "pixel_head")
    png = io.BytesIO()
    Image.new("RGBA", (240, 24)).save(png, "PNG")
    sheet["base64Png"] = base64.b64encode(png.getvalue()).decode()
    result = render(tmp_path, data)
    assert "missing_projectile_head" in result["metrics"]["warnings"]
    assert result["metrics"]["visibleFlightFrames"] == 0
    assert any(f["occupiedPixels"] > 0 and f["phase"] == "flight" and f["ms"] >= 300 for f in result["frames"])


@native
@pytest.mark.parametrize("arcane", [False, True])
def test_compact_burst_opens_around_cat_without_resampling_the_head(tmp_path, arcane):
    sprites = [library("spell_arcane_missile")] if arcane else []
    full = spec("PROJECTILE", *sprites)
    compact = spec("PROJECTILE", *sprites, fit_actor="Cat")
    assert full["root"]["children"][1]["spriteRenderer"] == compact["root"]["children"][1]["spriteRenderer"]
    args = ("--caster", "Floating Eye", "--target", "Cat")
    assert "oversized_effect" in render(tmp_path, full, *args)["metrics"]["warnings"]
    result = render(tmp_path, compact, *args)
    metrics = result["metrics"]
    assert metrics["warnings"] == []
    assert metrics["texelToScreenRatio"] == 1
    assert 20 < metrics["peakOpaqueActorPct"] < 45
    assert next(f for f in result["frames"] if f["ms"] == 800)["opaqueActorPct"] < 12


def test_generated_cels_roundtrip_and_preserve_motion_on_edit(tmp_path):
    from spellsource_art_mcp.aseprite_codec import read_aseprite, write_aseprite

    def build(option, succeeds=True):
        run = subprocess.run([sys.executable, str(CLI), "build", "--name", "Ember", option, str(tmp_path)],
                             text=True, capture_output=True, timeout=15)
        if not succeeds:
            assert run.returncode != 0
            return run.stderr
        assert run.returncode == 0, run.stderr
        return json.loads(run.stdout)

    initial = build("--export-cels")
    assert build("--use-cels") == initial
    path = tmp_path / "pixel_head.aseprite"
    doc = read_aseprite(path.read_bytes())
    assert [f.duration_ms for f in doc.frames[:3]] == [83, 84, 83]
    assert [(t.from_frame, t.to_frame) for t in doc.tags] == [(i, i+1) for i in range(0, 10, 2)]
    # Swap just the two horizontal poses. Leave the other headings, physics and timing intact.
    doc.frames[0], doc.frames[1] = doc.frames[1], doc.frames[0]
    write_aseprite(doc, path)
    assert "File exists" in build("--export-cels", succeeds=False)
    rebuilt = build("--use-cels")
    assert rebuilt["root"] == initial["root"]
    assert [a["name"] for a, b in zip(initial["inlineTextures"], rebuilt["inlineTextures"]) if a != b] == ["pixel_head"]
    doc.frames[0].duration_ms = 150
    write_aseprite(doc, path)
    assert "100 ms" in build("--use-cels", succeeds=False)


@pytest.mark.parametrize("tag", ["sun_chip", "frost_spall", "mint_cross", "ink_petal"])
def test_hand_drawn_fragments_shrink_while_the_billboard_stays_native(tag):
    from spellsource_art_mcp.vfx_lint import lint_vfx

    fragment = library("combat_fragments", role="fragment", tag=tag)
    built = spec("IMPACT", fragment, fit_actor="Cat")
    chips, = built["root"]["children"]
    assert chips["particleSystem"]["main"]["startLifetime"]["constant"] == .25
    report = lint_vfx(built, limits={"combat_fragments": (5, 5)})
    assert report["ok"]
    layer = report["layers"][-1]
    assert layer["tilePx"] == [8, 8] and layer["nativeStartSize"] == .16
    assert [max(size) for size in layer["inkPx"].values()] == [5, 3, 1]
    assert [i["kind"] for i in lint_vfx(built, limits={"combat_fragments": (3, 3)})["issues"]] == ["drawing"]
    with pytest.raises(ValueError, match="Invalid or repeated"):
        spec("BUFF_AURA", fragment)


def test_five_phase_clips_select_only_one_ballistic_finish():
    clips = [library("spell_arcane_missile", role=role, tag="missile_" + tag) for role, tag in (
        ("cast", "cast_flare"), ("head", "bolt_head"), ("wake", "trail_mote"), ("hit", "hit_burst"))]
    built = spec("PROJECTILE", *clips, library("combat_fragments", role="fragment", tag="frost_spall"))
    assert len(built["inlineTextures"]) == 2
    hit = built["root"]["children"][2]
    chips, = hit["children"]
    assert cels(chips) == [3, 4, 5]
    assert chips["particleSystem"]["main"]["gravityModifier"]["constant"] > 0


def test_lint_pitch_fixes_only_math_and_keeps_source_bytes(tmp_path):
    data = spec("IMPACT", library("combat_fragments", role="fragment", tag="mint_cross"))
    src = json.dumps(data)
    data["root"]["children"][0]["particleSystem"]["main"]["startSize"]["constant"] = .1
    data["inlineTextures"][0]["pixelsPerUnit"] = 40
    target = tmp_path / "fixed.json"

    def run(*args):
        return subprocess.run([sys.executable, str(CLI), "lint", "-", *args], input=json.dumps(data),
                              text=True, capture_output=True, timeout=10)

    bad = run()
    assert bad.returncode == 1
    info = json.loads(bad.stdout)
    assert [i["kind"] for i in info["issues"]] == ["pitch", "pitch"]
    assert info["layers"][-1]["pitchXY"] == [.625, .625]
    fixed = run("--fix-pitch", str(target))
    assert fixed.returncode == 0, fixed.stderr
    assert json.loads(target.read_text()) == json.loads(src)
    assert "File exists" in run("--fix-pitch", str(target)).stderr


def test_lint_scaling_modes_and_footprint_are_independent():
    from spellsource_art_mcp.vfx_lint import lint_vfx

    data = spec()
    root = data["root"]
    root["localScale"]["x"] = 2
    cast = root["children"][0]
    ps = cast["particleSystem"]
    before = json.dumps(data)
    result = lint_vfx(data, repair=True)
    assert [i["kind"] for i in result["issues"]] == ["pitch"]  # Only the sprite inherits parent scale.
    ps["main"]["scalingMode"] = "Hierarchy"
    result = lint_vfx(data, repair=True)
    assert [i["kind"] for i in result["issues"]] == ["pitch", "pitch"]
    ps["main"]["scalingMode"] = "Local"
    assert json.dumps(data) == before  # Non-uniform scale needs review, never a scalar fix.
    root["localScale"]["x"] = 1
    telemetry = dict(texelToScreenRatio=1, warnings=["oversized_effect"])
    assert [i["kind"] for i in lint_vfx(data, capture=telemetry)["issues"]] == ["footprint"]
    ps["sizeOverLifetime"]["enabled"] = True
    assert [i["kind"] for i in lint_vfx(data, repair=True)["issues"]] == ["unverified"]


@native
@pytest.mark.parametrize("actor", ["Floating Eye", "Bogling", "Cat", "Dryad", "Dreadnaught", "Tank Demon"])
@pytest.mark.parametrize("category", ["IMPACT", "AOE_NOVA"])
def test_fitted_contacts_open_up_at_native_pitch(tmp_path, actor, category):
    from spellsource_art_mcp.vfx_lint import lint_vfx

    built = spec(category, fit_actor=actor)
    result = render(tmp_path, built, "--target", actor)
    report = lint_vfx(built, capture=result)
    assert report["ok"], report["issues"]
    assert result["metrics"]["texelToScreenRatio"] == 1
    assert result["metrics"]["afterEndOccupiedPixels"] == 0
    assert next(f for f in result["frames"] if f["ms"] == 200)["opaqueActorPct"] < 12


@native
@pytest.mark.parametrize("actor", ["Floating Eye", "Bogling", "Dryad"])
@pytest.mark.parametrize("arcane", [False, True])
def test_small_projectile_keeps_the_core_and_reveals_the_host(tmp_path, actor, arcane):
    sprites = [library("spell_arcane_missile")] if arcane else []
    data = spec("PROJECTILE", *sprites, fit_actor=actor)
    assert data["root"]["children"][1]["spriteRenderer"] == spec("PROJECTILE", *sprites)["root"]["children"][1]["spriteRenderer"]
    result = render(tmp_path, data, "--target", actor)
    assert result["metrics"]["warnings"] == []
    assert result["metrics"]["visibleFlightFrames"] == 6
    assert next(f for f in result["frames"] if f["ms"] == 800)["opaqueActorPct"] < 12


@native
def test_skill_example_runs_and_lint_repairs_pitch_in_unity(tmp_path):
    from spellsource_art_mcp.vfx_lint import lint_vfx

    data = json.loads((ASSETS.parent / "references/particle-hierarchy-spec.json").read_text())
    data["root"]["children"][0]["particleSystem"]["main"]["startSize"]["constant"] = .32
    assert render(tmp_path, data)["metrics"]["texelToScreenRatio"] == 2
    assert lint_vfx(data, repair=True)["ok"]
    result = render(tmp_path, data)
    assert result["metrics"]["texelToScreenRatio"] == 1
    assert lint_vfx(data, limits={"combat_fragments": (5, 5)}, capture=result)["ok"]


def ember_program(source):
    return {
        "apiVersion": 3, "source": source,
        "proceduralSprites": [{"name": "Ember", "width": 9, "height": 9, "frameCount": 4,
                               "source": (REFERENCES / "ember-cels.luau").read_text()}],
    }


compiler = pytest.mark.skipif(
    not (Path(os.environ.get("SS_LUAU_CLI_PATH") or ROOT / "native/spellsource-luau/build/linux-x86_64/ss_luau_cli").is_file()
         and (ROOT / "node_modules/.bin/tsx").exists()),
    reason="Build the Luau CLI and install the web dependencies to run the save API preflight")


@compiler
@pytest.mark.parametrize("name", ["classic-arc", "ember-recall", "rim-light", "badge-relay"])
def test_offline_study_round_trip_and_preview_handoff(tmp_path, name):
    import hashlib

    dest = tmp_path / "my-study"
    init = [sys.executable, CLI, "init", name, "--spell-card-id", "spell_test", "--out-dir", dest]
    subprocess.run(init, check=True)
    source = dest / f"{name}.luau"
    edited = "-- my edit\n" + source.read_text()
    source.write_text(edited)
    assert subprocess.run(init).returncode != 0
    run = subprocess.run([sys.executable, dest / "study.py", "--check"], check=True,
                         env={**os.environ, "PATH": str(CLI.parent) + os.pathsep + os.environ["PATH"]},
                         capture_output=True, text=True)
    request = json.loads(run.stdout.splitlines()[-1])
    assert request["cardKey"] == "spell_test" and request["validateOnly"]
    raw = Path(request["hierarchyPath"]).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == request["hierarchySha256"]
    assert json.loads(raw)["luauScript"]["source"] == edited and b"bytecodeB64" not in raw
    assert (dest / "control.json").is_file() and list((dest / "cels").glob("*.aseprite"))
    assert Image.open(dest / "cels.png").width > 512
    assert json.loads((dest / "lint.json").read_text())["ok"]
    assert all(p["coverage"]["covered"] for p in json.loads((dest / "coverage.json").read_text())["programs"])


@compiler
def test_layout_uses_save_compiler_and_keeps_source_editable(tmp_path):
    layout = tmp_path / "layout.json"
    proof = tmp_path / "proof.png"
    raw = json.dumps({
        "luauScript": {"source": """return function(ctx)
            local dock = ctx.is_battlefield and "above_stats" or "middle_band"
            return {elements = {iconTray = {dock = dock}}, trayIcons = {{id="ward",sprite="spark"}}}
        end"""},
        "proceduralSprites": [{"name": "spark", "width": 7, "height": 7, "frameCount": 5,
                               "source": (REFERENCES / "glint-cels.luau").read_text()}],
    })
    layout.write_text(raw)
    args = [sys.executable, CLI, "validate", "--card-layout", layout, "--proof", proof]
    report = subprocess.run(args, text=True, capture_output=True, check=True)
    validation = json.loads(report.stdout)["luauValidation"]
    assert validation["hooks"] == ["plan_card_layout"]
    assert [p["name"] for p in validation["programs"]] == ["CardLayout", "spark"]
    assert Image.open(proof).width == 1056
    assert layout.read_text() == raw and "bytecodeB64" not in report.stdout
    wrong_input = subprocess.run([sys.executable, CLI, "validate", "--card-layout", "-"],
                                 input='{"art": {}}', text=True, capture_output=True)
    assert wrong_input.returncode == 1 and "itself" in json.loads(wrong_input.stdout)["error"]
    layout.write_text(json.dumps({"luauScript": "return function(ctx) error('bad dock') end"}))
    failed = subprocess.run(args[:-2], text=True, capture_output=True)
    assert failed.returncode == 1 and "bad dock" in json.loads(failed.stdout)["error"]


@native
@compiler
def test_hand_renders_source_layout_and_keeps_the_original_card(tmp_path):
    # A unique colour on a custom tray icon distinguishes the actual Luau result
    # from a fallback stock hand face rendered successfully with no layout.
    ink = (116, 233, 143, 255)
    layout = {
        "luauScript": {"source": """return function(ctx)
            return {trayIcons = {{id="ward", sprite="TideMark", order=1}}}
        end"""},
        "proceduralSprites": [{"name": "TideMark", "width": 9, "height": 9, "frameCount": 1,
                               "source": """return function(i)
                                   canvas.line("front", 4, 2, 4, 6, 116, 233, 143, 255)
                               end"""}],
    }
    payload = tmp_path / "request.json"
    out = tmp_path / "hand.png"
    request = json.dumps({"entity": {"id": 19, "cardId": "minion_ward_keeper", "name": "Ward Keeper",
                                     "cardType": "MINION", "entityType": "CARD", "manaCost": 4,
                                     "attack": 3, "hp": 6, "art": {"cardLayoutJson": json.dumps(layout)}}})
    payload.write_text(request)
    subprocess.run([sys.executable, CLI, "hand", payload, "--out", out], check=True)
    assert payload.read_text() == request
    with Image.open(out) as card:
        # Five 50-PPU texels, each 8x8 pixels at the 4x hand render scale.
        assert (5 * 8 * 8, ink) in card.convert("RGBA").getcolors(65536)


@compiler
def test_validate_runs_real_bindings_procedural_pixels_and_status():
    data = spec()
    source = (REFERENCES / "ember-recall.luau").read_text()

    def check(command, *options, raw=None, code=1):
        result = subprocess.run([sys.executable, CLI, command, "-", *options], input=raw or json.dumps(data),
                                text=True, capture_output=True)
        assert result.returncode == code, result.stderr
        return json.loads(result.stdout)

    data["luauScript"] = ember_program(source)
    assert "plan_launch" in check("validate", code=0)["luauValidation"]["hooks"]
    issues = check("lint", "--max-ink", "Ember=3x3")["issues"]
    assert issues and all(i["kind"] == "drawing" and "Ember" in i["message"] for i in issues)
    data["luauScript"]["source"] = source.replace('"Sparks"', '"Absent"')
    assert "Absent" in check("validate")["error"]
    data["luauScript"]["source"] = "return {"
    assert check("validate")["error"]
    assert check("validate", "--status", raw="return function() end", code=0)["luauValidation"]["programs"][0]["name"] == "Status"
    # A v1 chunk can draw at top level. Make the larger host fail inside the callback.
    error = check("validate", "--status", raw='return function() assert(width < 50, "wide actor") end')
    assert "wide actor" in error["error"]


def test_retry_only_interrupted_local_render(monkeypatch):
    from http.client import RemoteDisconnected
    import runpy
    from unittest.mock import Mock, patch

    monkeypatch.delenv("SPELLSOURCE_VFX_RENDERER_URL", raising=False)
    cli = runpy.run_path(str(CLI))
    post = cli["post_json"]
    base = cli["renderer_base_url"]()
    restart = Mock()
    monkeypatch.setitem(post.__globals__, "ensure_daemon", restart)
    with patch("urllib.request.urlopen", side_effect=RemoteDisconnected()) as send:
        with pytest.raises(RemoteDisconnected):
            post(base + "/render-vfx", {})
        assert send.call_count == 2
        restart.assert_called_once_with(base)
        monkeypatch.setenv("SPELLSOURCE_VFX_RENDERER_URL", base)
        with pytest.raises(RemoteDisconnected):
            post(base + "/render-vfx", {})
        assert send.call_count == 3
        restart.assert_called_once()


@native
@pytest.mark.parametrize("actor", ["Floating Eye", "Bogling", "Cat", "Dryad", "Dreadnaught", "Tank Demon"])
def test_scripted_return_uses_two_flights_but_only_one_contact(tmp_path, actor):
    data = spec("PROJECTILE", fit_actor=actor)
    data["luauScript"] = ember_program((REFERENCES / "ember-recall.luau").read_text())
    result = render(tmp_path, data, "--target", actor, "--frames", "12")
    metrics = result["metrics"]
    assert metrics["planHooks"] == 7 and metrics["contacts"] == 1
    assert metrics["warnings"] == []
    assert metrics["texelToScreenRatio"] == 1 and metrics["visibleFlightFrames"] == 6
    assert metrics["afterEndOccupiedPixels"] == 0
    assert all(c["delivered"] for c in metrics["cues"])
    assert [(c["name"], c["tick"], c["ticks"]) for c in metrics["cues"] if c["kind"] == "Flight"] == [
        ("Missile", 1, 6), ("Ember", 8, 5)]
    frames = {f["ms"]: f for f in result["frames"]}
    assert frames[500]["activeParticles"] > 0
    assert frames[583]["phase"] == "impact" and frames[583]["headPixels"] == 0
    assert frames[1000]["phase"] == "return" and frames[1000]["occupiedPixels"] >= 20
    assert frames[1083]["phase"] == "catch" and frames[1083]["occupiedPixels"] > 0


@native
def test_status_plan_restarts_with_ambient_loop_and_clears_on_removal(tmp_path):
    data = spec("STATUS_AURA", library("status_enchanted_aura"))
    plain = render(tmp_path, data)
    data["luauScript"] = ember_program(
        'return {plan_status=function(ctx,p) p:clip("Ember",ctx.targets[1].torso,0) end}')
    result = render(tmp_path, data)
    metrics = result["metrics"]
    assert metrics["planHooks"] == 8 and metrics["cues"][0]["delivered"]
    assert metrics["loopSeamChangedPixels"] == metrics["afterEndOccupiedPixels"] == 0
    assert result["frames"][-1]["phase"] == "removed"
    # When the added clip has finished, the underlying shell must still have
    # exactly the same projection and pivot as its unscripted counterpart.
    for frame in range(20, 50):
        for key in ["effectBoundsPx", "occupiedPixels", "centroidPx"]:
            assert result["frames"][frame][key] == plain["frames"][frame][key]


@native
def test_v2_choreography_receives_one_event_per_cel_and_impact(tmp_path):
    data = spec()
    data["luauScript"] = {"apiVersion": 2, "source": """
        return { on_event = function(evt, fx)
            fx.play_anim("target", "Hit", false)
        end }
    """}
    trace = render(tmp_path, data)["metrics"]["eventTrace"]
    assert [e["phase"] for e in trace] == ["Cast"] + ["FlightTick"] * 6 + ["Impact"]
    assert [e["tick"] for e in trace[1:-1]] == list(range(6))
    assert all(e["commands"] == 1 for e in trace)


@native
def test_classic_luau_arc_tracks_each_shuriken_head_pose(tmp_path):
    data = spec()
    control = render(tmp_path, data)
    data["luauScript"] = {"apiVersion": 3, "source": (REFERENCES / "classic-arc.luau").read_text()}
    planned = render(tmp_path, data)
    assert control["metrics"]["playback"] == "hierarchy"
    assert planned["metrics"]["playback"] == "plan"
    assert planned["metrics"]["contacts"] == 1
    for a, b in zip(control["frames"], planned["frames"], strict=True):
        for key in ["ms", "phase", "headPixels", "headCel"]:
            assert a[key] == b[key]
        if a["headPixels"]:
            assert b["headCenterPx"] == pytest.approx(a["headCenterPx"], abs=.001)
