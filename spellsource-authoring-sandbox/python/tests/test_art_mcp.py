"""Comprehensive unit tests for spellsource-art-mcp (.aseprite 1.3 codec, pixel tools, -cv3 prompt enhancer, VFX specs, MCP server)."""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path
import re
import struct

from PIL import Image
import pytest

from spellsource_art_mcp.ase_ops import (
    PathConfinementError,
    art_ase_apply_ops,
    art_ase_export_unity_sheet,
    art_ase_inspect,
    art_ase_view,
)
from spellsource_art_mcp.aseprite_codec import (
    ASE_FRAME_MAGIC,
    ASE_MAGIC,
    AsepriteDocument,
    AsepriteFrame,
    AsepriteLayer,
    read_aseprite,
    write_aseprite,
)
from spellsource_art_mcp.pixel_tools import (
    art_pixel_lint_rules,
    art_pixel_palettize,
    art_pixel_snap_and_fix,
)
from spellsource_art_mcp.prompt_enhancer import (
    QWEN_RGBA_PREFIX,
    QWEN_RGBA_SUFFIX,
    art_lora_enhance_prompt,
)
from spellsource_art_mcp.server import handle_jsonrpc_message
from spellsource_art_mcp.vfx_builder import (
    art_vfx_build_region_glow,
    art_vfx_build_spell_hierarchy,
)


def test_aseprite_1_3_nested_groups_linked_cels_tags_and_50ppu_slice_pivots_roundtrip(tmp_path: Path) -> None:
    ase_path = tmp_path / "ember_imp.aseprite"

    res = art_ase_apply_ops(
        ase_path,
        [
            {"op": "create_sprite", "width": 32, "height": 32, "base_layer": "Shadow"},
            {"op": "draw_pixels", "layer": "Shadow", "rect": [10, 26, 12, 3], "color": "#21215c"},
            {"op": "add_group", "name": "Character"},
            {"op": "add_group", "name": "TorsoGroup", "parent_group": "Character"},
            {"op": "add_layer", "name": "Body", "group": "TorsoGroup"},
            {
                "op": "draw_iso_2to1_box",
                "layer": "Body",
                "center_x": 16,
                "top_y": 8,
                "half_width": 8,
                "top_half_height": 4,
                "side_height": 10,
                "color": "#e85d3f",
                "outline_color": "#21215c",
            },
            {"op": "add_group", "name": "HiddenDebugGroup", "visible": False},
            {"op": "add_layer", "name": "HiddenChild", "group": "HiddenDebugGroup"},
            {"op": "draw_pixels", "layer": "HiddenChild", "rect": [0, 0, 6, 6], "color": "#00ff00"},
            {"op": "add_frames", "count": 2, "duration_ms": 100, "link_layers": ["Shadow"]},
            {"op": "draw_pixels", "layer": "Body", "frame": 1, "rect": [12, 10, 8, 8], "color": "#ff9e2c"},
            {"op": "draw_pixels", "layer": "Body", "frame": 2, "rect": [11, 9, 10, 10], "color": "#fff3b0"},
            {"op": "set_tag", "name": "Idle", "from_frame": 0, "to_frame": 2, "loop_direction": "PingPong"},
            {
                "op": "set_slice_pivot",
                "name": "character_foot",
                "x": 4,
                "y": 4,
                "width": 24,
                "height": 24,
                "pivot_x": 12,
                "pivot_y": 24,
                "center": [4, 4, 16, 16],
            },
        ],
        workspace_root=tmp_path,
    )

    raw_bytes = ase_path.read_bytes()
    file_size, magic, frames_cnt, w, h, depth = struct.unpack_from("<IHHHHH", raw_bytes, 0)
    assert file_size == len(raw_bytes)
    assert magic == ASE_MAGIC
    assert frames_cnt == 3
    assert (w, h, depth) == (32, 32, 32)
    frame0_magic = struct.unpack_from("<H", raw_bytes, 128 + 4)[0]
    assert frame0_magic == ASE_FRAME_MAGIC

    doc = read_aseprite(ase_path)
    assert len(doc.frames) == 3
    layer_tuples = [(l.name, l.is_group, l.child_level, doc.is_layer_effective_visible(i)) for i, l in enumerate(doc.layers)]
    assert ("Character", True, 0, False) in layer_tuples
    assert ("TorsoGroup", True, 1, False) in layer_tuples
    assert ("Body", False, 2, True) in layer_tuples
    # Child inside invisible parent group must NOT be effectively visible!
    assert ("HiddenChild", False, 1, False) in layer_tuples

    # Frame 0 composite must NOT contain #00ff00 from HiddenChild at (0,0)
    comp0 = doc.composite_frame(0)
    assert comp0.getpixel((1, 1))[3] == 0
    # Linked Shadow cel on Frame 2 must resolve to Frame 0's shadow pixels
    comp2 = doc.composite_frame(2)
    assert comp2.getpixel((14, 27)) == (0x21, 0x21, 0x5C, 255)

    assert len(res["tags"]) == 1
    assert res["tags"][0] == {"name": "Idle", "from": 0, "to": 2, "loopDirection": "PingPong"}

    assert len(res["slices"]) == 1
    sl_key = res["slices"][0]["keys"][0]
    assert sl_key["pixelsPerUnit"] == 50.0
    assert sl_key["pixelPivot"] == {"x": 12, "y": 24}
    # Bottom-center pixel pivot (12, 24) on 24x24 slice -> Unity normalized pivot (0.5, 0.0)
    assert sl_key["unityPivot"] == {"x": 0.5, "y": 0.0}
    assert sl_key["unityBorder"] == {"left": 4, "bottom": 4, "right": 4, "top": 4}


