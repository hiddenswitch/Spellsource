"""Unity HiddenSwitch.Particles JSON builders and validators for Spellsource authoring.

1. `art_vfx_build_region_glow` -> `HiddenSwitch.Particles.EmitterSpec` (schemaVersion = 1 integer,
   strictly matching EmitterSpec.cs numeric-only schema and bounds).
2. `art_vfx_build_spell_hierarchy` -> `HiddenSwitch.Particles.ParticleHierarchySpec` (schemaVersion = "1.0",
   50 PPU InlineSpriteSheetSpec textures, GradientMode.Fixed stepped pixel palettes, and 10 FPS
   Cast / Missile / Hit MissileViewSpec nodes).
"""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path
from typing import Any

from PIL import Image

from .aseprite_codec import read_aseprite
from .ase_ops import art_ase_export_unity_sheet, pack_unity_sheet, parse_hex_color, resolve_confined_path


def _unity_color(hex_or_rgba: str | list[int] | tuple[int, ...]) -> dict[str, float]:
    r, g, b, a = parse_hex_color(hex_or_rgba)
    return {
        "r": round(r / 255.0, 5),
        "g": round(g / 255.0, 5),
        "b": round(b / 255.0, 5),
        "a": round(a / 255.0, 5),
    }


def _vec3(x: float = 0.0, y: float = 0.0, z: float = 0.0) -> dict[str, float]:
    return {"x": float(x), "y": float(y), "z": float(z)}


def _vec2(x: float = 0.0, y: float = 0.0) -> dict[str, float]:
    return {"x": float(x), "y": float(y)}


def _constant_curve(val: float) -> dict[str, Any]:
    return {
        "mode": "Constant",
        "constant": float(val),
        "constantMin": 0.0,
        "constantMax": float(val),
        "curveKeys": [],
    }


def _two_constants_curve(vmin: float, vmax: float) -> dict[str, Any]:
    return {
        "mode": "TwoConstants",
        "constant": float(vmax),
        "constantMin": float(vmin),
        "constantMax": float(vmax),
        "curveKeys": [],
    }


def _linear_01_curve() -> dict[str, Any]:
    return {
        "mode": "Curve",
        "constant": 1.0,
        "constantMin": 0.0,
        "constantMax": 1.0,
        "curveKeys": [
            {"time": 0.0, "value": 0.0, "inTangent": 1.0, "outTangent": 1.0},
            {"time": 1.0, "value": 1.0, "inTangent": 1.0, "outTangent": 1.0},
        ],
    }


def _stepped_fixed_gradient(palette_hexes: list[str], fade_out_tail: bool = True) -> dict[str, Any]:
    """Builds a MinMaxGradientSpec strictly using gradientMode='Fixed' so Unity never blends off-palette RGBs."""
    if not palette_hexes:
        palette_hexes = ["#fff3b0", "#ff9e2c", "#d64527"]
    capped = palette_hexes[:8]
    n = len(capped)
    color_keys = []
    for idx, hx in enumerate(capped):
        # In Unity GradientMode.Fixed, key time marks the upper threshold of that color band
        t = round((idx + 1) / n, 4) if n > 1 else 1.0
        color_keys.append({"time": t, "color": _unity_color(hx)})

    alpha_keys = (
        [
            {"time": 0.80, "alpha": 1.0},
            {"time": 1.0, "alpha": 0.0},
        ]
        if fade_out_tail
        else [{"time": 1.0, "alpha": 1.0}]
    )
    return {
        "mode": "Gradient",
        "gradientMode": "Fixed",
        "color": _unity_color(capped[0]),
        "colorMin": _unity_color(capped[0]),
        "colorMax": _unity_color(capped[-1]),
        "colorKeys": color_keys,
        "alphaKeys": alpha_keys,
    }


