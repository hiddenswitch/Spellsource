"""Strict -cv3 pixel-art LoRA prompt enhancer and validator for Spellsource art generation.

Enforces the training caption distribution across all supported model targets:
- qwen2_1_rgba: Qwen 2.1 T2I RGBA (mandatory RGBA prefix/suffix, text_generate=False, #21215c outline allowed, zero body hexes)
- krea2_rgb: Krea 2 T2I RGB (zero hex codes anywhere, vivid high-contrast background with OKLab distance >= 0.20)
- qwen2_1_edit_rgba: Qwen 2.1 Photoreal Edit RGBA (#FFFFFF reference mention + #21215c outline allowed, zero body hexes)
- krea2_edit_rgb: Krea 2 Photoreal Edit RGB (#FFFFFF reference mention allowed, zero body hexes)
- flux3_pixel: FLUX 3 pixel LoRA (grounded <subject_N> prose + [0, 1000] BBox JSON suffix + optional 16-hex palette prefix)

Also enforces:
- ASCII 'x' only (Unicode '×' is normalized/flagged)
- Constant-scale 16-multiple canvas math: (canvas_w, canvas_h) = (art_w * scale, art_h * scale), both % 16 == 0
- Disjoint artist facial grammar (Spellsource vs Paul Robertson vs Nolan Fabricius)
- Backticked verbatim escape hatch (`...`): passes raw prompt through stripped of outer backticks without rewriting
"""

from __future__ import annotations

import json
import math
import re
from typing import Any

from .ase_ops import parse_hex_color
from .pixel_tools import oklab_distance

QWEN_RGBA_PREFIX = "This is an RGBA image with transparency. "
QWEN_RGBA_SUFFIX = " The image has alpha channel and the background is transparent."

HEX_PATTERN = re.compile(r"#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?\b")
ALLOWED_OUTLINE_HEXES = {"#21215c", "#212160", "#1d1e5f"}

SUPPORTED_MODEL_ALIASES: dict[str, str] = {
    "qwen2_1_rgba": "qwen2_1_rgba",
    "qwen_image21_pixel": "qwen2_1_rgba",
    "qwen_image21": "qwen2_1_rgba",
    "krea2_rgb": "krea2_rgb",
    "krea2_pixel": "krea2_rgb",
    "krea2": "krea2_rgb",
    "qwen2_1_edit_rgba": "qwen2_1_edit_rgba",
    "qwen_image21_edit": "qwen2_1_edit_rgba",
    "krea2_edit_rgb": "krea2_edit_rgb",
    "krea2_edit": "krea2_edit_rgb",
    "flux3_pixel": "flux3_pixel",
    "flux3": "flux3_pixel",
}
SUPPORTED_MODELS = set(SUPPORTED_MODEL_ALIASES.values())
FORBIDDEN_MODELS = {"minimax_h3", "hunyuan_image3"}

ARTIST_GRAMMARS: dict[str, dict[str, str]] = {
    "spellsource": {
        "style_tag": "Spellsource pixel art",
        "face_grammar": "solid dark-navy pixel dot eyes with no white sclera",
        "outline_clause": "crisp 1px dark-indigo (#21215c) exterior outline",
        "krea_outline_clause": "crisp 1px dark-indigo exterior outline",
    },
    "paul_robertson": {
        "style_tag": "Paul Robertson pixel art",
        "face_grammar": "expressive white-sclera eyes with dark pupil dots and bouncy arcade proportions",
        "outline_clause": "crisp 1px dark-indigo (#21215c) exterior outline",
        "krea_outline_clause": "crisp 1px dark-indigo exterior outline",
    },
    "nolan_fabricius": {
        "style_tag": "Nolan Fabricius pixel art",
        "face_grammar": "grounded tactical miniature proportions with compact pixel-dot eyes",
        "outline_clause": "crisp 1px dark-indigo (#21215c) exterior outline",
        "krea_outline_clause": "crisp 1px dark-indigo exterior outline",
    },
}

DEFAULT_CONTRAST_BACKGROUNDS: list[tuple[str, str]] = [
    ("#2a8f7a", "solid deep teal matte background"),
    ("#c9893b", "solid warm ochre matte background"),
    ("#7b3f8c", "solid royal plum matte background"),
    ("#3a5ba0", "solid cobalt slate matte background"),
    ("#8d9938", "solid olive chartreuse matte background"),
]


