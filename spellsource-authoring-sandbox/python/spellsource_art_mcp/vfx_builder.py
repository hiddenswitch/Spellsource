"""Unity HiddenSwitch.Particles JSON builders and validators for Spellsource authoring.

1. `art_vfx_build_region_glow` -> `HiddenSwitch.Particles.EmitterSpec` (schemaVersion = 1 integer,
   strictly matching EmitterSpec.cs numeric-only schema and bounds).
2. `art_vfx_build_spell_hierarchy` -> `HiddenSwitch.Particles.ParticleHierarchySpec` (schemaVersion = "1.0",
   50 PPU InlineSpriteSheetSpec textures, GradientMode.Fixed stepped pixel palettes, and 12 FPS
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
from .vfx_motifs import motif
from .ase_ops import pack_unity_sheet, parse_hex_color, resolve_confined_path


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


def _pack_sprite_input(entry: dict[str, Any], workspace_root: str | Path | None):
    """Keep the editable sheet intact. Clips below are lists of references, including held cels."""
    path = resolve_confined_path(entry["path"], workspace_root) if entry.get("path") else None
    name = str(entry.get("name") or (path.stem if path else "spell_sheet"))
    ppu = float(entry.get("pixels_per_unit", 50))
    if "aseprite_base64" in entry or (path and path.suffix.lower() in (".ase", ".aseprite")):
        doc = read_aseprite(base64.b64decode(entry["aseprite_base64"], validate=True)
                            if "aseprite_base64" in entry else path.read_bytes())
        sheet = pack_unity_sheet(doc, name, entry.get("grid_cols"), ppu)["inlineSpriteSheetSpec"]
        def clip(start, end):
            frames = []
            for i in range(start, end + 1):
                # Quantize authored holds to whole 12 Hz ticks, without duplicating texture bytes.
                frames.extend([i] * max(1, round(doc.frames[i].duration_ms * 12 / 1000)))
                if len(frames) > 256:
                    raise ValueError(f"{name}: shorten this clip to 256 ticks or fewer")
            return frames
        tags = {t.name: clip(t.from_frame, t.to_frame) for t in doc.tags}
        indices = clip(0, len(doc.frames) - 1)
    else:
        raw = path.read_bytes() if path else base64.b64decode(entry["base64_png"], validate=True)
        cols, rows = int(entry.get("grid_cols", 1)), int(entry.get("grid_rows", 1))
        count = int(entry.get("frame_count", cols * rows))
        if not 1 <= count <= min(256, cols * rows):
            raise ValueError(f"{name}: frame_count exceeds the PNG grid or 256 frames")
        sheet = dict(name=name, base64Png=base64.b64encode(raw).decode(), gridCols=cols,
                     gridRows=rows, pixelsPerUnit=ppu)
        tags, indices = {}, list(range(count))
    if entry.get("tag"):
        tag = entry["tag"]
        if tag not in tags:
            raise ValueError(f"{name}: unknown tag {tag!r}, choose from {list(tags)}")
        indices = tags[tag]
    return sheet, indices, tags


def _tile_size(sheet: dict[str, Any]) -> tuple[int, int]:
    cols, rows = sheet["gridCols"], sheet["gridRows"]
    with Image.open(io.BytesIO(base64.b64decode(sheet["base64Png"], validate=True))) as img:
        if img.format != "PNG" or not (0 < cols <= img.width and 0 < rows <= img.height
                                       and img.width % cols == img.height % rows == 0):
            raise ValueError(f"{sheet['name']}: PNG dimensions must divide evenly into the grid")
        img.verify()
        return img.width // cols, img.height // rows


def _motif_sheet(role, palette, host):
    frames = motif(role, palette, host)
    w, h = frames[0].size
    atlas = Image.new("RGBA", (w * len(frames), h))
    for i, frame in enumerate(frames):
        atlas.paste(frame, (i*w, 0))
    buf = io.BytesIO()
    atlas.save(buf, format="PNG")
    return dict(name="pixel_" + role, base64Png=base64.b64encode(buf.getvalue()).decode(),
                gridCols=len(frames), gridRows=1, pixelsPerUnit=50), list(range(len(frames)))


def _sprite_refs(sheet, indices):
    name = sheet["name"]
    return [dict(assetPath=f"inline://{name}", spriteName=f"{name}_{i}", frameIndex=i,
                 base64Png="", gridCols=sheet["gridCols"], gridRows=sheet["gridRows"]) for i in indices]


def _build_vfx_particle_node(
    *,
    node_name: str,
    sheet_spec: dict[str, Any],
    indices: list[int],
    palette_hexes: list[str],
    role: str | None,
    lifetime_sec: float,
    loop: bool = False,
    rate_over_time: float = 0,
    burst_count: int = 1,
    speed_min: float = 0,
    speed_max: float = 0,
    radius: float = 0,
    missile_speed: float = 7.5,
    missile_height: float = 0.25,
    missile_curviness: float = 0.33,
    sorting_order: int = 42,
) -> dict[str, Any]:
    sprites_refs = _sprite_refs(sheet_spec, indices)
    tile_width, _ = _tile_size(sheet_spec)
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
                "duration": lifetime_sec,
                "loop": bool(loop),
                "prewarm": False,
                "playOnAwake": True,
                "simulationSpace": "World" if role == "Missile" else "Local",
                "simulationSpeed": 1.0,
                "scalingMode": "Local",
                "maxParticles": 64,
                "startDelay": _constant_curve(0.0),
                "startLifetime": _constant_curve(lifetime_sec),
                "startSpeed": _two_constants_curve(speed_min, speed_max),
                "startSize": _constant_curve(tile_width / 50),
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
                "rateOverDistance": _constant_curve(0.0),
                "bursts": bursts,
            },
            "shape": {
                "enabled": radius > 0,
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
                "enabled": False,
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
            "m_Ease": "Linear",
        },
        "children": [],
    }
    return node


def _validate_hierarchy_fixed_gradients_and_ppu(spec: dict[str, Any]) -> None:
    if spec.get("schemaVersion") != "1.0":
        raise ValueError(f"ParticleHierarchySpec schemaVersion must be '1.0', got {spec.get('schemaVersion')!r}")
    if spec.get("effectCategory") not in ("OngoingStatus", "SpellVfx"):
        raise ValueError(f"effectCategory must be 'OngoingStatus' or 'SpellVfx', got {spec.get('effectCategory')!r}")
    textures = {}
    for tex in spec.get("inlineTextures", ()):
        name = tex["name"]
        if not name or name in textures:
            raise ValueError(f"Missing or duplicate inline texture name {name!r}")
        _tile_size(tex)
        textures[name] = tex["gridCols"] * tex["gridRows"]
        if float(tex.get("pixelsPerUnit", 0.0)) != 50.0:
            raise ValueError(f"InlineSpriteSheetSpec {tex.get('name')!r} must use pixelsPerUnit == 50.0")

    def _walk(node: dict[str, Any]) -> None:
        ps = node.get("particleSystem")
        renderer = node.get("spriteRenderer") or {}
        references = list(renderer.get("animatedSprites") or [])
        if renderer.get("facingDirection") == "Quadrant5" and (not references or len(references) % 5):
            raise ValueError("Directional heads require five equal clips ordered from right to up.")
        if renderer.get("enabled") and renderer.get("sprite"):
            references.append(renderer["sprite"])
        if ps:
            references.extend((ps.get("textureSheetAnimation") or {}).get("sprites") or [])
            if ps.get("main", {}).get("maxParticles", 64) < 1:
                raise ValueError(f"{node['name']}: maxParticles must be positive")
            for grad_holder in (
                ps.get("main", {}).get("startColor"),
                ps.get("colorOverLifetime", {}).get("color"),
            ):
                if grad_holder and grad_holder.get("gradientMode") != "Fixed":
                    raise ValueError(
                        f"Node {node.get('name')!r} violated stepped pixel-art rule: gradientMode={grad_holder.get('gradientMode')!r} (must be 'Fixed')"
                    )
        for ref in references:
            path = ref.get("assetPath") or ""
            if path.startswith("inline://"):
                key = path.removeprefix("inline://")
                index = ref.get("frameIndex", 0)
                if key not in textures or not 0 <= index < textures[key] or ref.get("spriteName") != f"{key}_{index}":
                    raise ValueError(f"{node['name']}: unresolved inline cel {key}_{index}")
        for child in node.get("children", ()) or ():
            _walk(child)

    if spec.get("root"):
        _walk(spec["root"])


# Native sprite rectangles in the approved AGY fixture. The six shell tags correspond
# to these sizes in order. Selecting a review target never mutates the saved art.
ACTOR_SIZES = {
    "Floating Eye": (15, 15), "Bogling": (22, 23), "Cat": (21, 32),
    "Dryad": (28, 40), "Dreadnaught": (43, 59), "Tank Demon": (54, 75),
}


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
    fit_actor: str | None = None,
    fps: float = 12.0,
    missile_speed: float | None = None,
    missile_height: float = 0.25,
    missile_curviness: float = 0.33,
    output_json_path: str | Path | None = None,
    workspace_root: str | Path | None = None,
) -> dict[str, Any]:
    """Packs 50 PPU .aseprite/PNG sheets into a Unity ParticleHierarchySpec v1.0 JSON hierarchy.

    Enforces:
    - `schemaVersion == "1.0"`
    - `InlineSpriteSheetSpec.pixelsPerUnit == 50.0`
    - `MinMaxGradientSpec.gradientMode == "Fixed"` (stepped pixel ramps, never smooth RGB Blend)
    - 12 FPS frame timing and `MissileViewSpec` Cast / Missile / Hit child nodes for `SpellVfx`
    """
    category = effect_category.upper()
    cat_aliases = {
        "PROJECTILE": "SpellVfx",
        "AOE_NOVA": "SpellVfx",
        "BEAM": "SpellVfx",
        "IMPACT": "SpellVfx",
        "BUFF_AURA": "OngoingStatus",
        "STATUS_AURA": "OngoingStatus",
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
    if effect_category not in ("OngoingStatus", "SpellVfx"):
        raise ValueError(f"Unknown effect_category {effect_category!r}")
    if fps != 12:
        raise ValueError("Spellsource clips use 12 fps. Use cel holds to adjust pacing.")
    duration = (1.0 if category == "PROJECTILE" else 0.8) if duration_seconds is None else duration_seconds
    if not 0.2 <= duration <= 6:
        raise ValueError("duration_seconds must be in [0.2, 6]")
    ticks = round(duration * fps)
    status = effect_category == "OngoingStatus"
    if fit_actor and (not (status or category in ("PROJECTILE", "IMPACT", "AOE_NOVA")) or fit_actor not in ACTOR_SIZES):
        raise ValueError("fit_actor requires a projectile, impact, nova or status and a known battlefield actor")
    host_width, host_height = ACTOR_SIZES[fit_actor or "Dreadnaught"]
    extent = max(host_width, host_height)
    tiny = extent <= 23
    compact = extent <= (40 if category == "PROJECTILE" else 32)
    multi_stage = category in ("PROJECTILE", "SPELLVFX", "BEAM")
    if include_cast_missile_hit is not None:
        multi_stage = include_cast_missile_hit
    if multi_stage and duration < 0.6:
        raise ValueError("Allow at least 0.6s for a cast, three flight poses and two impact poses.")
    flight_ticks = max(3, round(ticks * 0.5))
    hit_ticks = ticks - 1 - flight_ticks if multi_stage else ticks
    if missile_speed is None:
        # Default review lane spans 150 pixels. Live travel still depends on actual target distance.
        missile_speed = round(3 * fps / flight_ticks, 5)
    if not missile_speed > 0:
        raise ValueError("missile_speed must be positive")
    if category == "BEAM":
        missile_height = 0.001
    pal = list(palette_hexes or ["#932654", "#fb664f", "#ffcf62", "#fff3b0"])
    for hx in pal:
        parse_hex_color(hx)

    inline_textures = []
    generated_sheets = []
    clips = {}
    def register(sheet):
        names = {t["name"] for t in inline_textures}
        stem = sheet["name"]
        suffix = 1
        while sheet["name"] in names:
            sheet["name"] = f"{stem}_{suffix}"
            suffix += 1
        inline_textures.append(sheet)

    role_tags = {"missile_cast_flare": "cast", "missile_bolt_head": "head",
                 "missile_trail_mote": "wake", "missile_hit_burst": "hit",
                 "frost_nova_shards": "shards", "frost_nova_ring": "ring",
                 "buff_motif": "hit", "buff_chevron": "crest",
                 "enchanted_micro_spark": "spark", "enchanted_ember_ring": "perimeter",
                 "shroud_veil_cyan": "veil", "shroud_wisp_elongated": "spark",
                 "frozen_ice_jail_s6": "veil", "frozen_shard": "spark"}
    legacy_sheet = False
    frozen = arcane = directional = False
    sprite_inputs = sprites or []
    roles = ("aura",) if status else ("cast", "head", "hit", "wake", "fragment") if multi_stage else ("hit", "fragment")
    if len(sprite_inputs) > len(roles):
        raise ValueError("Choose at most one sheet per role")
    for idx, entry in enumerate(sprite_inputs):
        sheet, indices, tags = _pack_sprite_input(entry, workspace_root)
        # Several roles can use tags of the same document. Embed its atlas only once.
        existing = next((item for item in inline_textures if item == sheet), None)
        if existing is None:
            register(sheet)
        else:
            sheet = existing
        role = entry.get("role")
        if entry.get("directional"):
            if role != "head" or len(indices) % 5 or not indices:
                raise ValueError("Directional heads require five equal clips ordered from right to up.")
            directional = True
        if role:
            if role == "fragment" and not entry.get("tag") and "sun_chip" in tags and "frost_spall" in tags:
                raise ValueError("Choose one combat_fragments tag for this effect")
            if role not in roles or role in clips:
                raise ValueError(f"Invalid or repeated sprite role {role!r}")
            clips[role] = (sheet, indices)
        elif not entry.get("tag") and any(tag in tags for tag in role_tags):
            if status != any(tag.startswith(("frozen_", "enchanted_", "shroud_")) for tag in tags):
                raise ValueError("Choose a status library for an aura or a spell library for a one-shot")
            frozen = "frozen_ice_jail_s6" in tags
            arcane = "missile_hit_burst" in tags
            for tag, key in role_tags.items():
                if tag == "missile_hit_burst" and tiny:
                    # Leave the pupil clear. A single split prism replaces the stock ring.
                    continue
                if tag in tags:
                    clips[key] = (sheet, tags[tag])
            if status and fit_actor:
                variant = list(ACTOR_SIZES).index(fit_actor) + 1
                for prefix in ("frozen_ice_jail_s", "shroud_spectral_veil_s"):
                    tag = prefix + str(variant)
                    if tag in tags:
                        clips["veil"] = (sheet, tags[tag])
            if "enchanted_micro_spark" in tags:
                pal = ["#8d526c", "#fd9664", "#ffcf66", "#fff5ae"]
            if "buff_chevron" in tags:
                pal = ["#8b3566", "#ff9b54", "#ffd664", "#fffce6"]
            if "frost_nova_shards" in tags:
                pal = ["#54439c", "#28b0bd", "#50dfc7", "#e6ffff"]
            if "missile_bolt_head" in tags:
                pal = ["#343079", "#3e66a8", "#40d2f0", "#ffffff"]
        elif category == "SPELLVFX" and len(sprite_inputs) == 1:
            # Preserve the original low-level single-sheet API for untagged emitter libraries.
            legacy_sheet = True
            clips.update({key: (sheet, indices) for key in ("cast", "head", "wake", "hit")})
        else:
            key = "aura" if status else "hit" if not multi_stage else "head"
            if len(sprite_inputs) > 1:
                key = roles[idx]
            if key in clips:
                raise ValueError(f"Invalid or repeated sprite role {key!r}")
            clips[key] = (sheet, indices)

    if "fragment" in clips:
        width, height = _tile_size(clips["fragment"][0])
        if width != height:
            raise ValueError("Use square fragment cells with transparent padding for a 50 PPU billboard.")

    def clip(key, fallback=None):
        if key not in clips:
            sheet, indices = _motif_sheet(fallback or key, pal, (host_width, host_height))
            register(sheet)
            generated_sheets.append(sheet["name"])
            clips[key] = sheet, indices
        return clips[key]

    def emitter(name, key, life, role=None, fallback=None, **kwargs):
        drawn_strike = (fallback or key) in ("prism", "blaze") and key not in clips
        sheet, indices = clip(key, fallback)
        # Preserve both bookends when fitting a longer one-shot to a short phase.
        # Otherwise Shuriken can skip the final dissipation cel entirely.
        if fallback in ("hit", "nova") and sheet["name"] in generated_sheets and life >= len(indices):
            # A one-tick contact, a snap open, then a longer decay. Equal spacing
            # across the whole lifetime would hold the brightest pose over the face.
            indices = indices[:2] + [indices[2 + round(i*(len(indices)-3)/(life-3))] for i in range(life-2)]
        elif life >= 5 and ((drawn_strike and (tiny or not compact)) or (arcane and key == "prism")):
            # Open the center two cels after contact. A falling ember can still be read
            # against the empty center while the last flecks settle at the perimeter.
            indices = [indices[0], indices[1], indices[-2]] + [indices[-1]] * (life - 3)
        elif arcane and key == "hit" and life > len(indices):
            indices = indices + [indices[-1]] * (life - len(indices))
        elif drawn_strike and life == 3:
            # The second drawing is the peak. The middle drawing has already broken apart.
            indices = [indices[0], indices[1], indices[-1]]
        elif not legacy_sheet and not kwargs.get("loop") and 1 < life < len(indices):
            indices = [indices[round(i * (len(indices)-1) / (life-1))] for i in range(life)]
        return _build_vfx_particle_node(node_name=name, sheet_spec=sheet, indices=indices,
            palette_hexes=pal, role=role, lifetime_sec=round(life / fps, 6),
            missile_speed=missile_speed, missile_height=missile_height,
            missile_curviness=missile_curviness, **kwargs)

    if status:
        # A single registered silhouette. Never spray whole shells or cycle through actor sizes.
        shell = "veil" in clips
        if shell:
            root_node = emitter(name, "veil", ticks, loop=True)
            root_node["particleSystem"]["main"]["startColor"]["color"]["a"] = 0.62
            if frozen:
                # The ice in the source cel is registered high. Ground the base below the knees.
                # The importer substitutes a 9px radius for zero. Stay well within one pixel.
                sheet, frames = clips["veil"]
                w, h = _tile_size(sheet)
                x, y = frames[0] % sheet["gridCols"] * w, frames[0] // sheet["gridCols"] * h
                with Image.open(io.BytesIO(base64.b64decode(sheet["base64Png"]))) as atlas:
                    box = atlas.crop((x, y, x + w, y + h)).getbbox()
                if not box:
                    raise ValueError("Frozen shell has no visible pixels")
                drop = max(0, host_height // 2 - (box[3] - h // 2))
                root_node["particleSystem"]["shape"].update(enabled=True, radius=0.001, position=_vec3(0, -drop / 50))
        else:
            root_node = emitter(name, "aura", ticks, loop=True)
        if "spark" in clips:
            for i, side in enumerate((-1, 1)):
                spark = emitter("Wisp" + str(i), "spark", ticks, loop=True, sorting_order=44)
                x = min(26, host_width // 2 + (1 if 16 <= host_width < 28 else 0))
                spark["localPosition"] = _vec3(side * x / 50, side * round(host_height / 10) / 50)
                # Offset the opposing highlights by half a cycle so the rim twinkles in alternation.
                frames = spark["particleSystem"]["textureSheetAnimation"]["sprites"]
                if side > 0:
                    split = len(frames) // 2
                    frames[:] = frames[split:] + frames[:split]
                root_node["children"].append(spark)
        if "perimeter" in clips and host_height >= 40:
            ring = emitter("Footlight", "perimeter", ticks, loop=True, sorting_order=40)
            ring["localPosition"] = _vec3(0, -(host_height // 2 - 7) / 50)
            root_node["children"].append(ring)
    else:
        generated = "head" not in clips
        custom_hit = "hit" in clips and not arcane
        impact_art = {"AOE_NOVA": "nova", "PROJECTILE": "prism" if arcane else "blaze"}.get(category, "hit")
        impact = emitter("Hit" if multi_stage else name, "hit", hit_ticks, "Hit" if multi_stage else None,
                         fallback=impact_art, sorting_order=44)
        if "shards" in clips and not compact:
            # One low flash. Two ice clusters climb off opposite lips at unequal
            # speeds, leaving a clear opening through the centre of the crest.
            ground = -round(host_height * .25) / 50
            ring = emitter("Ring", "ring", 1, sorting_order=40)
            ring["localPosition"] = _vec3(0, ground)
            impact["children"].append(ring)
            # Leave six pixels for each chip past its pivot after 0.3s of travel.
            drift = min(1.02, (host_height * .75 - 16 - 6) / (.3 * 50))
            for side in (-1, 1):
                shards = emitter("Shards" if side < 0 else "Spall", "shards", min(4, hit_ticks), sorting_order=45)
                shards["localPosition"] = _vec3(side * .32, ground)
                ps = shards["particleSystem"]
                ps["velocityOverLifetime"].update(enabled=True, x=_constant_curve(round(side * drift, 3)),
                                                   y=_constant_curve(1.6 if side < 0 else 1.08))
                ps["main"]["gravityModifier"] = _constant_curve(.52)
                impact["children"].append(shards)
        if "crest" in clips:
            # The crest rises through the centre while two smaller echoes open toward the shoulders.
            for i, x in enumerate((-0.42, 0.42)):
                chevron = emitter(f"Chevron{i}", "crest", hit_ticks, sorting_order=45)
                chevron["localPosition"] = _vec3(x, -0.24)
                chevron["particleSystem"]["velocityOverLifetime"].update(enabled=True, y=_constant_curve(1.05))
                impact["children"].append(chevron)
            gleam = emitter("Gleam", "gleam", hit_ticks, fallback="cast")
            gleam["localPosition"] = _vec3(0, 0.18)
            gleam["particleSystem"]["velocityOverLifetime"].update(enabled=True, y=_constant_curve(0.64))
            impact["children"].append(gleam)
        if multi_stage:
            cast = emitter("Cast", "cast", min(3, flight_ticks), "Cast",
                           fallback="sigil" if category == "PROJECTILE" else "cast")
            generated_wake = "wake" not in clips
            head_sheet, head_indices = clip("head")
            head = _sprite_refs(head_sheet, head_indices)
            missile = emitter("Missile", "wake", min(2, hit_ticks), "Missile",
                              loop=True, rate_over_time=80, burst_count=0, radius=0.038,
                              speed_min=0.1, speed_max=0.64, sorting_order=41)
            missile["spriteRenderer"].update(enabled=True, sprite=head[0], animatedSprites=head, sortingOrder=48)
            if generated or directional:
                missile["spriteRenderer"]["facingDirection"] = "Quadrant5"
            missile["particleSystem"]["main"]["maxParticles"] = 20
            wake_life = 0.085 if arcane else 0.10
            if tiny and (arcane or generated_wake):
                wake_life = 0.028 if extent <= 15 else 0.06
            if not legacy_sheet:
                missile["particleSystem"]["main"]["startLifetime"] = _constant_curve(wake_life)
            if category == "PROJECTILE" and (arcane or (generated and generated_wake)):
                sparks = emitter("Sparks", "spark", 2, loop=True, burst_count=0,
                                 rate_over_time=96, speed_min=0.12, speed_max=0.82,
                                 radius=0.03, sorting_order=40)
                sparks["particleSystem"]["main"].update(simulationSpace="World",
                    startLifetime=_constant_curve(wake_life if tiny else 0.09 if compact else 0.15),
                    gravityModifier=_constant_curve(-0.16), maxParticles=18)
                missile["children"].append(sparks)
            if arcane and not directional:
                # Keep the original four animated cels as the core. A separate, directional
                # silhouette carries the flame even with the wake completely hidden.
                mantle, indices = clip("flame", fallback="crystal")
                flame = _sprite_refs(mantle, indices)
                missile["children"].append(dict(name="Flame", active=True, layer=0,
                    localPosition=_vec3(), localEulerAngles=_vec3(), localScale=_vec3(1, 1, 1),
                    spriteRenderer=dict(enabled=True, sprite=flame[0], animatedSprites=flame,
                        facingDirection="Quadrant5", sortingOrder=47, color=_unity_color("#ffffff")),
                    children=[]))
            if arcane and not tiny:
                # Bright outer satellites pull focus to the launch without enlarging the source star.
                cast["children"].append(emitter("Crosslight", "cross", 3, fallback="sigil", sorting_order=43))
                cast["children"].append(emitter("Glints", "wake", 3, burst_count=4,
                    speed_min=0.42, speed_max=0.88, radius=0.11, sorting_order=41))
                impact["children"].append(emitter("Refraction", "prism", hit_ticks, sorting_order=43))
            if category == "PROJECTILE" and not custom_hit and not tiny and (arcane or generated):
                # Let smoke and embers drift past the snap of the ring. Keep the debris
                # inside the same footprint even when the user requests a long finish.
                tail = min(hit_ticks, 3 if compact else 5)
                smoke = emitter("Smoke", "smoke", tail, burst_count=2 if compact else 5, speed_min=0.42,
                                speed_max=1.04, radius=0.15, sorting_order=42)
                smoke["particleSystem"]["main"]["gravityModifier"] = _constant_curve(-0.24)
                impact["children"].append(smoke)
            root_node = dict(name=name, active=True, layer=0, isRectTransform=False,
                             localPosition=_vec3(), localEulerAngles=_vec3(), localScale=_vec3(1, 1, 1),
                             children=[cast, missile, impact])
        else:
            root_node = impact
            root_node["missileView"] = None

        # One ballistic layer per contact. A supplied fragment replaces the
        # procedural art, even when the head and strike are also custom clips.
        fireball = category == "PROJECTILE" and multi_stage and (arcane or generated)
        plain_hit = category in ("IMPACT", "AOE_NOVA") and (compact or "shards" not in clips)
        if "fragment" in clips or (not custom_hit and (fireball or plain_hit)):
            # At four ticks a fast pin can travel farther than a medium actor is tall.
            tail = min(hit_ticks, 3 if compact else 4 if host_height <= 40 else 5)
            if "fragment" in clips:
                poses = len(clips["fragment"][1])
                tail = min(tail, poses if poses > 1 else 3)
            count = (5 if compact else 9) if fireball and not tiny else (3 if compact else 6)
            cinders = emitter("Cinders", "fragment", tail, fallback="cinder", burst_count=count,
                              speed_min=0.78 if compact else 1.12,
                              speed_max=1.35 if compact else 2.05, radius=0.085, sorting_order=46)
            if tiny:
                cinders["particleSystem"]["main"]["startSpeed"] = _two_constants_curve(.35, .60) if extent <= 15 else _two_constants_curve(.45, .76)
                cinders["particleSystem"]["shape"]["radius"] = .04
            cinders["particleSystem"]["main"]["gravityModifier"] = _constant_curve(.18 if fireball and tiny else .38)
            impact["children"].append(cinders)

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
        "generatedSheetNames": generated_sheets,
        "embeddedAsepriteCount": sum("aseprite_base64" in entry for entry in sprite_inputs),
        "outputJsonPath": saved_to,
        "json": encoded,
    }