def art_vfx_build_region_glow(
    *,
    region_mode: int = 0,
    capacity: int = 48,
    seed: int = 173,
    emission_rate: float = 12.0,
    lifetime: float = 2.0,
    spawn_height: float = 0.0,
    horizontal_speed: float = 0.0,
    upward_speed: float = 0.12,
    sprite_scale: float = 0.0,
    pixels_per_unit: float = 50.0,
    fixed_step: float = 1.0 / 30.0,
    max_catchup_steps: int = 4,
) -> dict[str, Any]:
    """Builds and validates a HiddenSwitch.Particles.EmitterSpec v1 JSON object for target/playable region glows.

    Matches EmitterSpec.cs FromJson() & Validate() rules byte-for-byte:
    - Integer properties: schemaVersion == 1, capacity in [4, 256], regionMode in {0, 1}, seed > 0, maxCatchupSteps in [1, 8]
    - Float bounds: emissionRate in [0, 256], lifetime in [0.05, 60], spawnHeight in [0, 100],
      horizontalSpeed in [-10, 10], upwardSpeed in [-10, 10], pixelsPerUnit in [1, 4096], fixedStep in [1/240, 0.1]
    - Zero extra properties on EmitterSpec (Newtonsoft MissingMemberHandling.Error)
    """
    cap = int(capacity)
    rm = int(region_mode)
    sd = int(seed)
    mcs = int(max_catchup_steps)
    er = float(emission_rate)
    lt = float(lifetime)
    sh = float(spawn_height)
    hs = float(horizontal_speed)
    us = float(upward_speed)
    ss = float(sprite_scale)
    ppu = float(pixels_per_unit)
    fs = float(fixed_step)

    if rm not in (0, 1):
        raise ValueError(f"region_mode must be 0 (perimeter) or 1 (area), got {rm}")
    if not (4 <= cap <= 256):
        raise ValueError(f"capacity must be in [4, 256], got {cap}")
    if sd <= 0 or sd > 0xFFFFFFFF:
        raise ValueError(f"seed must be a positive uint32, got {sd}")
    if not (0.0 <= er <= 256.0):
        raise ValueError(f"emission_rate must be in [0, 256], got {er}")
    if not (0.05 <= lt <= 60.0):
        raise ValueError(f"lifetime must be in [0.05, 60], got {lt}")
    if not (0.0 <= sh <= 100.0):
        raise ValueError(f"spawn_height must be in [0, 100], got {sh}")
    if not (-10.0 <= hs <= 10.0):
        raise ValueError(f"horizontal_speed must be in [-10, 10], got {hs}")
    if not (-10.0 <= us <= 10.0):
        raise ValueError(f"upward_speed must be in [-10, 10], got {us}")
    if ss != 0.0 and not (0.000001 <= ss <= 10.0):
        raise ValueError(f"sprite_scale must be 0 or in [1e-6, 10], got {ss}")
    if not (1.0 <= ppu <= 4096.0):
        raise ValueError(f"pixels_per_unit must be in [1, 4096], got {ppu}")
    if not ((1.0 / 240.0) <= fs <= 0.1):
        raise ValueError(f"fixed_step must be in [1/240, 0.1], got {fs}")
    if not (1 <= mcs <= 8):
        raise ValueError(f"max_catchup_steps must be in [1, 8], got {mcs}")

    spec = {
        "schemaVersion": 1,
        "capacity": cap,
        "regionMode": rm,
        "seed": sd,
        "emissionRate": er,
        "lifetime": lt,
        "spawnHeight": sh,
        "horizontalSpeed": hs,
        "upwardSpeed": us,
        "spriteScale": ss,
        "pixelsPerUnit": ppu,
        "fixedStep": round(fs, 6),
        "maxCatchupSteps": mcs,
    }
    encoded = json.dumps(spec, indent=2)
    if len(encoded) > 16384:
        raise ValueError("Serialized EmitterSpec exceeds 16 KiB limit")
    return {
        "emitterSpec": spec,
        "json": encoded,
    }