def test_aseprite_8bpp_indexed_roundtrip_and_undo_redo_and_confinement(tmp_path: Path) -> None:
    ase_path = tmp_path / "indexed_gem.aseprite"
    art_ase_apply_ops(
        ase_path,
        [
            {
                "op": "create_sprite",
                "width": 16,
                "height": 16,
                "color_depth": 8,
                "palette": ["#21215c", "#3be0b0", "#c8fff0"],
                "base_layer": "Gem",
            },
            {"op": "draw_pixels", "layer": "Gem", "rect": [5, 5, 6, 6], "color": "#3be0b0"},
            {"op": "outline_1px", "layer": "Gem", "color": "#21215c"},
        ],
        workspace_root=tmp_path,
    )
    info1 = art_ase_inspect(ase_path, workspace_root=tmp_path)
    assert info1["colorDepth"] == 8
    assert "#21215c" in info1["usedColors"]
    assert "#3be0b0" in info1["usedColors"]

    # Replace color, then undo, then redo
    art_ase_apply_ops(
        ase_path,
        [{"op": "replace_color", "from_color": "#3be0b0", "to_color": "#c8fff0"}],
        workspace_root=tmp_path,
    )
    info2 = art_ase_inspect(ase_path, workspace_root=tmp_path)
    assert "#c8fff0" in info2["usedColors"]
    assert "#3be0b0" not in info2["usedColors"]

    art_ase_apply_ops(ase_path, [{"op": "undo"}], workspace_root=tmp_path)
    info_undone = art_ase_inspect(ase_path, workspace_root=tmp_path)
    assert "#3be0b0" in info_undone["usedColors"]

    art_ase_apply_ops(ase_path, [{"op": "redo"}], workspace_root=tmp_path)
    info_redone = art_ase_inspect(ase_path, workspace_root=tmp_path)
    assert "#c8fff0" in info_redone["usedColors"]

    # View + export Unity sheet
    view_res = art_ase_view(ase_path, zoom=6, workspace_root=tmp_path)
    view_img = Image.open(io.BytesIO(base64.b64decode(view_res["base64Png"])))
    assert view_img.size == (view_res["viewWidth"], view_res["viewHeight"])

    sheet_res = art_ase_export_unity_sheet(ase_path, workspace_root=tmp_path)
    assert sheet_res["inlineSpriteSheetSpec"]["pixelsPerUnit"] == 50.0
    assert sheet_res["inlineSpriteSheetSpec"]["gridCols"] == 1

    # Workspace confinement MUST reject directory traversal outside tmp_path
    with pytest.raises(PathConfinementError):
        art_ase_inspect("../outside_escape.aseprite", workspace_root=tmp_path)


