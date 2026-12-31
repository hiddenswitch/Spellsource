"""Dependency-free JSON-RPC 2.0 Model Context Protocol (MCP) stdio server for spellsource-art-mcp.

Runs offline anywhere with zero proprietary binaries and zero mandatory third-party framework packages.
Exposes:
- art_ase_inspect
- art_ase_view
- art_ase_apply_ops
- art_ase_export_unity_sheet
- art_pixel_snap_and_fix
- art_pixel_palettize
- art_pixel_lint_rules
- art_lora_enhance_prompt
- art_vfx_build_region_glow
- art_vfx_build_spell_hierarchy
"""

from __future__ import annotations

import json
import sys
from typing import Any, Callable

from .ase_ops import (
    art_ase_apply_ops,
    art_ase_export_unity_sheet,
    art_ase_inspect,
    art_ase_view,
)
from .pixel_tools import (
    art_pixel_lint_rules,
    art_pixel_palettize,
    art_pixel_snap_and_fix,
)
from .prompt_enhancer import art_lora_enhance_prompt
from .vfx_builder import (
    art_vfx_build_region_glow,
    art_vfx_build_spell_hierarchy,
)

MCP_PROTOCOL_VERSION = "2024-11-05"

TOOL_DEFINITIONS: list[dict[str, Any]] = [
    {
        "name": "art_ase_inspect",
        "description": "Inspect an .aseprite 1.3 file (layers, nested groups, frame tags, 50 PPU slices/pivots/9-patches, and active palette).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Relative or confined path to .ase / .aseprite file"}
            },
            "required": ["path"],
        },
    },
    {
        "name": "art_ase_view",
        "description": "Render a zoomed pixel-grid + coordinate-ruler + slice-pivot PNG view of an .aseprite frame.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "frame_index": {"type": "integer", "default": 0},
                "zoom": {"type": "integer", "default": 8},
                "show_grid": {"type": "boolean", "default": True},
                "show_rulers": {"type": "boolean", "default": True},
                "show_slices": {"type": "boolean", "default": True},
                "output_png_path": {"type": "string"},
            },
            "required": ["path"],
        },
    },
    {
        "name": "art_ase_apply_ops",
        "description": "Apply transactional .aseprite 1.3 ops (create_sprite, add_group, add_layer, draw_pixels, draw_iso_2to1_box, replace_color, outline_1px #21215c, set_slice_pivot, add_frames, set_tag, undo, redo).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "ops": {"type": "array", "items": {"type": "object"}},
            },
            "required": ["path", "ops"],
        },
    },
    {
        "name": "art_ase_export_unity_sheet",
        "description": "Export an .aseprite 1.3 sprite to a 1x RGBA PNG sprite sheet and 50 PPU Unity InlineSpriteSheetSpec JSON.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "output_png_path": {"type": "string"},
                "grid_cols": {"type": "integer"},
                "pixels_per_unit": {"type": "number", "default": 50.0},
            },
            "required": ["path"],
        },
    },
    {
        "name": "art_pixel_snap_and_fix",
        "description": "Snap an 8x/16x/32x block pixel-art render to 1x native pixels and remove sub-pixel fringe/jaggies.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "base64_png": {"type": "string"},
                "scale": {"type": "integer", "default": 8},
                "max_colors": {"type": "integer", "default": 24},
                "mode": {"type": "string", "default": "rules"},
                "output_png_path": {"type": "string"},
            },
        },
    },
    {
        "name": "art_pixel_palettize",
        "description": "Quantize or remap a sprite in perceptual OKLab space without blur or dithering.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "base64_png": {"type": "string"},
                "max_colors": {"type": "integer", "default": 16},
                "palette": {"type": "array", "items": {"type": "string"}},
                "output_png_path": {"type": "string"},
            },
        },
    },
    {
        "name": "art_pixel_lint_rules",
        "description": "Evaluate Spellsource pixel-art quality rules (#21215c exterior outline coverage, L-corner jaggies, stray pixels, semi-transparent fringe).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "base64_png": {"type": "string"},
                "frame_index": {"type": "integer", "default": 0},
                "expected_outline_hex": {"type": "string", "default": "#21215c"},
                "max_palette_colors": {"type": "integer", "default": 32},
            },
        },
    },
    {
        "name": "art_lora_enhance_prompt",
        "description": "Format and validate a strict -cv3 pixel-art LoRA prompt (qwen2_1_rgba, krea2_rgb, qwen2_1_edit_rgba, krea2_edit_rgb, flux3_pixel) with 16-multiple canvas math and OKLab >= 0.20 contrast check.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "brief": {"type": "string"},
                "model": {"type": "string", "default": "krea2_rgb"},
                "artist_style": {"type": "string", "default": "spellsource"},
                "art_width": {"type": "integer", "default": 68},
                "art_height": {"type": "integer", "default": 68},
                "scale": {"type": "integer", "default": 8},
                "projection": {"type": "string", "default": "three-quarter front-right"},
                "subject_hexes": {"type": "array", "items": {"type": "string"}},
                "background_hex": {"type": "string"},
                "background_description": {"type": "string"},
                "flux3_palette": {"type": "array", "items": {"type": "string"}},
                "flux3_bboxes": {"type": "array", "items": {"type": "object"}},
                "has_character_face": {"type": "boolean", "default": True},
            },
            "required": ["brief"],
        },
    },
    {
        "name": "art_vfx_build_region_glow",
        "description": "Build and validate a HiddenSwitch.Particles.EmitterSpec v1 JSON for playable/targetable region glows.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "region_mode": {"type": "integer", "default": 0},
                "capacity": {"type": "integer", "default": 48},
                "seed": {"type": "integer", "default": 173},
                "emission_rate": {"type": "number", "default": 12.0},
                "lifetime": {"type": "number", "default": 2.0},
                "spawn_height": {"type": "number", "default": 0.0},
                "horizontal_speed": {"type": "number", "default": 0.0},
                "upward_speed": {"type": "number", "default": 0.12},
                "sprite_scale": {"type": "number", "default": 0.0},
                "pixels_per_unit": {"type": "number", "default": 50.0},
                "fixed_step": {"type": "number", "default": 0.033333},
                "max_catchup_steps": {"type": "integer", "default": 4},
            },
        },
    },
    {
        "name": "art_vfx_build_spell_hierarchy",
        "description": "Build a 50 PPU, 12 FPS cels, 60 FPS motion Unity hierarchy for a projectile, impact, nova or status loop. Use one library or assign individual Aseprite tags and transparent PNG grids by role.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "effect_category": {"type": "string", "default": "SpellVfx"},
                "description": {"type": "string", "default": ""},
                "author": {"type": "string", "default": "spellsource-art-mcp"},
                "palette_hexes": {"type": "array", "items": {"type": "string"}},
                "sprites": {"type": "array", "items": {"type": "object", "properties": {
                    "role": {"enum": ["cast", "head", "wake", "hit", "fragment", "aura"]},
                    "directional": {"type": "boolean", "description": "Head only. Five equal clips ordered right to up in 22.5 degree steps."},
                    "name": {"type": "string"}, "tag": {"type": "string"},
                    "path": {"type": "string"}, "aseprite_base64": {"type": "string"},
                    "base64_png": {"type": "string"}, "grid_cols": {"type": "integer"},
                    "grid_rows": {"type": "integer"}, "frame_count": {"type": "integer"},
                }}},
                "fit_actor": {"type": "string", "description": "Fit a status shell or draw a projectile strike, impact or nova for this actor at native pitch."},
                "include_cast_missile_hit": {"type": "boolean"},
                "fps": {"type": "number", "default": 12.0},
                "duration_seconds": {"type": "number", "description": "Defaults to 1.0 for PROJECTILE and 0.8 otherwise."},
                "missile_speed": {"type": "number"},
                "missile_height": {"type": "number", "default": 0.25},
                "missile_curviness": {"type": "number", "default": 0.33},
                "output_json_path": {"type": "string"},
            },
            "required": ["name"],
        },
    },
]