def _pack_sprite_input(
    entry: dict[str, Any],
    workspace_root: str | Path | None,
) -> tuple[dict[str, Any], int]:
    """Resolves an .aseprite or PNG sprite input into an InlineSpriteSheetSpec (50 PPU) and frame count."""
    ppu = float(entry.get("pixels_per_unit", 50.0))
    if "aseprite_base64" in entry:
        doc = read_aseprite(base64.b64decode(entry["aseprite_base64"], validate=True))
        sheet = pack_unity_sheet(doc, str(entry.get("name") or "spell_sheet"), entry.get("grid_cols"), ppu)
        return sheet["inlineSpriteSheetSpec"], sheet["frameCount"]

    if "path" in entry and entry["path"]:
        resolved = resolve_confined_path(entry["path"], workspace_root)
        if resolved.suffix.lower() in (".ase", ".aseprite"):
            exported = art_ase_export_unity_sheet(
                resolved,
                grid_cols=entry.get("grid_cols"),
                pixels_per_unit=ppu,
                workspace_root=workspace_root,
            )
            inline = dict(exported["inlineSpriteSheetSpec"])
            if entry.get("name"):
                inline["name"] = str(entry["name"])
            return inline, max(1, int(exported["frameCount"]))

        img = Image.open(resolved).convert("RGBA")
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        cols = max(1, int(entry.get("grid_cols", 1)))
        rows = max(1, int(entry.get("grid_rows", 1)))
        name = str(entry.get("name") or resolved.stem)
        return (
            {
                "name": name,
                "base64Png": base64.b64encode(buf.getvalue()).decode("ascii"),
                "gridCols": cols,
                "gridRows": rows,
                "pixelsPerUnit": ppu,
            },
            max(1, int(entry.get("frame_count", cols * rows))),
        )

    if "base64_png" in entry and entry["base64_png"]:
        cols = max(1, int(entry.get("grid_cols", 1)))
        rows = max(1, int(entry.get("grid_rows", 1)))
        name = str(entry.get("name") or "inline_vfx_sheet")
        return (
            {
                "name": name,
                "base64Png": str(entry["base64_png"]),
                "gridCols": cols,
                "gridRows": rows,
                "pixelsPerUnit": ppu,
            },
            max(1, int(entry.get("frame_count", cols * rows))),
        )

    # Default procedural 8x8 crisp pixel spark if no external sprite was provided
    spark = Image.new("RGBA", (8, 8), (0, 0, 0, 0))
    px = spark.load()
    outline = parse_hex_color("#21215c")
    core = parse_hex_color("#fff3b0")
    mid = parse_hex_color("#ff9e2c")
    for cx, cy in ((3, 1), (4, 1), (3, 6), (4, 6), (1, 3), (1, 4), (6, 3), (6, 4)):
        px[cx, cy] = outline
    for cx, cy in ((3, 2), (4, 2), (2, 3), (5, 3), (2, 4), (5, 4), (3, 5), (4, 5)):
        px[cx, cy] = mid
    for cx, cy in ((3, 3), (4, 3), (3, 4), (4, 4)):
        px[cx, cy] = core
    buf = io.BytesIO()
    spark.save(buf, format="PNG")
    name = str(entry.get("name") or "default_pixel_spark")
    return (
        {
            "name": name,
            "base64Png": base64.b64encode(buf.getvalue()).decode("ascii"),
            "gridCols": 1,
            "gridRows": 1,
            "pixelsPerUnit": ppu,
        },
        1,
    )