def test_pixel_snap_palettize_and_lint_rules(tmp_path: Path) -> None:
    # Synthesize an 8x block-upscaled 16x16 sprite (128x128) with a soft fringe pixel
    native = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    for y in range(4, 12):
        for x in range(4, 12):
            col = (0x21, 0x21, 0x5C, 255) if (x in (4, 11) or y in (4, 11)) else (0xFF, 0x9E, 0x2C, 255)
            native.putpixel((x, y), col)
    upscaled = native.resize((128, 128), resample=Image.Resampling.NEAREST)
    # Inject minor anti-aliased noise inside 1 pixel of an 8x8 block
    upscaled.putpixel((0, 0), (120, 120, 120, 40))
    raw_p = tmp_path / "raw_8x.png"
    upscaled.save(raw_p, format="PNG")

    snapped = art_pixel_snap_and_fix(
        raw_p,
        scale=8,
        max_colors=8,
        output_png_path="snapped_1x.png",
        workspace_root=tmp_path,
    )
    assert snapped["nativeSize"] == [16, 16]
    assert (tmp_path / "snapped_1x.png").exists()

    palettized = art_pixel_palettize(
        "snapped_1x.png",
        palette=["#21215c", "#ff9e2c"],
        workspace_root=tmp_path,
    )
    assert palettized["colorCount"] == 2

    lint = art_pixel_lint_rules("snapped_1x.png", workspace_root=tmp_path)
    assert lint["semiTransparentPixels"] == 0
    assert lint["isolatedSingletons"] == 0
    assert lint["outlineCoverage"] >= 0.95
    assert lint["passed"] is True


def test_cv3_prompt_enhancer_strict_rules_and_validators() -> None:
    # 1. Qwen 2.1 RGBA: mandatory prefix/suffix, text_generate=False, strips inline body hexes, normalizes Unicode '×'
    qwen = art_lora_enhance_prompt(
        "armored fire knight holding a 2×hand greatsword with #ff4422 armor plates and #21215c trim",
        model="qwen2_1_rgba",
        artist_style="spellsource",
        art_width=45,
        art_height=50,
        scale=8,
    )
    assert qwen["prompt"].startswith(QWEN_RGBA_PREFIX)
    assert qwen["prompt"].endswith(QWEN_RGBA_SUFFIX)
    assert qwen["inferenceConfig"]["text_generate"] is False
    assert "×" not in qwen["prompt"]
    assert "#ff4422" not in qwen["prompt"].lower()
    assert "#21215c" in qwen["prompt"].lower()
    # 45*8=360 -> 368 (%16==0); 50*8=400 (%16==0)
    assert qwen["geometry"]["canvasWidth"] == 368
    assert qwen["geometry"]["canvasHeight"] == 400
    assert qwen["geometry"]["canvasWidth"] % 16 == 0
    assert qwen["geometry"]["canvasHeight"] % 16 == 0

    # 2. Krea 2 RGB: zero hex codes anywhere in prompt!
    krea = art_lora_enhance_prompt(
        "crystalline frost elemental with #55ccff shards and #21215c outline",
        model="krea2_rgb",
        artist_style="paul_robertson",
        subject_hexes=["#55ccff", "#e8fbff"],
    )
    assert re.search(r"#[0-9a-fA-F]{6}", krea["prompt"]) is None
    assert krea["backgroundContrast"]["passed"] is True
    assert krea["backgroundContrast"]["minOklabDistance"] >= 0.20

    # 3. OKLab < 0.20 background contrast rejection
    with pytest.raises(ValueError, match="OKLab >= 0.20"):
        art_lora_enhance_prompt(
            "shadow rogue",
            model="krea2_rgb",
            subject_hexes=["#282860"],
            background_hex="#23235a",
        )

    # 4. Disjoint artist facial grammar rejection
    with pytest.raises(ValueError, match="Disjoint artist grammar"):
        art_lora_enhance_prompt(
            "goblin alchemist with white sclera eyes",
            model="qwen2_1_rgba",
            artist_style="spellsource",
        )

    # 5. FLUX 3: 16-hex palette prefix + grounded <subject_N> + [0, 1000] BBox JSON suffix
    pal16 = [f"#{i * 15:02x}{(255 - i * 12):02x}{(80 + i * 8):02x}" for i in range(16)]
    flux = art_lora_enhance_prompt(
        "<subject_0> arcane golem and <subject_1> floating rune orb",
        model="flux3_pixel",
        flux3_palette=pal16,
        flux3_bboxes=[
            {"id": "<subject_0>", "bbox": [100, 120, 620, 920]},
            {"id": "<subject_1>", "bbox": [660, 200, 890, 460]},
        ],
    )
    assert flux["prompt"].startswith("Use this 16-color pixel-art palette: ")
    assert "Draw each art pixel as a square 8x8 block." in flux["prompt"]
    assert '[{"id": "<subject_0>", "bbox": [100, 120, 620, 920]}, {"id": "<subject_1>", "bbox": [660, 200, 890, 460]}]' in flux["prompt"]

    # Out-of-range FLUX 3 bbox rejected
    with pytest.raises(ValueError, match="0 <= x1 < x2 <= 1000"):
        art_lora_enhance_prompt(
            "<subject_0> knight",
            model="flux3_pixel",
            flux3_bboxes=[{"id": "<subject_0>", "bbox": [100, 100, 1200, 900]}],
        )

    # 6. Backtick verbatim escape hatch passes prompt unaltered
    raw_escaped = art_lora_enhance_prompt("`Custom raw prompt × #ff00aa`", model="krea2_rgb")
    assert raw_escaped["verbatimEscape"] is True
    assert raw_escaped["prompt"] == "Custom raw prompt × #ff00aa"

    # 7. Disabled models blocked
    with pytest.raises(ValueError, match="disabled"):
        art_lora_enhance_prompt("orc warrior", model="minimax_h3")


