"""Pixel-art grid snapping, OKLab palette quantization, and Spellsource style/jaggie lint rules.

Integrates `pixel_art` (`pixel_art.generate.fixer.fix_sprite`, `pixel_art.rules.evaluate_objectives`)
when available in the Python runtime, with a complete pure-Python/Pillow/OKLab fallback so every tool
works deterministically in zero-GPU / minimal sandbox containers.
"""

from __future__ import annotations

import base64
import io
import math
from pathlib import Path
from typing import Any

from PIL import Image

from .ase_ops import parse_hex_color, resolve_confined_path, rgba_to_hex
from .aseprite_codec import read_aseprite


def srgb_to_oklab(r: int, g: int, b: int) -> tuple[float, float, float]:
    """Converts 8-bit sRGB (0..255) to perceptual OKLab (L in 0..1, a, b)."""

    def _lin(c: int) -> float:
        v = c / 255.0
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4

    lr, lg, lb = _lin(r), _lin(g), _lin(b)
    l_ = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb
    m_ = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb
    s_ = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb

    l_c = l_ ** (1.0 / 3.0) if l_ > 0.0 else 0.0
    m_c = m_ ** (1.0 / 3.0) if m_ > 0.0 else 0.0
    s_c = s_ ** (1.0 / 3.0) if s_ > 0.0 else 0.0

    L = 0.2104542553 * l_c + 0.7936177850 * m_c - 0.0040720468 * s_c
    a = 1.9779984951 * l_c - 2.4285922050 * m_c + 0.4505937099 * s_c
    b_val = 0.0259040371 * l_c + 0.7827717662 * m_c - 0.8086757660 * s_c
    return (L, a, b_val)


def oklab_distance(rgb1: tuple[int, int, int], rgb2: tuple[int, int, int]) -> float:
    l1, a1, b1 = srgb_to_oklab(*rgb1)
    l2, a2, b2 = srgb_to_oklab(*rgb2)
    return math.sqrt((l1 - l2) ** 2 + (a1 - a2) ** 2 + (b1 - b2) ** 2)


def _load_image_from_input(
    path: str | Path | None = None,
    *,
    base64_png: str | None = None,
    frame_index: int = 0,
    workspace_root: str | Path | None = None,
) -> tuple[Image.Image, Path | None]:
    if base64_png:
        raw = base64.b64decode(base64_png)
        return Image.open(io.BytesIO(raw)).convert("RGBA"), None
    if path is None:
        raise ValueError("Either path or base64_png must be provided")
    resolved = resolve_confined_path(path, workspace_root)
    if resolved.suffix.lower() in (".ase", ".aseprite"):
        doc = read_aseprite(resolved)
        f_idx = max(0, min(len(doc.frames) - 1, int(frame_index)))
        return doc.composite_frame(f_idx), resolved
    return Image.open(resolved).convert("RGBA"), resolved