def compute_canvas_geometry(
    art_width: int,
    art_height: int,
    scale: int = 8,
) -> dict[str, int]:
    """Computes constant-scale 16-multiple canvas dimensions without stretching pixels."""
    if art_width <= 0 or art_height <= 0:
        raise ValueError(f"art_width and art_height must be positive, got {art_width}x{art_height}")
    if scale not in (4, 8, 16, 32):
        raise ValueError(f"scale must be one of 4, 8, 16, 32; got {scale}")

    raw_w = art_width * scale
    raw_h = art_height * scale
    # Constant-scale padding to nearest 16-multiple so pixel blocks stay strictly square
    canvas_w = int(math.ceil(raw_w / 16.0) * 16)
    canvas_h = int(math.ceil(raw_h / 16.0) * 16)
    padded_art_w = canvas_w // scale
    padded_art_h = canvas_h // scale
    return {
        "artWidth": art_width,
        "artHeight": art_height,
        "paddedArtWidth": padded_art_w,
        "paddedArtHeight": padded_art_h,
        "scale": scale,
        "canvasWidth": canvas_w,
        "canvasHeight": canvas_h,
    }


def validate_background_contrast(
    background_hex: str,
    subject_hexes: list[str],
    *,
    min_oklab_distance: float = 0.20,
) -> dict[str, Any]:
    """Validates that background_hex maintains OKLab Euclidean distance >= 0.20 from every subject/outline hex."""
    bg_rgb = parse_hex_color(background_hex)[:3]
    min_dist = 999.0
    closest_hex: str | None = None
    violations: list[dict[str, Any]] = []

    for sh in subject_hexes:
        s_rgb = parse_hex_color(sh)[:3]
        d = oklab_distance(bg_rgb, s_rgb)
        if d < min_dist:
            min_dist = d
            closest_hex = sh
        if d < min_oklab_distance:
            violations.append(
                {
                    "subjectHex": sh.lower(),
                    "oklabDistance": round(d, 4),
                    "requiredMinimum": min_oklab_distance,
                }
            )

    return {
        "backgroundHex": f"#{bg_rgb[0]:02x}{bg_rgb[1]:02x}{bg_rgb[2]:02x}",
        "passed": len(violations) == 0,
        "minOklabDistance": round(min_dist if closest_hex else 1.0, 4),
        "closestSubjectHex": closest_hex.lower() if closest_hex else None,
        "violations": violations,
    }


def _select_contrasting_background(subject_hexes: list[str]) -> tuple[str, str]:
    check_list = list(subject_hexes) + ["#21215c"]
    best_pair = DEFAULT_CONTRAST_BACKGROUNDS[0]
    best_dist = -1.0
    for bg_hex, bg_desc in DEFAULT_CONTRAST_BACKGROUNDS:
        res = validate_background_contrast(bg_hex, check_list)
        if res["passed"]:
            return (bg_hex, bg_desc)
        if res["minOklabDistance"] > best_dist:
            best_dist = res["minOklabDistance"]
            best_pair = (bg_hex, bg_desc)
    return best_pair


def _validate_flux3_bboxes(bboxes: list[dict[str, Any]], expected_subjects: set[str]) -> list[dict[str, Any]]:
    normalized: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for entry in bboxes:
        sid = str(entry.get("id", "")).strip()
        if not re.fullmatch(r"<subject_\d+>", sid):
            raise ValueError(f"FLUX 3 bbox id must match '<subject_N>', got {sid!r}")
        box = entry.get("bbox")
        if not isinstance(box, (list, tuple)) or len(box) != 4:
            raise ValueError(f"FLUX 3 bbox for {sid} must be [x1, y1, x2, y2], got {box!r}")
        x1, y1, x2, y2 = [int(v) for v in box]
        if not (0 <= x1 < x2 <= 1000 and 0 <= y1 < y2 <= 1000):
            raise ValueError(
                f"FLUX 3 bbox for {sid} must satisfy 0 <= x1 < x2 <= 1000 and 0 <= y1 < y2 <= 1000, got {[x1, y1, x2, y2]}"
            )
        seen_ids.add(sid)
        normalized.append({"id": sid, "bbox": [x1, y1, x2, y2]})

    missing = expected_subjects - seen_ids
    if missing:
        raise ValueError(f"FLUX 3 prose mentions {sorted(missing)} without matching BBox entries")
    extra = seen_ids - expected_subjects
    if extra:
        raise ValueError(f"FLUX 3 BBox entries {sorted(extra)} are not grounded in prose")
    return normalized