def _build_vfx_particle_node(
    *,
    node_name: str,
    sheet_spec: dict[str, Any],
    frame_count: int,
    palette_hexes: list[str],
    role: str | None,
    loop: bool,
    rate_over_time: float,
    burst_count: int,
    lifetime_sec: float,
    speed_min: float,
    speed_max: float,
    radius: float,
    fps: float = 10.0,
    missile_speed: float = 7.0,
    missile_height: float = 0.9,
    missile_curviness: float = 0.35,
    sorting_order: int = 8,
) -> dict[str, Any]:
    sheet_name = sheet_spec["name"]
    sprites_refs = [
        {
            "assetPath": f"inline://{sheet_name}",
            "spriteName": f"{sheet_name}_{idx}",
            "frameIndex": idx,
            "base64Png": "",
            "gridCols": sheet_spec["gridCols"],
            "gridRows": sheet_spec["gridRows"],
        }
        for idx in range(frame_count)
    ]

    # Snap animation lifetime to 10 FPS pixel-art cadence when multi-frame
    resolved_lifetime = round(frame_count / fps, 3) if (frame_count > 1 and not loop) else float(lifetime_sec)
    bursts = (
        [
            {
                "time": 0.0,
                "minCount": int(burst_count),
                "maxCount": int(burst_count),
                "cycleCount": 1,
                "repeatInterval": 0.01,
                "probability": 1.0,
            }
        ]
        if burst_count > 0
        else []
    )

    node: dict[str, Any] = {
        "name": node_name,
        "active": True,
        "layer": 0,
        "isRectTransform": False,
        "localPosition": _vec3(0.0, 0.0, 0.0),
        "localEulerAngles": _vec3(0.0, 0.0, 0.0),
        "localScale": _vec3(1.0, 1.0, 1.0),
        "anchoredPosition": _vec2(0.0, 0.0),
        "sizeDelta": _vec2(80.0, 80.0),
        "spriteRenderer": {
            "enabled": False,
            "sprite": sprites_refs[0],
            "animatedSprites": [],
            "color": _unity_color("#ffffff"),
            "sortingOrder": sorting_order,
            "flipX": False,
            "flipY": False,
            "facingDirection": "Right",
            "materialPath": "",
        },
        "particleSystem": {
            "main": {
                "duration": max(0.2, resolved_lifetime),
                "loop": bool(loop),
                "prewarm": bool(loop),
                "playOnAwake": True,
                "simulationSpace": "World" if role == "Missile" else "Local",
                "simulationSpeed": 1.0,
                "scalingMode": "Local",
                "maxParticles": 64,
                "startDelay": _constant_curve(0.0),
                "startLifetime": _constant_curve(resolved_lifetime),
                "startSpeed": _two_constants_curve(speed_min, speed_max),
                "startSize": _constant_curve(1.0),
                "startRotationZ": _constant_curve(0.0),
                "startColor": {
                    "mode": "Color",
                    "gradientMode": "Fixed",
                    "color": _unity_color("#ffffff"),
                    "colorMin": _unity_color("#ffffff"),
                    "colorMax": _unity_color("#ffffff"),
                    "colorKeys": [],
                    "alphaKeys": [],
                },
                "gravityModifier": _constant_curve(0.0),
            },
            "emission": {
                "enabled": True,
                "rateOverTime": _constant_curve(rate_over_time),
                "rateOverDistance": _constant_curve(6.0 if role == "Missile" else 0.0),
                "bursts": bursts,
            },
            "shape": {
                "enabled": True,
                "shapeType": "Circle",
                "radius": float(radius),
                "radiusThickness": 1.0,
                "angle": 15.0,
                "arc": 360.0,
                "position": _vec3(0.0, 0.0, 0.0),
                "rotation": _vec3(0.0, 0.0, 0.0),
                "scale": _vec3(1.0, 1.0, 1.0),
                "alignToDirection": False,
                "randomDirectionAmount": 0.0,
            },
            "velocityOverLifetime": {
                "enabled": False,
                "space": "Local",
                "x": _constant_curve(0.0),
                "y": _constant_curve(0.12),
                "z": _constant_curve(0.0),
                "orbitalX": _constant_curve(0.0),
                "orbitalY": _constant_curve(0.0),
                "orbitalZ": _constant_curve(0.0),
                "radial": _constant_curve(0.0),
                "speedModifier": _constant_curve(1.0),
            },
            "colorOverLifetime": {
                "enabled": True,
                "color": _stepped_fixed_gradient(palette_hexes),
            },
            "sizeOverLifetime": {
                "enabled": False,
                "separateAxes": False,
                "size": _constant_curve(1.0),
                "x": _constant_curve(1.0),
                "y": _constant_curve(1.0),
                "z": _constant_curve(1.0),
            },
            "rotationOverLifetime": {
                "enabled": False,
                "z": _constant_curve(0.0),
            },
            "noise": {
                "enabled": False,
                "strength": _constant_curve(0.0),
                "frequency": 0.5,
                "scrollSpeed": _constant_curve(0.0),
                "damping": True,
                "octaveCount": 1,
            },
            "textureSheetAnimation": {
                "enabled": True,
                "mode": "Sprites",
                "timeMode": "Lifetime",
                "frameOverTime": _linear_01_curve(),
                "cycleCount": 1,
                "sprites": sprites_refs,
            },
            "renderer": {
                "enabled": True,
                "renderMode": "Billboard",
                "materialPath": "",
                "sortingOrder": sorting_order,
                "minParticleSize": 0.0,
                "maxParticleSize": 1.0,
                "useUIParticle": False,
                "uiParticleScale": 1.0,
            },
        },
        "missileView": {
            "enabled": role is not None,
            "role": role or "Missile",
            "m_Height": float(missile_height),
            "m_Speed": float(missile_speed),
            "m_Curviness": float(missile_curviness),
            "m_Ease": "InSine",
        },
        "children": [],
    }
    return node


