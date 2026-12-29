"""High-level .aseprite 1.3 inspection, zoomed grid viewer, transactional drawing ops, and Unity 50 PPU sprite-sheet exporter."""

from __future__ import annotations

import base64
from collections import deque
import io
import math
import os
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

from .aseprite_codec import (
    AsepriteCel,
    AsepriteDocument,
    AsepriteFrame,
    AsepriteLayer,
    AsepriteSlice,
    AsepriteSliceKey,
    AsepriteTag,
    cel_duration_ms,
    read_aseprite,
    write_aseprite,
)

SPELLSOURCE_OUTLINE_HEX = "#21215c"
MAX_UNDO_HISTORY = 50


class PathConfinementError(PermissionError):
    """Raised when a path escapes the configured workspace root."""


class _UndoHistoryManager:
    def __init__(self, max_steps: int = MAX_UNDO_HISTORY) -> None:
        self._max_steps = max_steps
        self._undo: dict[str, deque[bytes]] = {}
        self._redo: dict[str, deque[bytes]] = {}

    def push(self, resolved_path: Path, snapshot: bytes) -> None:
        key = str(resolved_path)
        stack = self._undo.setdefault(key, deque(maxlen=self._max_steps))
        stack.append(snapshot)
        self._redo.pop(key, None)

    def undo(self, resolved_path: Path, current_bytes: bytes) -> bytes:
        key = str(resolved_path)
        stack = self._undo.get(key)
        if not stack:
            raise ValueError(f"No undo history available for {resolved_path.name}")
        prev = stack.pop()
        self._redo.setdefault(key, deque(maxlen=self._max_steps)).append(current_bytes)
        return prev

    def redo(self, resolved_path: Path, current_bytes: bytes) -> bytes:
        key = str(resolved_path)
        stack = self._redo.get(key)
        if not stack:
            raise ValueError(f"No redo history available for {resolved_path.name}")
        nxt = stack.pop()
        self._undo.setdefault(key, deque(maxlen=self._max_steps)).append(current_bytes)
        return nxt

    def counts(self, resolved_path: Path) -> tuple[int, int]:
        key = str(resolved_path)
        return len(self._undo.get(key, ())), len(self._redo.get(key, ()))


_HISTORY = _UndoHistoryManager()


def resolve_confined_path(path: str | Path, workspace_root: str | Path | None = None) -> Path:
    """Resolves a target path strictly inside SPELLSOURCE_ART_ROOT / workspace_root, rejecting .. and symlink escapes."""
    root_raw = workspace_root or os.environ.get("SPELLSOURCE_ART_ROOT") or os.getcwd()
    root = Path(root_raw).resolve()
    candidate_in = Path(path)
    if not candidate_in.is_absolute():
        candidate = (root / candidate_in).resolve()
    else:
        candidate = candidate_in.resolve()

    if candidate != root and root not in candidate.parents:
        # Also allow sibling `/workspace/artifacts` when confined to `/workspace/art` (Besprited saves to `/workspace/artifacts`).
        allowed_artifacts = (root.parent / "artifacts").resolve() if workspace_root is None and root.name == "art" else None
        if not (
            allowed_artifacts is not None
            and (candidate == allowed_artifacts or allowed_artifacts in candidate.parents)
        ):
            raise PathConfinementError(
                f"Path {str(path)!r} resolves to {str(candidate)!r}, outside confined workspace root {str(root)!r}"
            )
    return candidate


def parse_hex_color(value: str | list[int] | tuple[int, ...]) -> tuple[int, int, int, int]:
    """Parses '#RRGGBB', '#RRGGBBAA', or [R,G,B,(A)] into an (R, G, B, A) 4-tuple."""
    if isinstance(value, (list, tuple)):
        if len(value) == 3:
            return (int(value[0]) & 255, int(value[1]) & 255, int(value[2]) & 255, 255)
        if len(value) == 4:
            return (int(value[0]) & 255, int(value[1]) & 255, int(value[2]) & 255, int(value[3]) & 255)
        raise ValueError(f"Color sequence must have 3 or 4 components, got {value!r}")
    s = str(value).strip()
    if s.lower() == "transparent":
        return (0, 0, 0, 0)
    if s.startswith("#"):
        s = s[1:]
    if len(s) == 6:
        return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16), 255)
    if len(s) == 8:
        return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16), int(s[6:8], 16))
    raise ValueError(f"Invalid hex color {value!r}; expected #RRGGBB or #RRGGBBAA")