def test_vfx_emitter_spec_and_particle_hierarchy_spec_packing(tmp_path: Path) -> None:
    glow = art_vfx_build_region_glow(region_mode=0, capacity=64, seed=42, emission_rate=14.5)
    spec = glow["emitterSpec"]
    assert set(spec.keys()) == {
        "schemaVersion",
        "capacity",
        "regionMode",
        "seed",
        "emissionRate",
        "lifetime",
        "spawnHeight",
        "horizontalSpeed",
        "upwardSpeed",
        "spriteScale",
        "pixelsPerUnit",
        "fixedStep",
        "maxCatchupSteps",
    }
    assert spec["schemaVersion"] == 1
    assert isinstance(spec["capacity"], int)
    assert spec["pixelsPerUnit"] == 50.0

    with pytest.raises(ValueError):
        art_vfx_build_region_glow(capacity=512)

    # Create a 4-frame .aseprite spark and pack it into ParticleHierarchySpec v1.0
    spark_ase = tmp_path / "firebolt_spark.aseprite"
    art_ase_apply_ops(
        spark_ase,
        [
            {"op": "create_sprite", "width": 16, "height": 16, "base_layer": "Spark"},
            {"op": "draw_pixels", "layer": "Spark", "rect": [6, 6, 4, 4], "color": "#fff3b0"},
            {"op": "outline_1px", "layer": "Spark", "color": "#21215c"},
            {"op": "add_frames", "count": 3, "duration_ms": 100},
            {"op": "draw_pixels", "layer": "Spark", "frame": 1, "rect": [5, 5, 6, 6], "color": "#ff9e2c"},
            {"op": "draw_pixels", "layer": "Spark", "frame": 2, "rect": [4, 4, 8, 8], "color": "#d64527"},
            {"op": "draw_pixels", "layer": "Spark", "frame": 3, "rect": [7, 7, 2, 2], "color": "#21215c"},
        ],
        workspace_root=tmp_path,
    )

    hierarchy_res = art_vfx_build_spell_hierarchy(
        name="PyroblastVfx",
        effect_category="SpellVfx",
        palette_hexes=["#fff3b0", "#ff9e2c", "#d64527"],
        sprites=[{"path": "firebolt_spark.aseprite"}],
        fps=12.0,
        output_json_path="pyroblast_vfx.json",
        workspace_root=tmp_path,
    )
    embedded = art_vfx_build_spell_hierarchy(
        name="PyroblastVfx",
        effect_category="SpellVfx",
        palette_hexes=["#fff3b0", "#ff9e2c", "#d64527"],
        sprites=[{"name": spark_ase.stem, "aseprite_base64": base64.b64encode(spark_ase.read_bytes()).decode("ascii")}],
    )
    assert embedded["particleHierarchyJson"] == hierarchy_res["particleHierarchyJson"]
    h_spec = hierarchy_res["particleHierarchySpec"]
    assert h_spec["schemaVersion"] == "1.0"
    assert h_spec["effectCategory"] == "SpellVfx"
    assert len(h_spec["inlineTextures"]) == 1
    assert h_spec["inlineTextures"][0]["pixelsPerUnit"] == 50.0
    assert h_spec["inlineTextures"][0]["gridCols"] == 2
    assert h_spec["inlineTextures"][0]["gridRows"] == 2

    roles = [child["missileView"]["role"] for child in h_spec["root"]["children"]]
    assert roles == ["Cast", "Missile", "Hit"]
    for child in h_spec["root"]["children"]:
        col_mod = child["particleSystem"]["colorOverLifetime"]["color"]
        assert col_mod["gradientMode"] == "Fixed"
        assert len(child["particleSystem"]["textureSheetAnimation"]["sprites"]) == 4