def _validate_hierarchy_fixed_gradients_and_ppu(spec: dict[str, Any]) -> None:
    if spec.get("schemaVersion") != "1.0":
        raise ValueError(f"ParticleHierarchySpec schemaVersion must be '1.0', got {spec.get('schemaVersion')!r}")
    if spec.get("effectCategory") not in ("OngoingStatus", "SpellVfx"):
        raise ValueError(f"effectCategory must be 'OngoingStatus' or 'SpellVfx', got {spec.get('effectCategory')!r}")
    for tex in spec.get("inlineTextures", ()):
        if float(tex.get("pixelsPerUnit", 0.0)) != 50.0:
            raise ValueError(f"InlineSpriteSheetSpec {tex.get('name')!r} must use pixelsPerUnit == 50.0")

    def _walk(node: dict[str, Any]) -> None:
        ps = node.get("particleSystem")
        if ps:
            for grad_holder in (
                ps.get("main", {}).get("startColor"),
                ps.get("colorOverLifetime", {}).get("color"),
            ):
                if grad_holder and grad_holder.get("gradientMode") != "Fixed":
                    raise ValueError(
                        f"Node {node.get('name')!r} violated stepped pixel-art rule: gradientMode={grad_holder.get('gradientMode')!r} (must be 'Fixed')"
                    )
        for child in node.get("children", ()):
            _walk(child)

    if spec.get("root"):
        _walk(spec["root"])