def rgba_to_hex(rgba: tuple[int, int, int, int]) -> str:
    r, g, b, a = rgba
    if a == 255:
        return f"#{r:02x}{g:02x}{b:02x}"
    return f"#{r:02x}{g:02x}{b:02x}{a:02x}"


def art_ase_inspect(
    path: str | Path,
    *,
    workspace_root: str | Path | None = None,
) -> dict[str, Any]:
    """Inspects an .aseprite 1.3 file and returns canvas metadata, layer hierarchy, tags, slices, and active palette."""
    resolved = resolve_confined_path(path, workspace_root)
    doc = read_aseprite(resolved)

    used_colors: set[str] = set()
    for f_idx in range(len(doc.frames)):
        img = doc.composite_frame(f_idx)
        raw = img.tobytes()
        for off in range(0, len(raw), 4):
            if raw[off + 3] > 0:
                used_colors.add(rgba_to_hex((raw[off], raw[off + 1], raw[off + 2], raw[off + 3])))

    undo_count, redo_count = _HISTORY.counts(resolved)
    return {
        "fileName": resolved.name,
        "path": str(resolved),
        "width": doc.width,
        "height": doc.height,
        "colorDepth": doc.color_depth,
        "pixelsPerUnit": doc.pixels_per_unit,
        "frameCount": len(doc.frames),
        "frameDurationsMs": [f.duration_ms for f in doc.frames],
        "layers": [
            {
                "index": idx,
                "name": layer.name,
                "isGroup": layer.is_group,
                "childLevel": layer.child_level,
                "visible": layer.visible,
                "effectiveVisible": doc.is_layer_effective_visible(idx),
                "opacity": layer.opacity,
                "blendMode": layer.blend_mode,
            }
            for idx, layer in enumerate(doc.layers)
        ],
        "tags": [
            {
                "name": tag.name,
                "from": tag.from_frame,
                "to": tag.to_frame,
                "loopDirection": tag.loop_direction,
            }
            for tag in doc.tags
        ],
        "slices": doc.slice_unity_metadata(),
        "usedColors": sorted(used_colors),
        "usedColorCount": len(used_colors),
        "undoSteps": undo_count,
        "redoSteps": redo_count,
    }