def _encode_png_base64(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _snap_block_majority(img: Image.Image, scale: int, alpha_threshold: int = 128) -> Image.Image:
    """Snaps an upscaled NxN block pixel-art render down to 1x native art pixels via central/mode sampling."""
    if scale <= 1:
        out = img.copy()
    else:
        nw = max(1, img.width // scale)
        nh = max(1, img.height // scale)
        src = img.tobytes()
        sw = img.width
        out_buf = bytearray(nw * nh * 4)
        margin = max(0, scale // 4)
        for ay in range(nh):
            for ax in range(nw):
                counts: dict[tuple[int, int, int], int] = {}
                transparent_votes = 0
                total_votes = 0
                y0 = ay * scale + margin
                y1 = min(img.height, (ay + 1) * scale - margin)
                x0 = ax * scale + margin
                x1 = min(img.width, (ax + 1) * scale - margin)
                if y1 <= y0:
                    y0, y1 = ay * scale, min(img.height, (ay + 1) * scale)
                if x1 <= x0:
                    x0, x1 = ax * scale, min(img.width, (ax + 1) * scale)
                for py in range(y0, y1):
                    for px in range(x0, x1):
                        off = (py * sw + px) * 4
                        a = src[off + 3]
                        total_votes += 1
                        if a < alpha_threshold:
                            transparent_votes += 1
                        else:
                            rgb = (src[off], src[off + 1], src[off + 2])
                            counts[rgb] = counts.get(rgb, 0) + 1
                dst_off = (ay * nw + ax) * 4
                if transparent_votes * 2 > total_votes or not counts:
                    out_buf[dst_off : dst_off + 4] = b"\x00\x00\x00\x00"
                else:
                    best_rgb = max(counts.items(), key=lambda kv: kv[1])[0]
                    out_buf[dst_off : dst_off + 4] = bytes((*best_rgb, 255))
        out = Image.frombytes("RGBA", (nw, nh), bytes(out_buf))
        return out

    # Clean semi-transparent fringe at 1x
    raw = bytearray(out.tobytes())
    for off in range(0, len(raw), 4):
        if raw[off + 3] < alpha_threshold:
            raw[off : off + 4] = b"\x00\x00\x00\x00"
        else:
            raw[off + 3] = 255
    return Image.frombytes("RGBA", out.size, bytes(raw))


def art_pixel_snap_and_fix(
    path: str | Path | None = None,
    *,
    base64_png: str | None = None,
    scale: int = 8,
    max_colors: int = 24,
    mode: str = "rules",
    output_png_path: str | Path | None = None,
    workspace_root: str | Path | None = None,
) -> dict[str, Any]:
    """Snaps an 8x/16x/32x block pixel-art generation to 1x native pixels and removes sub-pixel artifacts."""
    img, resolved = _load_image_from_input(path, base64_png=base64_png, workspace_root=workspace_root)
    sc = max(1, int(scale))
    backend_used = "builtin_block_snap"

    snapped: Image.Image | None = None
    if mode in ("rules", "hybrid") and sc > 1:
        try:
            import numpy as np
            import torch
            from pixel_art.generate.fixer import fix_sprite

            arr = np.asarray(img, dtype=np.float32) / 255.0
            tensor = torch.from_numpy(arr).permute(2, 0, 1)
            fixer_mode = "rules" if mode == "rules" else "hybrid"
            res = fix_sprite(tensor, scale=sc, mode=fixer_mode, spec_name="spellsource")
            native_t = getattr(res, "native", None)
            if native_t is not None:
                np_out = (native_t.detach().cpu().clamp(0.0, 1.0).permute(1, 2, 0).numpy() * 255.0).round().astype("uint8")
                snapped = Image.fromarray(np_out, mode="RGBA")
                backend_used = f"pixel_art.fix_sprite({fixer_mode})"
        except Exception:
            snapped = None

    if snapped is None:
        snapped = _snap_block_majority(img, sc)

    if max_colors and max_colors > 0:
        pal_res = _quantize_image_oklab(snapped, max_colors=max_colors)
        snapped = pal_res[0]
        palette_hex = pal_res[1]
    else:
        palette_hex = _extract_unique_hexes(snapped)

    saved_to: str | None = None
    if output_png_path is not None:
        out_p = resolve_confined_path(output_png_path, workspace_root)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        snapped.save(out_p, format="PNG")
        saved_to = str(out_p)

    return {
        "sourcePath": str(resolved) if resolved else None,
        "inputSize": [img.width, img.height],
        "nativeSize": [snapped.width, snapped.height],
        "scale": sc,
        "backend": backend_used,
        "palette": palette_hex,
        "colorCount": len(palette_hex),
        "outputPngPath": saved_to,
        "base64Png": _encode_png_base64(snapped),
    }


def _extract_unique_hexes(img: Image.Image) -> list[str]:
    raw = img.tobytes()
    seen: set[str] = set()
    for off in range(0, len(raw), 4):
        if raw[off + 3] >= 128:
            seen.add(f"#{raw[off]:02x}{raw[off + 1]:02x}{raw[off + 2]:02x}")
    return sorted(seen)


def _quantize_image_oklab(
    img: Image.Image,
    *,
    max_colors: int = 16,
    explicit_palette: list[str] | None = None,
) -> tuple[Image.Image, list[str]]:
    raw = bytearray(img.tobytes())
    opaque_counts: dict[tuple[int, int, int], int] = {}
    for off in range(0, len(raw), 4):
        if raw[off + 3] < 128:
            raw[off : off + 4] = b"\x00\x00\x00\x00"
        else:
            raw[off + 3] = 255
            rgb = (raw[off], raw[off + 1], raw[off + 2])
            opaque_counts[rgb] = opaque_counts.get(rgb, 0) + 1

    if not opaque_counts:
        return Image.frombytes("RGBA", img.size, bytes(raw)), []

    if explicit_palette:
        centers_rgb = [parse_hex_color(c)[:3] for c in explicit_palette]
    elif len(opaque_counts) <= max_colors:
        return (
            Image.frombytes("RGBA", img.size, bytes(raw)),
            [f"#{r:02x}{g:02x}{b:02x}" for r, g, b in sorted(opaque_counts.keys())],
        )
    else:
        # Deterministic farthest-first + weighted OKLab k-medoids on unique RGB colors
        sorted_unique = [rgb for rgb, _cnt in sorted(opaque_counts.items(), key=lambda kv: (-kv[1], kv[0]))]
        oklabs = {rgb: srgb_to_oklab(*rgb) for rgb in sorted_unique}
        centers_rgb = [sorted_unique[0]]
        while len(centers_rgb) < max_colors and len(centers_rgb) < len(sorted_unique):
            best_candidate = sorted_unique[0]
            best_min_d = -1.0
            for cand in sorted_unique:
                cl, ca, cb = oklabs[cand]
                min_d = min(
                    (cl - oklabs[c][0]) ** 2 + (ca - oklabs[c][1]) ** 2 + (cb - oklabs[c][2]) ** 2
                    for c in centers_rgb
                )
                weighted = min_d * (1.0 + 0.1 * math.log1p(opaque_counts[cand]))
                if weighted > best_min_d:
                    best_min_d = weighted
                    best_candidate = cand
            if best_candidate in centers_rgb:
                break
            centers_rgb.append(best_candidate)

    center_labs = [srgb_to_oklab(*c) for c in centers_rgb]
    lut: dict[tuple[int, int, int], tuple[int, int, int]] = {}
    for rgb in opaque_counts:
        l1, a1, b1 = srgb_to_oklab(*rgb)
        best_idx = min(
            range(len(centers_rgb)),
            key=lambda idx: (l1 - center_labs[idx][0]) ** 2
            + (a1 - center_labs[idx][1]) ** 2
            + (b1 - center_labs[idx][2]) ** 2,
        )
        lut[rgb] = centers_rgb[best_idx]

    used: set[str] = set()
    for off in range(0, len(raw), 4):
        if raw[off + 3] > 0:
            mapped = lut[(raw[off], raw[off + 1], raw[off + 2])]
            raw[off : off + 3] = bytes(mapped)
            used.add(f"#{mapped[0]:02x}{mapped[1]:02x}{mapped[2]:02x}")

    return Image.frombytes("RGBA", img.size, bytes(raw)), sorted(used)


def art_pixel_palettize(
    path: str | Path | None = None,
    *,
    base64_png: str | None = None,
    max_colors: int = 16,
    palette: list[str] | None = None,
    output_png_path: str | Path | None = None,
    workspace_root: str | Path | None = None,
) -> dict[str, Any]:
    """Quantizes or remaps a sprite in perceptual OKLab color space without blur or dithering."""
    img, resolved = _load_image_from_input(path, base64_png=base64_png, workspace_root=workspace_root)
    quantized, used_hex = _quantize_image_oklab(
        img,
        max_colors=max(1, int(max_colors)),
        explicit_palette=palette,
    )

    saved_to: str | None = None
    if output_png_path is not None:
        out_p = resolve_confined_path(output_png_path, workspace_root)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        quantized.save(out_p, format="PNG")
        saved_to = str(out_p)

    return {
        "sourcePath": str(resolved) if resolved else None,
        "size": [quantized.width, quantized.height],
        "palette": used_hex,
        "colorCount": len(used_hex),
        "outputPngPath": saved_to,
        "base64Png": _encode_png_base64(quantized),
    }


def art_pixel_lint_rules(
    path: str | Path | None = None,
    *,
    base64_png: str | None = None,
    frame_index: int = 0,
    expected_outline_hex: str = "#21215c",
    max_palette_colors: int = 32,
    workspace_root: str | Path | None = None,
) -> dict[str, Any]:
    """Evaluates Spellsource pixel-art quality rules: outline integrity, L-corner jaggies, stray pixels, and palette ramps."""
    img, resolved = _load_image_from_input(
        path,
        base64_png=base64_png,
        frame_index=frame_index,
        workspace_root=workspace_root,
    )
    w, h = img.size
    raw = img.tobytes()

    semi_transparent = 0
    opaque_pixels = 0
    isolated_singletons = 0
    exterior_pixels = 0
    matching_outline_exterior = 0
    double_thick_l_corners = 0

    outline_target = parse_hex_color(expected_outline_hex)[:3]
    colors: set[tuple[int, int, int]] = set()

    def _is_opaque(px: int, py: int) -> bool:
        if 0 <= px < w and 0 <= py < h:
            return raw[(py * w + px) * 4 + 3] >= 128
        return False

    def _rgb(px: int, py: int) -> tuple[int, int, int]:
        off = (py * w + px) * 4
        return (raw[off], raw[off + 1], raw[off + 2])

    for y in range(h):
        for x in range(w):
            a = raw[(y * w + x) * 4 + 3]
            if 0 < a < 255:
                semi_transparent += 1
            if a < 128:
                continue
            opaque_pixels += 1
            rgb = _rgb(x, y)
            colors.add(rgb)

            n4 = [
                _is_opaque(x - 1, y),
                _is_opaque(x + 1, y),
                _is_opaque(x, y - 1),
                _is_opaque(x, y + 1),
            ]
            n8_any = any(n4) or any(
                _is_opaque(nx, ny)
                for nx, ny in ((x - 1, y - 1), (x + 1, y - 1), (x - 1, y + 1), (x + 1, y + 1))
            )
            if not n8_any:
                isolated_singletons += 1

            if not all(n4):
                exterior_pixels += 1
                if oklab_distance(rgb, outline_target) <= 0.10:
                    matching_outline_exterior += 1

            # Detect 2-thick L-corners along same-color 1px stroke runs
            same_left = _is_opaque(x - 1, y) and _rgb(x - 1, y) == rgb
            same_right = _is_opaque(x + 1, y) and _rgb(x + 1, y) == rgb
            same_up = _is_opaque(x, y - 1) and _rgb(x, y - 1) == rgb
            same_down = _is_opaque(x, y + 1) and _rgb(x, y + 1) == rgb
            if (same_right and same_down and not (_is_opaque(x + 1, y + 1) and _rgb(x + 1, y + 1) == rgb)):
                if (_is_opaque(x + 1, y - 1) and _rgb(x + 1, y - 1) == rgb) or (
                    _is_opaque(x - 1, y + 1) and _rgb(x - 1, y + 1) == rgb
                ):
                    double_thick_l_corners += 1

    outline_coverage = (matching_outline_exterior / exterior_pixels) if exterior_pixels > 0 else 0.0

    external_metrics: dict[str, float] = {}
    try:
        import numpy as np
        import torch
        from pixel_art.rules import evaluate_objectives
        from pixel_art.rules.spec import load_spec

        spec = load_spec("spellsource")
        arr = np.asarray(img, dtype=np.float32) / 255.0
        tensor = torch.from_numpy(arr).permute(2, 0, 1)
        obj = evaluate_objectives(tensor, spec)
        for k, v in obj.items():
            if isinstance(v, (int, float)):
                external_metrics[str(k)] = round(float(v), 5)
            elif hasattr(v, "item"):
                external_metrics[str(k)] = round(float(v.item()), 5)
    except Exception:
        pass

    warnings: list[str] = []
    if opaque_pixels == 0:
        warnings.append("Sprite has zero opaque pixels.")
    if semi_transparent > 0:
        warnings.append(f"Found {semi_transparent} semi-transparent anti-aliased fringe pixels; run art_pixel_snap_and_fix.")
    if isolated_singletons > 0:
        warnings.append(f"Found {isolated_singletons} isolated 1px orphan noise pixels.")
    if len(colors) > max_palette_colors:
        warnings.append(
            f"Palette contains {len(colors)} unique colors (target <= {max_palette_colors}); run art_pixel_palettize."
        )
    if exterior_pixels > 0 and outline_coverage < 0.50:
        warnings.append(
            f"Exterior outline coverage for {expected_outline_hex} is {outline_coverage:.1%} (< 50%); consider outline_1px."
        )
    if double_thick_l_corners > max(4, exterior_pixels // 6):
        warnings.append(
            f"Detected {double_thick_l_corners} L-corner staircase pixels along strokes; smooth into clean 1px/2:1 runs."
        )

    return {
        "sourcePath": str(resolved) if resolved else None,
        "size": [w, h],
        "passed": len(warnings) == 0,
        "opaquePixels": opaque_pixels,
        "colorCount": len(colors),
        "palette": sorted(f"#{r:02x}{g:02x}{b:02x}" for r, g, b in colors),
        "semiTransparentPixels": semi_transparent,
        "isolatedSingletons": isolated_singletons,
        "doubleThickLCorners": double_thick_l_corners,
        "exteriorPixels": exterior_pixels,
        "outlineCoverage": round(outline_coverage, 4),
        "expectedOutlineHex": expected_outline_hex.lower(),
        "pixelArtRuleMetrics": external_metrics,
        "warnings": warnings,
    }