def art_vfx_build_spell_hierarchy(
    *,
    name: str = "SpellEffect",
    effect_category: str = "SpellVfx",
    description: str = "",
    author: str = "spellsource-art-mcp",
    palette_hexes: list[str] | None = None,
    sprites: list[dict[str, Any]] | None = None,
    aseprite_sheets: list[dict[str, Any]] | None = None,
    nodes: list[dict[str, Any]] | None = None,
    duration_seconds: float | None = None,
    include_cast_missile_hit: bool | None = None,
    fps: float = 10.0,
    missile_speed: float = 7.0,
    missile_height: float = 0.9,
    missile_curviness: float = 0.35,
    output_json_path: str | Path | None = None,
    workspace_root: str | Path | None = None,
) -> dict[str, Any]:
    """Packs 50 PPU .aseprite/PNG sheets into a Unity ParticleHierarchySpec v1.0 JSON hierarchy.

    Enforces:
    - `schemaVersion == "1.0"`
    - `InlineSpriteSheetSpec.pixelsPerUnit == 50.0`
    - `MinMaxGradientSpec.gradientMode == "Fixed"` (stepped pixel ramps, never smooth RGB Blend)
    - 10 FPS frame timing and `MissileViewSpec` Cast / Missile / Hit child nodes for `SpellVfx`
    """
    cat_aliases = {
        "PROJECTILE": "SpellVfx",
        "AOE_NOVA": "SpellVfx",
        "BEAM": "SpellVfx",
        "IMPACT": "SpellVfx",
        "BUFF_AURA": "OngoingStatus",
    }
    effect_category = cat_aliases.get(effect_category.upper(), effect_category)
    if sprites is None and aseprite_sheets is not None:
        sprites = aseprite_sheets
    if palette_hexes is None and nodes:
        for n in nodes:
            if isinstance(n, dict) and isinstance(n.get("colorStopsHex"), list) and n["colorStopsHex"]:
                palette_hexes = [str(c) for c in n["colorStopsHex"]]
                if n.get("id") and name == "SpellEffect":
                    name = str(n["id"])
                break
    if duration_seconds is not None and duration_seconds > 0 and missile_speed == 7.0:
        missile_speed = round(max(1.5, min(20.0, 5.6 / float(duration_seconds))), 3)
    if effect_category not in ("OngoingStatus", "SpellVfx"):
        raise ValueError(f"effect_category must be 'OngoingStatus' or 'SpellVfx', got {effect_category!r}")
    if fps <= 0.0 or fps > 60.0:
        raise ValueError(f"fps must be in (0, 60], got {fps}")

    pal = list(palette_hexes or ["#fff3b0", "#ff9e2c", "#d64527"])
    # Validate all palette hexes early
    for hx in pal:
        parse_hex_color(hx)

    sprite_inputs = sprites if sprites else [{}]
    inline_textures: list[dict[str, Any]] = []
    frame_counts: list[int] = []
    seen_names: set[str] = set()
    for idx, entry in enumerate(sprite_inputs):
        sheet, f_cnt = _pack_sprite_input(entry, workspace_root)
        base_name = sheet["name"]
        if base_name in seen_names:
            sheet["name"] = f"{base_name}_{idx}"
        seen_names.add(sheet["name"])
        inline_textures.append(sheet)
        frame_counts.append(f_cnt)

    multi_stage = include_cast_missile_hit if include_cast_missile_hit is not None else (effect_category == "SpellVfx")

    if multi_stage:
        cast_sheet = inline_textures[0]
        cast_frames = frame_counts[0]
        missile_sheet = inline_textures[min(1, len(inline_textures) - 1)]
        missile_frames = frame_counts[min(1, len(frame_counts) - 1)]
        hit_sheet = inline_textures[min(2, len(inline_textures) - 1)]
        hit_frames = frame_counts[min(2, len(frame_counts) - 1)]

        cast_node = _build_vfx_particle_node(
            node_name="Cast",
            sheet_spec=cast_sheet,
            frame_count=cast_frames,
            palette_hexes=pal,
            role="Cast",
            loop=False,
            rate_over_time=0.0,
            burst_count=8,
            lifetime_sec=0.4,
            speed_min=0.25,
            speed_max=0.65,
            radius=0.18,
            fps=fps,
            missile_speed=missile_speed,
            missile_height=missile_height,
            missile_curviness=missile_curviness,
        )
        missile_node = _build_vfx_particle_node(
            node_name="Missile",
            sheet_spec=missile_sheet,
            frame_count=missile_frames,
            palette_hexes=pal,
            role="Missile",
            loop=True,
            rate_over_time=16.0,
            burst_count=0,
            lifetime_sec=0.35,
            speed_min=0.05,
            speed_max=0.18,
            radius=0.10,
            fps=fps,
            missile_speed=missile_speed,
            missile_height=missile_height,
            missile_curviness=missile_curviness,
        )
        hit_node = _build_vfx_particle_node(
            node_name="Hit",
            sheet_spec=hit_sheet,
            frame_count=hit_frames,
            palette_hexes=pal,
            role="Hit",
            loop=False,
            rate_over_time=0.0,
            burst_count=12,
            lifetime_sec=0.45,
            speed_min=0.35,
            speed_max=1.10,
            radius=0.22,
            fps=fps,
            missile_speed=missile_speed,
            missile_height=missile_height,
            missile_curviness=missile_curviness,
        )

        root_node: dict[str, Any] = {
            "name": name,
            "active": True,
            "layer": 0,
            "isRectTransform": False,
            "localPosition": _vec3(0.0, 0.0, 0.0),
            "localEulerAngles": _vec3(0.0, 0.0, 0.0),
            "localScale": _vec3(1.0, 1.0, 1.0),
            "anchoredPosition": _vec2(0.0, 0.0),
            "sizeDelta": _vec2(80.0, 80.0),
            "spriteRenderer": None,
            "particleSystem": None,
            "missileView": {
                "enabled": True,
                "role": "Missile",
                "m_Height": float(missile_height),
                "m_Speed": float(missile_speed),
                "m_Curviness": float(missile_curviness),
                "m_Ease": "InSine",
            },
            "children": [cast_node, missile_node, hit_node],
        }
    else:
        root_node = _build_vfx_particle_node(
            node_name=name,
            sheet_spec=inline_textures[0],
            frame_count=frame_counts[0],
            palette_hexes=pal,
            role=None,
            loop=True,
            rate_over_time=8.0,
            burst_count=0,
            lifetime_sec=1.1,
            speed_min=0.05,
            speed_max=0.18,
            radius=0.24,
            fps=fps,
        )

    hierarchy_spec = {
        "schemaVersion": "1.0",
        "effectCategory": effect_category,
        "author": author,
        "description": description or f"{effect_category} pixel VFX {name}",
        "inlineTextures": inline_textures,
        "root": root_node,
    }
    _validate_hierarchy_fixed_gradients_and_ppu(hierarchy_spec)

    encoded = json.dumps(hierarchy_spec, indent=2)
    saved_to: str | None = None
    if output_json_path is not None:
        out_p = resolve_confined_path(output_json_path, workspace_root)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(encoded, encoding="utf-8")
        saved_to = str(out_p)

    return {
        "particleHierarchySpec": hierarchy_spec,
        "particleHierarchyJson": encoded,
        "inlineTextureCount": len(inline_textures),
        "embeddedAsepriteCount": sum("aseprite_base64" in entry for entry in sprite_inputs),
        "outputJsonPath": saved_to,
        "json": encoded,
    }