TOOL_HANDLERS: dict[str, Callable[..., dict[str, Any]]] = {
    "art_ase_inspect": art_ase_inspect,
    "art_ase_view": art_ase_view,
    "art_ase_apply_ops": art_ase_apply_ops,
    "art_ase_export_unity_sheet": art_ase_export_unity_sheet,
    "art_pixel_snap_and_fix": art_pixel_snap_and_fix,
    "art_pixel_palettize": art_pixel_palettize,
    "art_pixel_lint_rules": art_pixel_lint_rules,
    "art_lora_enhance_prompt": art_lora_enhance_prompt,
    "art_vfx_build_region_glow": art_vfx_build_region_glow,
    "art_vfx_build_spell_hierarchy": art_vfx_build_spell_hierarchy,
}


def handle_jsonrpc_message(msg: dict[str, Any]) -> dict[str, Any] | None:
    """Processes a single MCP JSON-RPC 2.0 request/notification and returns the response (or None for notifications)."""
    method = msg.get("method", "")
    msg_id = msg.get("id")
    params = msg.get("params") or {}

    if msg_id is None:
        # JSON-RPC notification (e.g. notifications/initialized)
        return None

    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "protocolVersion": params.get("protocolVersion") or MCP_PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "spellsource-art-mcp", "version": "0.1.0"},
            },
        }

    if method == "ping":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {}}

    if method == "tools/list":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {"tools": TOOL_DEFINITIONS},
        }

    if method == "tools/call":
        tool_name = params.get("name")
        arguments = dict(params.get("arguments") or {})
        if "workspace_root" in arguments:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "error": {"code": -32602, "message": "Invalid argument: workspace_root cannot be overridden"},
            }
        handler = TOOL_HANDLERS.get(str(tool_name))
        if handler is None:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "error": {"code": -32601, "message": f"Unknown tool: {tool_name!r}"},
            }
        try:
            payload = handler(**arguments)
            content: list[dict[str, Any]] = [
                {"type": "text", "text": json.dumps(payload)},
            ]
            if tool_name == "art_ase_view" and isinstance(payload.get("base64Png"), str):
                content.append(
                    {
                        "type": "image",
                        "data": payload["base64Png"],
                        "mimeType": "image/png",
                    }
                )
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "content": content,
                    "structuredContent": payload,
                    "isError": False,
                },
            }
        except Exception as exc:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "content": [{"type": "text", "text": f"{type(exc).__name__}: {exc}"}],
                    "isError": True,
                },
            }

    return {
        "jsonrpc": "2.0",
        "id": msg_id,
        "error": {"code": -32601, "message": f"Method not found: {method!r}"},
    }


def main() -> None:
    """Runs the JSON-Lines MCP stdio loop."""
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError as exc:
            err = {
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32700, "message": f"Parse error: {exc}"},
            }
            sys.stdout.write(json.dumps(err) + "\n")
            sys.stdout.flush()
            continue

        resp = handle_jsonrpc_message(msg)
        if resp is not None:
            sys.stdout.write(json.dumps(resp) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