def test_mcp_jsonrpc_stdio_protocol_dispatch() -> None:
    init_resp = handle_jsonrpc_message(
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05"}}
    )
    assert init_resp is not None
    assert init_resp["result"]["serverInfo"]["name"] == "spellsource-art-mcp"

    # Notification returns None
    assert handle_jsonrpc_message({"jsonrpc": "2.0", "method": "notifications/initialized"}) is None

    list_resp = handle_jsonrpc_message({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    assert list_resp is not None
    tool_names = {t["name"] for t in list_resp["result"]["tools"]}
    assert {
        "art_ase_inspect",
        "art_ase_view",
        "art_ase_apply_ops",
        "art_ase_export_unity_sheet",
        "art_pixel_snap_and_fix",
        "art_pixel_palettize",
        "art_pixel_lint_rules",
        "art_lora_enhance_prompt",
        "art_vfx_build_region_glow",
        "art_vfx_build_spell_hierarchy",
    }.issubset(tool_names)

    call_resp = handle_jsonrpc_message(
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "art_vfx_build_region_glow",
                "arguments": {"region_mode": 1, "capacity": 32},
            },
        }
    )
    assert call_resp is not None
    assert call_resp["result"]["isError"] is False
    parsed = json.loads(call_resp["result"]["content"][0]["text"])
    assert parsed["emitterSpec"]["regionMode"] == 1
    assert parsed["emitterSpec"]["capacity"] == 32


def test_twelve_cels_span_one_second_without_rounding_drift(tmp_path):
    path = tmp_path / "cadence.aseprite"
    art_ase_apply_ops(path, [
        {"op": "create_sprite", "width": 8, "height": 8},
        {"op": "add_frames", "count": 11},
        {"op": "add_frames", "count": 1, "duration_ms": 250},
    ], workspace_root=tmp_path)
    times = [f.duration_ms for f in read_aseprite(path).frames]
    assert times == [83, 84, 83] * 4 + [250]
    assert sum(times[:12]) == 1000


def test_external_cli_and_jsonrpc_reject_workspace_root_confinement_override(tmp_path):
    from spellsource_art_mcp.cli import _filter_kwargs
    from spellsource_art_mcp.server import handle_jsonrpc_message

    with pytest.raises(ValueError, match="workspace_root"):
        _filter_kwargs(art_ase_apply_ops, {"path": "x.aseprite", "ops": [], "workspace_root": "/"})

    resp = handle_jsonrpc_message(
        {
            "jsonrpc": "2.0",
            "id": 99,
            "method": "tools/call",
            "params": {
                "name": "art_ase_inspect",
                "arguments": {"path": "etc/passwd", "workspace_root": "/"},
            },
        }
    )
    assert "error" in resp
    assert resp["error"]["code"] == -32602
    assert "workspace_root" in resp["error"]["message"]