def art_ase_view(
    path: str | Path,
    *,
    frame_index: int = 0,
    zoom: int = 8,
    show_grid: bool = True,
    show_rulers: bool = True,
    show_slices: bool = True,
    output_png_path: str | Path | None = None,
    workspace_root: str | Path | None = None,
) -> dict[str, Any]:
    """Renders a crisp nearest-neighbor zoomed PNG with pixel grid, coordinate rulers, and 50 PPU slice/pivot overlays."""
    resolved = resolve_confined_path(path, workspace_root)
    doc = read_aseprite(resolved)
    if not doc.frames:
        raise ValueError(f"Sprite {resolved.name} contains zero frames")
    f_idx = max(0, min(len(doc.frames) - 1, int(frame_index)))
    z = max(2, min(32, int(zoom)))

    sprite_img = doc.composite_frame(f_idx)
    margin = 24 if show_rulers else 0
    view_w = margin + doc.width * z
    view_h = margin + doc.height * z

    canvas = Image.new("RGBA", (view_w, view_h), (28, 30, 38, 255))
    draw = ImageDraw.Draw(canvas)

    # Checkerboard alpha backdrop
    for py in range(doc.height):
        for px in range(doc.width):
            x0 = margin + px * z
            y0 = margin + py * z
            bg = (54, 57, 68, 255) if (px + py) % 2 == 0 else (42, 45, 54, 255)
            draw.rectangle([x0, y0, x0 + z - 1, y0 + z - 1], fill=bg)

    zoomed = sprite_img.resize((doc.width * z, doc.height * z), resample=Image.Resampling.NEAREST)
    canvas.alpha_composite(zoomed, dest=(margin, margin))
    draw = ImageDraw.Draw(canvas)

    if show_grid and z >= 4:
        for px in range(doc.width + 1):
            gx = margin + px * z
            col = (120, 130, 160, 150) if px % 8 == 0 else (80, 85, 105, 80)
            draw.line([(gx, margin), (gx, view_h - 1)], fill=col, width=1)
        for py in range(doc.height + 1):
            gy = margin + py * z
            col = (120, 130, 160, 150) if py % 8 == 0 else (80, 85, 105, 80)
            draw.line([(margin, gy), (view_w - 1, gy)], fill=col, width=1)

    if show_rulers:
        step = 4 if doc.width <= 32 else (8 if doc.width <= 64 else 16)
        for px in range(0, doc.width, step):
            gx = margin + px * z
            draw.line([(gx, margin - 5), (gx, margin - 1)], fill=(210, 218, 235, 255))
            draw.text((gx + 1, 4), str(px), fill=(210, 218, 235, 255))
        for py in range(0, doc.height, step):
            gy = margin + py * z
            draw.line([(margin - 5, gy), (margin - 1, gy)], fill=(210, 218, 235, 255))
            draw.text((2, gy + 1), str(py), fill=(210, 218, 235, 255))

    if show_slices:
        for sl in doc.slices:
            for key in sl.keys:
                if key.frame_number in (0, f_idx):
                    sx0 = margin + key.x * z
                    sy0 = margin + key.y * z
                    sx1 = sx0 + key.width * z - 1
                    sy1 = sy0 + key.height * z - 1
                    draw.rectangle([sx0, sy0, sx1, sy1], outline=(56, 224, 168, 230), width=1)
                    if key.pivot is not None:
                        px = sx0 + key.pivot[0] * z
                        py = sy0 + key.pivot[1] * z
                        draw.ellipse([px - 3, py - 3, px + 3, py + 3], fill=(255, 92, 124, 255))

    buf = io.BytesIO()
    canvas.save(buf, format="PNG")
    png_bytes = buf.getvalue()

    saved_to: str | None = None
    if output_png_path is not None:
        out_p = resolve_confined_path(output_png_path, workspace_root)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_bytes(png_bytes)
        saved_to = str(out_p)

    return {
        "fileName": resolved.name,
        "frameIndex": f_idx,
        "zoom": z,
        "viewWidth": view_w,
        "viewHeight": view_h,
        "outputPngPath": saved_to,
        "base64Png": base64.b64encode(png_bytes).decode("ascii"),
    }


def _put_pixel(buf: bytearray, width: int, height: int, x: int, y: int, rgba: tuple[int, int, int, int]) -> None:
    if 0 <= x < width and 0 <= y < height:
        off = (y * width + x) * 4
        buf[off : off + 4] = bytes(rgba)


def _draw_iso_2to1_line(
    buf: bytearray,
    width: int,
    height: int,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    rgba: tuple[int, int, int, int],
) -> None:
    """Draws a pixel-clean line snapping ~26.565-deg diagonals to crisp 2:1 steps without L-corner jaggies."""
    dx = x1 - x0
    dy = y1 - y0
    if dx == 0 and dy == 0:
        _put_pixel(buf, width, height, x0, y0, rgba)
        return
    if dy == 0:
        step = 1 if dx > 0 else -1
        for x in range(x0, x1 + step, step):
            _put_pixel(buf, width, height, x, y0, rgba)
        return
    if dx == 0:
        step = 1 if dy > 0 else -1
        for y in range(y0, y1 + step, step):
            _put_pixel(buf, width, height, x0, y, rgba)
        return

    # Strictly stepped 2:1 isometric run when |dx| == 2 * |dy|
    if abs(dx) == 2 * abs(dy):
        sx = 1 if dx > 0 else -1
        sy = 1 if dy > 0 else -1
        steps = abs(dy)
        cx, cy = x0, y0
        for s in range(steps + 1):
            _put_pixel(buf, width, height, cx, cy, rgba)
            if s < steps:
                _put_pixel(buf, width, height, cx + sx, cy, rgba)
                cx += 2 * sx
                cy += sy
            else:
                if cx != x1:
                    _put_pixel(buf, width, height, x1, y1, rgba)
        return

    # Standard integer Bresenham without double-thick L-corners
    sx = 1 if dx > 0 else -1
    sy = 1 if dy > 0 else -1
    adx, ady = abs(dx), abs(dy)
    err = adx - ady
    cx, cy = x0, y0
    while True:
        _put_pixel(buf, width, height, cx, cy, rgba)
        if cx == x1 and cy == y1:
            break
        e2 = 2 * err
        if e2 > -ady:
            err -= ady
            cx += sx
        if e2 < adx:
            err += adx
            cy += sy