def _strip_disallowed_hexes(text: str, allowed_lower: set[str]) -> tuple[str, list[str]]:
    removed: list[str] = []

    def _repl(match: re.Match[str]) -> str:
        token = match.group(0)
        if token.lower() in allowed_lower:
            return token.lower()
        removed.append(token)
        return ""

    cleaned = HEX_PATTERN.sub(_repl, text)
    cleaned = re.sub(r"\(\s*\)", "", cleaned)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned).strip()
    return cleaned, removed


def art_lora_enhance_prompt(
    brief: str,
    *,
    model: str = "krea2_rgb",
    artist_style: str = "spellsource",
    art_width: int = 68,
    art_height: int = 68,
    art_size: str | None = None,
    scale: int = 8,
    projection: str = "three-quarter front-right",
    view: str | None = None,
    artist: str | None = None,
    background_mode: str | None = None,
    subject_hexes: list[str] | None = None,
    background_hex: str | None = None,
    background_description: str | None = None,
    flux3_palette: list[str] | None = None,
    palette_hexes: list[str] | None = None,
    flux3_bboxes: list[dict[str, Any]] | None = None,
    layout_bboxes: list[dict[str, Any]] | None = None,
    has_character_face: bool = True,
) -> dict[str, Any]:
    """Formats and strictly validates a Spellsource -cv3 LoRA inference prompt.

    If `brief` is wrapped in single backticks (`...`), returns the verbatim inner string
    without prompt-enhancing rewrites while still computing valid 16-multiple canvas geometry.
    """
    if art_size:
        parts = art_size.lower().replace("×", "x").split("x")
        if len(parts) == 2 and parts[0].strip().isdigit() and parts[1].strip().isdigit():
            art_width = int(parts[0].strip())
            art_height = int(parts[1].strip())
    if view:
        projection = view
    if artist:
        artist_style = artist
    if palette_hexes is not None and flux3_palette is None:
        flux3_palette = palette_hexes
    if layout_bboxes is not None and flux3_bboxes is None:
        flux3_bboxes = layout_bboxes
    if background_mode == "none" and background_description is None:
        background_description = "full-bleed painted pixel scene"

    raw_model_key = model.strip().lower().replace("-", "_")
    if any(raw_model_key.startswith(fb) for fb in FORBIDDEN_MODELS):
        raise ValueError(
            f"Model {model!r} is disabled in Spellsource authoring workspaces; use qwen2_1_rgba, krea2_rgb, or flux3_pixel."
        )
    model_key = SUPPORTED_MODEL_ALIASES.get(raw_model_key, raw_model_key)
    if model_key not in SUPPORTED_MODELS:
        raise ValueError(f"Unsupported model {model!r}; expected one of {sorted(SUPPORTED_MODELS)}")

    geometry = compute_canvas_geometry(art_width, art_height, scale)
    stripped = brief.strip()

    # Backtick verbatim escape hatch
    if len(stripped) >= 2 and stripped.startswith("`") and stripped.endswith("`") and "`" not in stripped[1:-1]:
        verbatim = stripped[1:-1]
        return {
            "model": model_key,
            "verbatim": True,
            "verbatimEscape": True,
            "prompt": verbatim,
            "enhancedPrompt": verbatim,
            "inferenceConfig": {
                "width": geometry["canvasWidth"],
                "height": geometry["canvasHeight"],
                "scale": geometry["scale"],
                "artWidth": geometry["paddedArtWidth"],
                "artHeight": geometry["paddedArtHeight"],
                "text_generate": False if model_key.startswith("qwen") else None,
            },
            "geometry": geometry,
            "warnings": [],
        }

    warnings: list[str] = []
    normalized_brief = stripped
    if "×" in normalized_brief:
        normalized_brief = normalized_brief.replace("×", "x")
        warnings.append("Replaced Unicode '×' with ASCII 'x' to match -cv3 tokenizer distribution.")

    style_key = artist_style.strip().lower().replace(" ", "_").replace("-", "_")
    if style_key not in ARTIST_GRAMMARS:
        raise ValueError(f"Unsupported artist_style {artist_style!r}; expected one of {sorted(ARTIST_GRAMMARS)}")
    grammar = ARTIST_GRAMMARS[style_key]

    # Enforce disjoint artist facial grammar check
    if style_key == "spellsource" and re.search(r"\bwhite[- ]sclera\b", normalized_brief, flags=re.IGNORECASE):
        raise ValueError(
            "Disjoint artist grammar violation: Spellsource style uses solid dark pixel-dot eyes without white sclera (white sclera belongs to paul_robertson)."
        )

    subj_palette = list(subject_hexes or [])
    contrast_report: dict[str, Any] | None = None
    if background_hex is not None:
        contrast_report = validate_background_contrast(background_hex, subj_palette + ["#21215c"])
        if not contrast_report["passed"]:
            raise ValueError(
                f"Background {background_hex} fails OKLab >= 0.20 contrast rule (min distance {contrast_report['minOklabDistance']} against {contrast_report['closestSubjectHex']})."
            )

    sc = geometry["scale"]
    aw = geometry["paddedArtWidth"]
    ah = geometry["paddedArtHeight"]

    if model_key == "qwen2_1_rgba":
        cleaned_body, removed_hexes = _strip_disallowed_hexes(normalized_brief, ALLOWED_OUTLINE_HEXES)
        if removed_hexes:
            warnings.append(f"Stripped non-outline body hex codes from Qwen RGBA prose: {removed_hexes}")
        face_clause = f", {grammar['face_grammar']}" if has_character_face else ""
        core = (
            f"{grammar['style_tag']}, {aw}x{ah} art grid rendered at {sc}x square pixel blocks, "
            f"{projection} view. {cleaned_body.rstrip('.')}{face_clause}. "
            f"{grammar['outline_clause'].capitalize()}, top-left 3-step cel-shaded pixel clusters, zero dithering, zero anti-aliasing."
        )
        final_prompt = f"{QWEN_RGBA_PREFIX}{core}{QWEN_RGBA_SUFFIX}"
        # Final validation check
        for hx in HEX_PATTERN.findall(final_prompt):
            if hx.lower() not in ALLOWED_OUTLINE_HEXES:
                raise ValueError(f"Unexpected body hex {hx} remained in Qwen RGBA prompt")

    elif model_key == "krea2_rgb":
        cleaned_body, removed_hexes = _strip_disallowed_hexes(normalized_brief, set())
        if removed_hexes:
            warnings.append(f"Stripped hex codes from Krea 2 RGB prose (zero hex codes permitted): {removed_hexes}")
        if background_description:
            bg_clause, _ = _strip_disallowed_hexes(background_description, set())
        else:
            chosen_hex, chosen_desc = _select_contrasting_background(subj_palette)
            bg_clause = chosen_desc
            if contrast_report is None:
                contrast_report = validate_background_contrast(chosen_hex, subj_palette + ["#21215c"])
        face_clause = f", {grammar['face_grammar']}" if has_character_face else ""
        cw = geometry["canvasWidth"]
        ch = geometry["canvasHeight"]
        grid_desc = (
            f"drawn {cw}x{ch} px at {sc}x scale (64x64-pixel sprite centered on a {aw}x{ah} grid with a 2-cell border margin)"
            if aw == 68 and ah == 68 and sc == 8
            else f"{aw}x{ah} art grid ({cw}x{ch} px rendered as crisp {sc}x{sc} square pixel blocks)"
        )
        final_prompt = (
            f"{grammar['style_tag']}, {grid_desc}, "
            f"{projection} view. {cleaned_body.rstrip('.')}{face_clause}. "
            f"{grammar['krea_outline_clause'].capitalize()}, top-left 3-step cel shading, zero dithering, "
            f"isolated on a {bg_clause}."
        )
        if HEX_PATTERN.search(final_prompt):
            raise ValueError("Krea 2 RGB prompt must contain zero hex codes")

    elif model_key == "qwen2_1_edit_rgba":
        allowed = ALLOWED_OUTLINE_HEXES | {"#ffffff"}
        cleaned_body, removed_hexes = _strip_disallowed_hexes(normalized_brief, allowed)
        if removed_hexes:
            warnings.append(f"Stripped body hex codes from Qwen Edit RGBA prose: {removed_hexes}")
        core = (
            f"Convert the subject on the solid #FFFFFF reference background into {grammar['style_tag']} "
            f"on an {aw}x{ah} pixel grid ({sc}x square pixel blocks), {projection} view. "
            f"{cleaned_body.rstrip('.')}. {grammar['outline_clause'].capitalize()}, top-left 3-step cel shading."
        )
        final_prompt = f"{QWEN_RGBA_PREFIX}{core}{QWEN_RGBA_SUFFIX}"

    elif model_key == "krea2_edit_rgb":
        cleaned_body, removed_hexes = _strip_disallowed_hexes(normalized_brief, {"#ffffff"})
        if removed_hexes:
            warnings.append(f"Stripped body hex codes from Krea Edit RGB prose: {removed_hexes}")
        _, auto_bg_desc = _select_contrasting_background(subj_palette)
        bg_clause, _ = _strip_disallowed_hexes(background_description or auto_bg_desc, set())
        cw = geometry["canvasWidth"]
        ch = geometry["canvasHeight"]
        grid_desc = (
            f"drawn {cw}x{ch} px at {sc}x scale (64x64-pixel sprite centered on a {aw}x{ah} grid with a 2-cell border margin)"
            if aw == 68 and ah == 68 and sc == 8
            else f"on a {aw}x{ah} pixel grid ({cw}x{ch} px, {sc}x{sc} square pixel blocks)"
        )
        final_prompt = (
            f"Convert the subject from the reference image into {grammar['style_tag']}, "
            f"{grid_desc}, {projection} view. "
            f"{cleaned_body.rstrip('.')}. {grammar['krea_outline_clause'].capitalize()}, top-left 3-step cel shading, "
            f"placed on a {bg_clause}."
        )

    else:  # flux3_pixel
        palette_prefix = ""
        if flux3_palette is not None:
            if len(flux3_palette) != 16:
                raise ValueError(f"FLUX 3 palette prefix requires exactly 16 hex colors, got {len(flux3_palette)}")
            norm_pal = []
            for c in flux3_palette:
                r, g, b, _a = parse_hex_color(c)
                norm_pal.append(f"#{r:02x}{g:02x}{b:02x}")
            palette_prefix = f"Use this 16-color pixel-art palette: {', '.join(norm_pal)}. "

        cleaned_body, removed_hexes = _strip_disallowed_hexes(normalized_brief, set())
        if removed_hexes:
            warnings.append(f"Moved inline body hexes out of FLUX 3 prose: {removed_hexes}")

        grounded_tags = set(re.findall(r"<subject_\d+>", cleaned_body))
        if not grounded_tags:
            cleaned_body = f"<subject_0> {cleaned_body}"
            grounded_tags = {"<subject_0>"}

        raw_bboxes = flux3_bboxes if flux3_bboxes is not None else [{"id": "<subject_0>", "bbox": [120, 100, 880, 920]}]
        validated_bboxes = _validate_flux3_bboxes(raw_bboxes, grounded_tags)
        bbox_json = json.dumps(validated_bboxes, separators=(", ", ": "))

        final_prompt = (
            f"{palette_prefix}{grammar['style_tag']}, {projection} view: {cleaned_body.rstrip('.')}. "
            f"Top-left 3-step cel shading, crisp 1px dark-indigo exterior outline, zero dithering. "
            f"Draw each art pixel as a square {sc}x{sc} block. {bbox_json}"
        )

    if "×" in final_prompt:
        raise AssertionError("Unicode '×' leaked into final prompt")

    return {
        "model": model_key,
        "artistStyle": style_key,
        "verbatim": False,
        "verbatimEscape": False,
        "prompt": final_prompt,
        "enhancedPrompt": final_prompt,
        "inferenceConfig": {
            "width": geometry["canvasWidth"],
            "height": geometry["canvasHeight"],
            "scale": geometry["scale"],
            "artWidth": geometry["paddedArtWidth"],
            "artHeight": geometry["paddedArtHeight"],
            "text_generate": False if model_key.startswith("qwen") else None,
        },
        "geometry": geometry,
        "backgroundContrast": contrast_report,
        "warnings": warnings,
    }
