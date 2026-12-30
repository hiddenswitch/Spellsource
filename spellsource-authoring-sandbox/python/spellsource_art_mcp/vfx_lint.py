"""Separate texel pitch, painted cel bounds and the moving Unity footprint."""
from __future__ import annotations

import base64
import io
import math

from PIL import Image

from .vfx_builder import _validate_hierarchy_fixed_gradients_and_ppu


def lint_vfx(spec: dict, *, limits=None, capture=None, repair=False) -> dict:
    """Optionally repair constant widths and PPU on a caller-owned spec. Never resample a cel."""
    limits = limits or {}
    issues, fixes, layers = [], [], []
    textures = {}
    measured = set()

    def issue(kind, node, message):
        issues.append(dict(kind=kind, node=node, message=message))

    for sheet in spec.get("inlineTextures", []):
        name = sheet["name"]
        if sheet.get("pixelsPerUnit") != 50:
            if repair:
                fixes.append(dict(sheet=name, field="pixelsPerUnit", before=sheet.get("pixelsPerUnit"), after=50))
            else:
                issue("pitch", name, "Set pixelsPerUnit to 50.")
            # Validate the remaining schema independently of this diagnostic.
            sheet = dict(sheet, pixelsPerUnit=50)
        textures[name] = sheet
    normalized = list(textures.values())
    if len(normalized) != len(spec.get("inlineTextures", [])):
        raise ValueError("Duplicate inline texture name")
    _validate_hierarchy_fixed_gradients_and_ppu(dict(spec, inlineTextures=normalized))
    if repair:
        spec["inlineTextures"] = normalized

    # Decode each PNG once. Transparent gutters contribute to pitch but never to ink.
    atlases = {}
    for name, sheet in textures.items():
        with Image.open(io.BytesIO(base64.b64decode(sheet["base64Png"]))) as png:
            alpha = png.convert("RGBA").getchannel("A")
        cols = sheet["gridCols"]
        atlases[name] = (alpha, cols, alpha.width // cols, alpha.height // sheet["gridRows"])

    def measure(path, kind, refs):
        groups = {}
        if not refs or any(not (ref.get("assetPath") or "").startswith("inline://") for ref in refs):
            issue("unverified", path, "External or missing sprite. Check pitch in a Unity capture.")
            return None
        for ref in refs:
            asset = ref.get("assetPath", "")
            groups.setdefault(asset.removeprefix("inline://"), set()).add(ref.get("frameIndex", 0))
        if len(groups) != 1:
            issue("unverified", path, "Use one inline sprite atlas per layer or verify in Unity.")
            return None
        name, indices = next(iter(groups.items()))
        measured.add(name)
        alpha, cols, w, h = atlases[name]
        ink = {}
        for index in sorted(indices):
            x, y = index % cols * w, index // cols * h
            box = alpha.crop((x, y, x+w, y+h)).getbbox()
            iw, ih = (box[2]-box[0], box[3]-box[1]) if box else (0, 0)
            ink[str(index)] = [iw, ih]
            if name in limits and (iw > limits[name][0] or ih > limits[name][1]):
                issue("drawing", path, f"Redraw {name} cel {index} ({iw}x{ih}) within "
                      f"{limits[name][0]}x{limits[name][1]} px. Keep pixel pitch.")
        if not any(width for width, _ in ink.values()):
            issue("drawing", path, f"No visible ink in {name}.")
        layer = dict(node=path, kind=kind, sheet=name, tilePx=[w, h], inkPx=ink)
        layers.append(layer)
        return layer

    def check_pitch(layer, pitch):
        layer["pitchXY"] = [round(p, 6) for p in pitch]
        if any(abs(p-1) > 1e-5 for p in pitch):
            issue("pitch", layer["node"], f"{layer['kind']} pitch {layer['pitchXY']}. "
                  "Restore unit transforms or correct the constant particle width.")

    def walk(node, parent, path, rotated=False):
        path += "/" + node.get("name", "root")
        scale = node.get("localScale") or {}
        local = tuple(abs(float(scale.get(axis, 1))) for axis in "xy")
        world = tuple(a*b for a, b in zip(parent, local))
        rotated = rotated or any((node.get("localEulerAngles") or {}).values())
        sr = node.get("spriteRenderer") or {}
        if sr.get("enabled"):
            refs = list(sr.get("animatedSprites") or [])
            if sr.get("sprite"):
                refs.append(sr["sprite"])
            layer = measure(path, "sprite", refs)
            if layer:
                if rotated:
                    issue("unverified", path, "Verify rotated sprite edges and transforms in Unity.")
                else:
                    check_pitch(layer, world)
        ps = node.get("particleSystem") or {}
        tsa = ps.get("textureSheetAnimation") or {}
        if ps and (ps.get("renderer") or {}).get("enabled", True):
            refs = tsa.get("sprites") if tsa.get("enabled") and tsa.get("mode") == "Sprites" else []
            layer = measure(path, "particle", refs or [])
            if layer:
                main = ps.get("main") or {}
                size = main.get("startSize") or {}
                effective = {"Local": local, "Hierarchy": world, "Shape": (1, 1)}.get(main.get("scalingMode", "Local"))
                if (not effective or rotated or (ps.get("sizeOverLifetime") or {}).get("enabled")
                        or size.get("mode") != "Constant" or "constant" not in size):
                    issue("unverified", path, "Check rotation, scaling or animated size over every tick in Unity.")
                else:
                    # Shuriken Sprites mode preserves the aspect from the tile width on both axes.
                    width = layer["tilePx"][0]
                    value = float(size["constant"])
                    if not math.isfinite(value):
                        raise ValueError(f"{path}: invalid particle size")
                    if effective[0] > 0 and math.isclose(*effective):
                        expected = width / (50 * effective[0])
                        layer["nativeStartSize"] = expected
                        if repair and not math.isclose(expected, value, rel_tol=1e-6):
                            fixes.append(dict(node=path, field="startSize.constant", before=value, after=expected))
                            size["constant"] = value = expected
                    check_pitch(layer, [value * s * 50 / width for s in effective])
        for child in node.get("children") or []:
            walk(child, world, path, rotated)

    walk(spec["root"], (1, 1), "")
    # Procedural clips may be referenced only by plan code, with no sprite renderer in the tree.
    for clip in (spec.get("luauScript") or {}).get("proceduralSprites") or []:
        name = clip["name"]
        if name in atlases:
            measure("luauScript/" + name, "procedural", [
                {"assetPath": "inline://" + name, "frameIndex": i} for i in range(clip["frameCount"])])
    if not layers and not issues:
        issue("unverified", "root", "No measurable sprite layer.")
    for unused in sorted(set(limits) - measured):
        issue("unverified", unused, "No measured layer uses the requested sheet.")
    report = dict(layers=layers, issues=issues, fixes=fixes)
    if capture is not None:
        capture = capture.get("vfxPreview", capture)
        metrics = capture.get("metrics") or capture
        report["render"] = {key: metrics.get(key) for key in (
            "target", "texelToScreenRatio", "effectToActorSizeRatio", "peakOpaqueActorPct", "afterEndOccupiedPixels")}
        frames = capture.get("frames") or []
        if frames:
            peak = max(frames, key=lambda f: f.get("effectToActorSizeRatio", 0))
            # Per-frame bounds include simultaneous layers. The renderer excludes the
            # lingering cast/wake when computing its per-phase footprint warning.
            report["render"].update(largestCompositeMs=peak.get("ms"), effectBoundsPx=peak.get("effectBoundsPx"))
        ratio = metrics.get("texelToScreenRatio")
        if not ratio:
            issue("unverified", "Unity", "No visible pitch sample. Render the full effect.")
        elif abs(ratio-1) > .01 or "non_native_pitch" in metrics.get("warnings", []):
            issue("pitch", "Unity", f"Observed pitch {ratio}. Inspect scaling and size over lifetime.")
        for warning in metrics.get("warnings", []):
            if warning in ("oversized_effect", "undersized_effect"):
                issue("footprint", "Unity", f"{warning}. Compare ink with effectBoundsPx. "
                      "Redraw the shape or change particle travel, radius or lifetime.")
            elif warning != "non_native_pitch":
                issue("render", "Unity", warning)
    return dict(ok=not issues, **report)