def _fill_polygon(
    buf: bytearray,
    width: int,
    height: int,
    points: list[tuple[int, int]],
    rgba: tuple[int, int, int, int],
) -> None:
    img = Image.frombytes("RGBA", (width, height), bytes(buf))
    draw = ImageDraw.Draw(img)
    draw.polygon(points, fill=rgba)
    buf[:] = img.tobytes()


def _lighten_darken(rgba: tuple[int, int, int, int], factor: float) -> tuple[int, int, int, int]:
    r, g, b, a = rgba
    return (
        max(0, min(255, round(r * factor))),
        max(0, min(255, round(g * factor))),
        max(0, min(255, round(b * factor))),
        a,
    )


def art_ase_apply_ops(
    path: str | Path,
    ops: list[dict[str, Any]],
    *,
    workspace_root: str | Path | None = None,
) -> dict[str, Any]:
    """Applies transactional batch operations to an .aseprite 1.3 file with 50-step undo/redo and path confinement.

    Supported op types:
    - create_sprite: {width, height, color_depth=32, palette=[...], base_layer="Base"}
    - undo / redo
    - add_group: {name, parent_group=None, visible=True}
    - add_layer: {name, group=None, blend_mode=0, opacity=255, visible=True}
    - add_frames: {count=1, duration_ms=optional override at 12 FPS, link_layers=[...]}
    - set_tag: {name, from_frame, to_frame, loop_direction="Forward"}
    - set_slice_pivot: {name, x, y, width, height, pivot_x, pivot_y, frame_number=0, center=None}
    - draw_pixels: {layer, frame=0, pixels=[{x, y, color}, ...]} or {layer, frame=0, rect=[x,y,w,h], color}
    - draw_iso_2to1_box: {layer, frame=0, center_x, top_y, half_width, top_half_height, side_height, color, outline_color="#21215c"}
    - replace_color: {from_color, to_color, layer=None, frame=None}
    - outline_1px: {layer, frame=0, color="#21215c", mode="outer"}
    """
    resolved = resolve_confined_path(path, workspace_root)
    if not ops:
        raise ValueError("ops list must not be empty")

    first_type = ops[0].get("op") or ops[0].get("type")
    if first_type == "undo":
        if not resolved.exists():
            raise FileNotFoundError(f"Sprite does not exist: {resolved}")
        restored = _HISTORY.undo(resolved, resolved.read_bytes())
        resolved.write_bytes(restored)
        return {"appliedOps": ["undo"], **art_ase_inspect(resolved, workspace_root=workspace_root)}
    if first_type == "redo":
        if not resolved.exists():
            raise FileNotFoundError(f"Sprite does not exist: {resolved}")
        restored = _HISTORY.redo(resolved, resolved.read_bytes())
        resolved.write_bytes(restored)
        return {"appliedOps": ["redo"], **art_ase_inspect(resolved, workspace_root=workspace_root)}

    prior_bytes = resolved.read_bytes() if resolved.exists() else None
    if first_type == "create_sprite":
        spec = ops[0]
        w = int(spec.get("width", 32))
        h = int(spec.get("height", 32))
        if w <= 0 or h <= 0 or w > 2048 or h > 2048:
            raise ValueError(f"Invalid sprite dimensions {w}x{h}")
        depth = int(spec.get("color_depth", 32))
        if depth not in (8, 32):
            raise ValueError(f"color_depth must be 8 or 32, got {depth}")
        pal = [(0, 0, 0, 0)] + [(0, 0, 0, 255)] * 255
        if "palette" in spec and spec["palette"]:
            for i, col in enumerate(spec["palette"][:255], start=1):
                pal[i] = parse_hex_color(col)
        base_layer = str(spec.get("base_layer", "Layer 1"))
        doc = AsepriteDocument(
            width=w,
            height=h,
            color_depth=depth,
            transparent_index=0,
            palette=pal,
            layers=[AsepriteLayer(name=base_layer)],
            frames=[AsepriteFrame(duration_ms=int(spec.get("duration_ms", cel_duration_ms(0))))],
        )
        remaining_ops = ops[1:]
        applied_names = ["create_sprite"]
    else:
        if not resolved.exists():
            raise FileNotFoundError(f"Sprite {resolved} does not exist; start with create_sprite op")
        doc = read_aseprite(prior_bytes)
        remaining_ops = ops
        applied_names = []

    for op in remaining_ops:
        op_type = op.get("op") or op.get("type")
        if not op_type:
            raise ValueError(f"Operation missing 'op'/'type' field: {op!r}")

        if op_type == "add_group":
            name = str(op["name"])
            parent = op.get("parent_group")
            visible = bool(op.get("visible", True))
            flags = 3 if visible else 2
            if parent is None:
                doc.layers.append(AsepriteLayer(name=name, flags=flags, layer_type=1, child_level=0))
            else:
                p_idx = doc.find_layer_index(parent)
                p_lvl = doc.layers[p_idx].child_level
                insert_at = _group_insertion_index(doc, p_idx)
                _insert_layer_shifting_cels(
                    doc,
                    insert_at,
                    AsepriteLayer(name=name, flags=flags, layer_type=1, child_level=p_lvl + 1),
                )

        elif op_type == "add_layer":
            name = str(op["name"])
            group = op.get("group")
            blend_mode = int(op.get("blend_mode", 0))
            opacity = max(0, min(255, int(op.get("opacity", 255))))
            visible = bool(op.get("visible", True))
            flags = 3 if visible else 2
            if group is None:
                doc.layers.append(
                    AsepriteLayer(
                        name=name,
                        flags=flags,
                        layer_type=0,
                        child_level=0,
                        blend_mode=blend_mode,
                        opacity=opacity,
                    )
                )
            else:
                g_idx = doc.find_layer_index(group)
                if not doc.layers[g_idx].is_group:
                    raise ValueError(f"Target parent {group!r} is not a group layer")
                g_lvl = doc.layers[g_idx].child_level
                insert_at = _group_insertion_index(doc, g_idx)
                _insert_layer_shifting_cels(
                    doc,
                    insert_at,
                    AsepriteLayer(
                        name=name,
                        flags=flags,
                        layer_type=0,
                        child_level=g_lvl + 1,
                        blend_mode=blend_mode,
                        opacity=opacity,
                    ),
                )

        elif op_type == "add_frames":
            count = max(1, int(op.get("count", 1)))
            link_layers = op.get("link_layers") or []
            link_from = int(op.get("link_from_frame", 0))
            for _ in range(count):
                duration_ms = max(1, int(op.get("duration_ms", cel_duration_ms(len(doc.frames)))))
                new_frame = AsepriteFrame(duration_ms=duration_ms)
                for lname in link_layers:
                    l_idx = doc.find_layer_index(lname)
                    new_frame.cels.append(
                        AsepriteCel(
                            layer_index=l_idx,
                            cel_type=1,
                            linked_frame=link_from,
                        )
                    )
                doc.frames.append(new_frame)

        elif op_type == "set_tag":
            name = str(op["name"])
            t_from = int(op.get("from_frame", op.get("from", 0)))
            t_to = int(op.get("to_frame", op.get("to", t_from)))
            loop_dir = str(op.get("loop_direction", "Forward"))
            doc.tags = [t for t in doc.tags if t.name != name]
            doc.tags.append(AsepriteTag(name=name, from_frame=t_from, to_frame=t_to, loop_direction=loop_dir))

        elif op_type == "set_slice_pivot":
            name = str(op["name"])
            f_num = int(op.get("frame_number", 0))
            sx = int(op.get("x", 0))
            sy = int(op.get("y", 0))
            sw = int(op.get("width", doc.width))
            sh = int(op.get("height", doc.height))
            px = int(op.get("pivot_x", sw // 2))
            py = int(op.get("pivot_y", sh))
            center_raw = op.get("center")
            center = (
                (int(center_raw[0]), int(center_raw[1]), int(center_raw[2]), int(center_raw[3]))
                if center_raw is not None
                else None
            )
            key = AsepriteSliceKey(
                frame_number=f_num,
                x=sx,
                y=sy,
                width=sw,
                height=sh,
                pivot=(px, py),
                center=center,
            )
            existing = next((s for s in doc.slices if s.name == name), None)
            if existing is None:
                doc.slices.append(AsepriteSlice(name=name, keys=[key]))
            else:
                existing.keys = [k for k in existing.keys if k.frame_number != f_num] + [key]

        elif op_type == "draw_pixels":
            l_idx = doc.find_layer_index(op.get("layer", 0))
            f_idx = int(op.get("frame", 0))
            canvas = doc.get_layer_canvas_rgba(f_idx, l_idx)
            if "rect" in op and op["rect"] is not None:
                rx, ry, rw, rh = [int(v) for v in op["rect"]]
                col = parse_hex_color(op["color"])
                for yy in range(ry, ry + rh):
                    for xx in range(rx, rx + rw):
                        _put_pixel(canvas, doc.width, doc.height, xx, yy, col)
            for p in op.get("pixels", ()):
                _put_pixel(
                    canvas,
                    doc.width,
                    doc.height,
                    int(p["x"]),
                    int(p["y"]),
                    parse_hex_color(p["color"]),
                )
            doc.set_layer_canvas_rgba(f_idx, l_idx, canvas)

        elif op_type == "draw_iso_2to1_box":
            l_idx = doc.find_layer_index(op.get("layer", 0))
            f_idx = int(op.get("frame", 0))
            cx = int(op.get("center_x", doc.width // 2))
            top_y = int(op.get("top_y", 4))
            hw = max(2, int(op.get("half_width", 8)))
            # Enforce strict 2:1 isometric ratio: top_half_height == half_width // 2
            hh = max(1, int(op.get("top_half_height", hw // 2)))
            hw = hh * 2
            sh = max(2, int(op.get("side_height", 8)))
            base_col = parse_hex_color(op.get("color", "#4da6ff"))
            top_col = parse_hex_color(op["top_color"]) if "top_color" in op else _lighten_darken(base_col, 1.22)
            left_col = parse_hex_color(op["left_color"]) if "left_color" in op else base_col
            right_col = parse_hex_color(op["right_color"]) if "right_color" in op else _lighten_darken(base_col, 0.72)
            outline_col = parse_hex_color(op.get("outline_color", SPELLSOURCE_OUTLINE_HEX))

            p_top = (cx, top_y)
            p_right = (cx + hw, top_y + hh)
            p_mid = (cx, top_y + 2 * hh)
            p_left = (cx - hw, top_y + hh)
            p_bot_left = (cx - hw, top_y + hh + sh)
            p_bot_mid = (cx, top_y + 2 * hh + sh)
            p_bot_right = (cx + hw, top_y + hh + sh)

            canvas = doc.get_layer_canvas_rgba(f_idx, l_idx)
            # Top-left lighting: top brightest, left midtone, right shadow
            _fill_polygon(canvas, doc.width, doc.height, [p_top, p_right, p_mid, p_left], top_col)
            _fill_polygon(canvas, doc.width, doc.height, [p_left, p_mid, p_bot_mid, p_bot_left], left_col)
            _fill_polygon(canvas, doc.width, doc.height, [p_mid, p_right, p_bot_right, p_bot_mid], right_col)

            # Crisp stepped 2:1 exterior outline
            for a, b in (
                (p_top, p_right),
                (p_top, p_left),
                (p_left, p_bot_left),
                (p_right, p_bot_right),
                (p_bot_left, p_bot_mid),
                (p_bot_right, p_bot_mid),
            ):
                _draw_iso_2to1_line(canvas, doc.width, doc.height, a[0], a[1], b[0], b[1], outline_col)
            doc.set_layer_canvas_rgba(f_idx, l_idx, canvas)

        elif op_type == "replace_color":
            from_c = parse_hex_color(op["from_color"])
            to_c = parse_hex_color(op["to_color"])
            layer_indices = (
                [doc.find_layer_index(op["layer"])]
                if op.get("layer") is not None
                else [i for i, l in enumerate(doc.layers) if not l.is_group]
            )
            frame_indices = (
                [int(op["frame"])] if op.get("frame") is not None else list(range(len(doc.frames)))
            )
            for f_idx in frame_indices:
                for l_idx in layer_indices:
                    cel = doc.frames[f_idx].get_cel(l_idx)
                    if cel is not None and cel.cel_type == 1:
                        continue  # Linked cel is updated via its source frame
                    canvas = doc.get_layer_canvas_rgba(f_idx, l_idx)
                    changed = False
                    for off in range(0, len(canvas), 4):
                        if (canvas[off], canvas[off + 1], canvas[off + 2], canvas[off + 3]) == from_c:
                            canvas[off : off + 4] = bytes(to_c)
                            changed = True
                    if changed:
                        doc.set_layer_canvas_rgba(f_idx, l_idx, canvas)

        elif op_type == "outline_1px":
            l_idx = doc.find_layer_index(op.get("layer", 0))
            f_idx = int(op.get("frame", 0))
            out_col = parse_hex_color(op.get("color", SPELLSOURCE_OUTLINE_HEX))
            canvas = doc.get_layer_canvas_rgba(f_idx, l_idx)
            orig = bytes(canvas)
            w, h = doc.width, doc.height
            for y in range(h):
                for x in range(w):
                    off = (y * w + x) * 4
                    if orig[off + 3] > 0:
                        continue
                    has_neighbor = False
                    for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                        if 0 <= nx < w and 0 <= ny < h and orig[(ny * w + nx) * 4 + 3] > 0:
                            has_neighbor = True
                            break
                    if has_neighbor:
                        canvas[off : off + 4] = bytes(out_col)
            doc.set_layer_canvas_rgba(f_idx, l_idx, canvas)

        else:
            raise ValueError(f"Unsupported art_ase_apply_ops op: {op_type!r}")

        applied_names.append(op_type)

    if prior_bytes is not None:
        _HISTORY.push(resolved, prior_bytes)
    write_aseprite(doc, resolved)
    return {"appliedOps": applied_names, **art_ase_inspect(resolved, workspace_root=workspace_root)}


def _group_insertion_index(doc: AsepriteDocument, group_idx: int) -> int:
    group_lvl = doc.layers[group_idx].child_level
    idx = group_idx + 1
    while idx < len(doc.layers) and doc.layers[idx].child_level > group_lvl:
        idx += 1
    return idx


def _insert_layer_shifting_cels(doc: AsepriteDocument, insert_at: int, new_layer: AsepriteLayer) -> None:
    doc.layers.insert(insert_at, new_layer)
    for frame in doc.frames:
        for cel in frame.cels:
            if cel.layer_index >= insert_at:
                cel.layer_index += 1


def art_ase_export_unity_sheet(
    path: str | Path,
    *,
    output_png_path: str | Path | None = None,
    grid_cols: int | None = None,
    pixels_per_unit: float = 50.0,
    workspace_root: str | Path | None = None,
) -> dict[str, Any]:
    """Packs an .aseprite sprite's frames into a 1x RGBA PNG atlas and Unity InlineSpriteSheetSpec (50 PPU)."""
    resolved = resolve_confined_path(path, workspace_root)
    result = pack_unity_sheet(read_aseprite(resolved), resolved.stem, grid_cols, pixels_per_unit)
    if output_png_path is not None:
        out_p = resolve_confined_path(output_png_path, workspace_root)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_bytes(base64.b64decode(result["inlineSpriteSheetSpec"]["base64Png"]))
        result["outputPngPath"] = str(out_p)
    return result


def pack_unity_sheet(doc: AsepriteDocument, stem: str, grid_cols: int | None, pixels_per_unit: float) -> dict[str, Any]:
    n_frames = max(1, len(doc.frames))
    cols = grid_cols if (grid_cols is not None and grid_cols > 0) else min(8, max(1, math.ceil(math.sqrt(n_frames))))
    rows = max(1, math.ceil(n_frames / cols))

    sheet = Image.new("RGBA", (cols * doc.width, rows * doc.height), (0, 0, 0, 0))
    for f_idx in range(len(doc.frames)):
        frame_img = doc.composite_frame(f_idx)
        col = f_idx % cols
        row = f_idx // cols
        sheet.paste(frame_img, (col * doc.width, row * doc.height))

    buf = io.BytesIO()
    sheet.save(buf, format="PNG")
    png_bytes = buf.getvalue()

    inline_spec = {
        "name": stem,
        "base64Png": base64.b64encode(png_bytes).decode("ascii"),
        "gridCols": cols,
        "gridRows": rows,
        "pixelsPerUnit": float(pixels_per_unit),
    }

    return {
        "name": stem,
        "frameCount": len(doc.frames),
        "frameWidth": doc.width,
        "frameHeight": doc.height,
        "sheetWidth": sheet.width,
        "sheetHeight": sheet.height,
        "outputPngPath": None,
        "inlineSpriteSheetSpec": inline_spec,
        "tags": [
            {
                "name": t.name,
                "from": t.from_frame,
                "to": t.to_frame,
                "loopDirection": t.loop_direction,
            }
            for t in doc.tags
        ],
        "slices": doc.slice_unity_metadata(),
    }
