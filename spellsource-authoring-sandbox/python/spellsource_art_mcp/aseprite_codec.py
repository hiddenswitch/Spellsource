"""Clean-room .aseprite 1.3 binary reader and writer (Apache-2.0 compatible, zero proprietary binaries).

Supports:
- 32bpp RGBA, 16bpp Grayscale (read), and 8bpp Indexed sprites
- Nested 0x2004 layer groups (flags, layer_type, child_level, blend_mode, opacity)
- Raw (0), Linked (1), and Zlib-compressed (2) 0x2005 cels
- 0x2018 Frame Tags (Forward, Reverse, PingPong)
- 0x2019 Palettes (with alpha + optional entry names) and legacy 0x0004 / 0x0011 palettes (read)
- 0x2022 Slices with 50 PPU pixel pivots and 9-patch centers (byte-identical to Unity AseFileImporter / aseprite-importer.ts)
"""

from __future__ import annotations

from dataclasses import dataclass, field
import io
from pathlib import Path
import struct
from typing import Iterable
import zlib

from PIL import Image

ASE_MAGIC = 0xA5E0
ASE_FRAME_MAGIC = 0xF1FA

CHUNK_OLD_PALETTE = 0x0004
CHUNK_OLD_PALETTE2 = 0x0011
CHUNK_LAYER = 0x2004
CHUNK_CEL = 0x2005
CHUNK_FRAME_TAGS = 0x2018
CHUNK_PALETTE = 0x2019
CHUNK_SLICE = 0x2022

LOOP_DIRECTIONS = {
    0: "Forward",
    1: "Reverse",
    2: "PingPong",
    3: "PingPongReverse",
}
LOOP_DIRECTION_TO_BYTE = {
    "Forward": 0,
    "Reverse": 1,
    "PingPong": 2,
    "Ping-pong": 2,
    "PingPongReverse": 3,
}


@dataclass
class AsepriteLayer:
    name: str
    flags: int = 3  # bit 0 = visible, bit 1 = editable
    layer_type: int = 0  # 0 = normal image layer, 1 = group
    child_level: int = 0
    blend_mode: int = 0  # 0 = normal, 1 = multiply, 2 = screen, 3 = overlay, 14 = addition
    opacity: int = 255

    @property
    def visible(self) -> bool:
        return (self.flags & 1) == 1

    @visible.setter
    def visible(self, value: bool) -> None:
        if value:
            self.flags |= 1
        else:
            self.flags &= ~1

    @property
    def is_group(self) -> bool:
        return self.layer_type == 1


@dataclass
class AsepriteCel:
    layer_index: int
    x: int = 0
    y: int = 0
    opacity: int = 255
    cel_type: int = 2  # 0 = raw, 1 = linked, 2 = zlib compressed
    width: int = 0
    height: int = 0
    raw_pixels: bytes = b""
    linked_frame: int | None = None
    z_index: int = 0


def cel_duration_ms(index: int) -> int:
    """Twelve cels span exactly one second in Aseprite's integer timebase."""
    return round((index + 1) * 1000 / 12) - round(index * 1000 / 12)


@dataclass
class AsepriteFrame:
    duration_ms: int = cel_duration_ms(0)
    cels: list[AsepriteCel] = field(default_factory=list)

    def get_cel(self, layer_index: int) -> AsepriteCel | None:
        for cel in self.cels:
            if cel.layer_index == layer_index:
                return cel
        return None


@dataclass
class AsepriteTag:
    name: str
    from_frame: int
    to_frame: int
    loop_direction: str = "Forward"
    color: tuple[int, int, int] = (80, 160, 240)
    repeat: int = 0


@dataclass
class AsepriteSliceKey:
    frame_number: int
    x: int
    y: int
    width: int
    height: int
    pivot: tuple[int, int] | None = None  # pixel coordinates relative to slice top-left
    center: tuple[int, int, int, int] | None = None  # 9-patch (x, y, width, height) relative to slice


@dataclass
class AsepriteSlice:
    name: str
    keys: list[AsepriteSliceKey] = field(default_factory=list)

    @property
    def flags(self) -> int:
        has_center = any(k.center is not None for k in self.keys)
        has_pivot = any(k.pivot is not None for k in self.keys)
        return (1 if has_center else 0) | (2 if has_pivot else 0)


@dataclass
class AsepriteDocument:
    width: int
    height: int
    color_depth: int = 32  # 32 = RGBA, 8 = Indexed
    transparent_index: int = 0
    pixels_per_unit: float = 50.0
    palette: list[tuple[int, int, int, int]] = field(
        default_factory=lambda: [(0, 0, 0, 0)] + [(0, 0, 0, 255)] * 255
    )
    layers: list[AsepriteLayer] = field(default_factory=list)
    frames: list[AsepriteFrame] = field(default_factory=list)
    tags: list[AsepriteTag] = field(default_factory=list)
    slices: list[AsepriteSlice] = field(default_factory=list)

    def ensure_default_frame_and_layer(self) -> None:
        if not self.layers:
            self.layers.append(AsepriteLayer(name="Layer 1"))
        if not self.frames:
            self.frames.append(AsepriteFrame())

    def find_layer_index(self, layer_name_or_index: str | int) -> int:
        if isinstance(layer_name_or_index, int):
            if 0 <= layer_name_or_index < len(self.layers):
                return layer_name_or_index
            raise KeyError(f"Layer index out of bounds: {layer_name_or_index}")
        for idx, layer in enumerate(self.layers):
            if layer.name == layer_name_or_index:
                return idx
        raise KeyError(f"Layer not found: {layer_name_or_index!r}")

    def is_layer_effective_visible(self, layer_idx: int) -> bool:
        if layer_idx < 0 or layer_idx >= len(self.layers):
            return False
        layer = self.layers[layer_idx]
        if not layer.visible or layer.is_group or layer.name.startswith("@"):
            return False
        current_level = layer.child_level
        idx = layer_idx - 1
        while idx >= 0 and current_level > 0:
            candidate = self.layers[idx]
            if candidate.child_level == current_level - 1:
                if not candidate.visible:
                    return False
                current_level = candidate.child_level
            idx -= 1
        return True

    def resolve_cel(self, frame_idx: int, layer_idx: int, _visited: set[int] | None = None) -> AsepriteCel | None:
        if frame_idx < 0 or frame_idx >= len(self.frames):
            return None
        cel = self.frames[frame_idx].get_cel(layer_idx)
        if cel is None:
            return None
        if cel.cel_type == 1 and cel.linked_frame is not None:
            seen = _visited or set()
            if frame_idx in seen:
                return None
            seen.add(frame_idx)
            return self.resolve_cel(cel.linked_frame, layer_idx, seen)
        return cel

    def get_layer_canvas_rgba(self, frame_idx: int, layer_idx: int) -> bytearray:
        """Returns a full width*height*4 RGBA buffer for a single layer at frame_idx."""
        buf = bytearray(self.width * self.height * 4)
        cel = self.resolve_cel(frame_idx, layer_idx)
        if cel is None or cel.width <= 0 or cel.height <= 0 or not cel.raw_pixels:
            return buf

        bpp = 4 if self.color_depth == 32 else (2 if self.color_depth == 16 else 1)
        src = cel.raw_pixels
        src_off = 0
        for cy in range(cel.height):
            dy = cel.y + cy
            for cx in range(cel.width):
                dx = cel.x + cx
                if src_off + bpp > len(src):
                    return buf
                if 0 <= dx < self.width and 0 <= dy < self.height:
                    if self.color_depth == 32:
                        r, g, b, a = src[src_off : src_off + 4]
                    elif self.color_depth == 16:
                        v, a = src[src_off], src[src_off + 1]
                        r = g = b = v
                    else:
                        pidx = src[src_off]
                        if pidx == self.transparent_index:
                            r = g = b = a = 0
                        elif 0 <= pidx < len(self.palette):
                            r, g, b, a = self.palette[pidx]
                        else:
                            r = g = b = a = 0
                    dst_off = (dy * self.width + dx) * 4
                    buf[dst_off : dst_off + 4] = bytes((r, g, b, a))
                src_off += bpp
        return buf

    def set_layer_canvas_rgba(
        self,
        frame_idx: int,
        layer_idx: int,
        rgba_canvas: bytes | bytearray,
        *,
        trim: bool = True,
        compressed: bool = True,
    ) -> None:
        """Encodes a width*height*4 RGBA canvas back into a cel on (frame_idx, layer_idx)."""
        if len(rgba_canvas) != self.width * self.height * 4:
            raise ValueError(f"Expected {self.width * self.height * 4} RGBA bytes, got {len(rgba_canvas)}")
        if self.layers[layer_idx].is_group:
            raise ValueError(f"Cannot write pixel data to group layer {self.layers[layer_idx].name!r}")

        min_x, min_y = self.width, self.height
        max_x, max_y = -1, -1
        if trim:
            for y in range(self.height):
                row_off = y * self.width * 4
                for x in range(self.width):
                    if rgba_canvas[row_off + x * 4 + 3] > 0:
                        if x < min_x:
                            min_x = x
                        if y < min_y:
                            min_y = y
                        if x > max_x:
                            max_x = x
                        if y > max_y:
                            max_y = y
        else:
            min_x, min_y, max_x, max_y = 0, 0, self.width - 1, self.height - 1

        frame = self.frames[frame_idx]
        frame.cels = [c for c in frame.cels if c.layer_index != layer_idx]
        if max_x < min_x or max_y < min_y:
            return

        cw = max_x - min_x + 1
        ch = max_y - min_y + 1
        if self.color_depth == 32:
            raw = bytearray(cw * ch * 4)
            out_off = 0
            for y in range(min_y, max_y + 1):
                src_start = (y * self.width + min_x) * 4
                raw[out_off : out_off + cw * 4] = rgba_canvas[src_start : src_start + cw * 4]
                out_off += cw * 4
        elif self.color_depth == 8:
            raw = bytearray(cw * ch)
            out_off = 0
            color_to_idx: dict[tuple[int, int, int, int], int] = {}
            for idx, entry in enumerate(self.palette):
                if idx != self.transparent_index and entry not in color_to_idx:
                    color_to_idx[entry] = idx
            for y in range(min_y, max_y + 1):
                for x in range(min_x, max_x + 1):
                    off = (y * self.width + x) * 4
                    rgba = (
                        rgba_canvas[off],
                        rgba_canvas[off + 1],
                        rgba_canvas[off + 2],
                        rgba_canvas[off + 3],
                    )
                    if rgba[3] == 0:
                        raw[out_off] = self.transparent_index
                    elif rgba in color_to_idx:
                        raw[out_off] = color_to_idx[rgba]
                    else:
                        # Find nearest non-transparent palette entry or allocate next free slot
                        best_idx = self._nearest_or_add_palette_index(rgba, color_to_idx)
                        raw[out_off] = best_idx
                    out_off += 1
        else:
            raise ValueError(f"Unsupported write color_depth: {self.color_depth}")

        frame.cels.append(
            AsepriteCel(
                layer_index=layer_idx,
                x=min_x,
                y=min_y,
                opacity=255,
                cel_type=2 if compressed else 0,
                width=cw,
                height=ch,
                raw_pixels=bytes(raw),
            )
        )

    def _nearest_or_add_palette_index(
        self,
        rgba: tuple[int, int, int, int],
        cache: dict[tuple[int, int, int, int], int],
    ) -> int:
        best_idx = 1 if self.transparent_index == 0 else 0
        best_dist = 10**9
        for idx, entry in enumerate(self.palette):
            if idx == self.transparent_index or entry[3] == 0:
                continue
            dist = (
                (rgba[0] - entry[0]) ** 2
                + (rgba[1] - entry[1]) ** 2
                + (rgba[2] - entry[2]) ** 2
                + (rgba[3] - entry[3]) ** 2
            )
            if dist < best_dist:
                best_dist = dist
                best_idx = idx
        cache[rgba] = best_idx
        return best_idx

    def composite_frame(self, frame_idx: int) -> Image.Image:
        """Composites all effectively visible layers in bottom-to-top order for frame_idx."""
        dst = bytearray(self.width * self.height * 4)
        for layer_idx, layer in enumerate(self.layers):
            if not self.is_layer_effective_visible(layer_idx):
                continue
            cel = self.resolve_cel(frame_idx, layer_idx)
            if cel is None:
                continue
            opacity_mul = (layer.opacity / 255.0) * (cel.opacity / 255.0)
            if opacity_mul <= 0.0:
                continue
            src = self.get_layer_canvas_rgba(frame_idx, layer_idx)
            _blend_rgba_in_place(dst, src, layer.blend_mode, opacity_mul)
        return Image.frombytes("RGBA", (self.width, self.height), bytes(dst))

    def slice_unity_metadata(self) -> list[dict]:
        """Computes normalized 50 PPU Unity pivots and 9-slice borders matching aseprite-importer.ts."""
        out: list[dict] = []
        for sl in self.slices:
            keys_meta = []
            for key in sl.keys:
                w = max(1, key.width)
                h = max(1, key.height)
                norm_pivot = (
                    {"x": round(key.pivot[0] / w, 6), "y": round(1.0 - key.pivot[1] / h, 6)}
                    if key.pivot is not None
                    else {"x": 0.5, "y": 0.5}
                )
                border = (
                    {
                        "left": key.center[0],
                        "bottom": h - key.center[1] - key.center[3],
                        "right": w - key.center[0] - key.center[2],
                        "top": key.center[1],
                    }
                    if key.center is not None
                    else {"left": 0, "bottom": 0, "right": 0, "top": 0}
                )
                keys_meta.append(
                    {
                        "frameNumber": key.frame_number,
                        "x": key.x,
                        "y": key.y,
                        "width": key.width,
                        "height": key.height,
                        "unityRectY": max(0, self.height - key.y - key.height),
                        "pixelPivot": {"x": key.pivot[0], "y": key.pivot[1]} if key.pivot is not None else None,
                        "unityPivot": norm_pivot,
                        "center9Patch": (
                            {
                                "x": key.center[0],
                                "y": key.center[1],
                                "width": key.center[2],
                                "height": key.center[3],
                            }
                            if key.center is not None
                            else None
                        ),
                        "unityBorder": border,
                        "pixelsPerUnit": self.pixels_per_unit,
                    }
                )
            out.append({"name": sl.name, "flags": sl.flags, "keys": keys_meta})
        return out


def _blend_channel(mode: int, s: int, d: int) -> int:
    if mode == 1:  # Multiply
        return round((s * d) / 255)
    if mode == 2:  # Screen
        return 255 - round(((255 - s) * (255 - d)) / 255)
    if mode == 3:  # Overlay
        return round((2 * s * d) / 255) if d < 128 else 255 - round((2 * (255 - s) * (255 - d)) / 255)
    if mode == 14:  # Addition / Linear Dodge
        return min(255, s + d)
    return s


def _blend_rgba_in_place(dst: bytearray, src: bytearray, blend_mode: int, opacity_mul: float) -> None:
    for i in range(0, len(dst), 4):
        sa_raw = src[i + 3]
        if sa_raw == 0:
            continue
        sa = (sa_raw * opacity_mul) / 255.0
        if sa <= 0.0:
            continue
        sr, sg, sb = src[i], src[i + 1], src[i + 2]
        dr, dg, db, da_raw = dst[i], dst[i + 1], dst[i + 2], dst[i + 3]
        da = da_raw / 255.0
        cr = _blend_channel(blend_mode, sr, dr)
        cg = _blend_channel(blend_mode, sg, dg)
        cb = _blend_channel(blend_mode, sb, db)
        out_a = sa + da * (1.0 - sa)
        if out_a > 0.0:
            dst[i] = max(0, min(255, round((cr * sa + dr * da * (1.0 - sa)) / out_a)))
            dst[i + 1] = max(0, min(255, round((cg * sa + dg * da * (1.0 - sa)) / out_a)))
            dst[i + 2] = max(0, min(255, round((cb * sa + db * da * (1.0 - sa)) / out_a)))
            dst[i + 3] = max(0, min(255, round(out_a * 255.0)))


def read_aseprite(source: str | Path | bytes | io.BufferedIOBase) -> AsepriteDocument:
    """Parses an .ase / .aseprite 1.3 binary buffer or file into an AsepriteDocument."""
    if isinstance(source, (bytes, bytearray)):
        buf = bytes(source)
    elif isinstance(source, (str, Path)):
        buf = Path(source).read_bytes()
    else:
        buf = source.read()

    if len(buf) < 128:
        raise ValueError(f"Invalid Aseprite file: header shorter than 128 bytes ({len(buf)})")

    _file_size, magic, frame_count, width, height, color_depth, _flags, _speed = struct.unpack_from(
        "<IHHHHHIH", buf, 0
    )
    if magic != ASE_MAGIC:
        raise ValueError(f"Invalid Aseprite header magic: 0x{magic:04x}")

    transparent_idx = buf[28]
    palette: list[tuple[int, int, int, int]] = [(0, 0, 0, 255) for _ in range(256)]
    if color_depth == 8 and 0 <= transparent_idx < 256:
        palette[transparent_idx] = (0, 0, 0, 0)

    layers: list[AsepriteLayer] = []
    frames: list[AsepriteFrame] = []
    tags: list[AsepriteTag] = []
    slices: list[AsepriteSlice] = []

    offset = 128
    for f_idx in range(frame_count):
        if offset + 16 > len(buf):
            break
        frame_bytes, frame_magic, old_chunks, duration_ms, _res, new_chunks = struct.unpack_from(
            "<IHHH2sI", buf, offset
        )
        if frame_magic != ASE_FRAME_MAGIC:
            raise ValueError(f"Invalid Aseprite frame magic at frame {f_idx}: 0x{frame_magic:04x}")
        num_chunks = new_chunks if new_chunks != 0 else old_chunks
        frame = AsepriteFrame(duration_ms=duration_ms if duration_ms > 0 else 100)

        chunk_off = offset + 16
        frame_end = min(len(buf), offset + frame_bytes)
        for _ in range(num_chunks):
            if chunk_off + 6 > frame_end:
                break
            chunk_len, chunk_type = struct.unpack_from("<IH", buf, chunk_off)
            if chunk_len < 6 or chunk_off + chunk_len > frame_end:
                break
            data_start = chunk_off + 6
            data_end = chunk_off + chunk_len

            if chunk_type == CHUNK_LAYER and data_start + 18 <= data_end:
                l_flags, l_type, child_lvl, _dw, _dh, blend_mode, opacity = struct.unpack_from(
                    "<HHHHHHB", buf, data_start
                )
                name_len = struct.unpack_from("<H", buf, data_start + 16)[0]
                name = buf[data_start + 18 : data_start + 18 + name_len].decode("utf-8", errors="replace")
                layers.append(
                    AsepriteLayer(
                        name=name,
                        flags=l_flags,
                        layer_type=l_type,
                        child_level=child_lvl,
                        blend_mode=blend_mode,
                        opacity=opacity,
                    )
                )
            elif chunk_type == CHUNK_PALETTE and data_start + 20 <= data_end:
                pal_size, first_idx, last_idx = struct.unpack_from("<III", buf, data_start)
                if pal_size > len(palette):
                    palette.extend([(0, 0, 0, 255)] * (pal_size - len(palette)))
                p_off = data_start + 20
                count = (last_idx - first_idx + 1) if last_idx >= first_idx else pal_size
                for i in range(count):
                    if p_off + 6 > data_end:
                        break
                    e_flags, r, g, b, a = struct.unpack_from("<HBBBB", buf, p_off)
                    p_off += 6
                    if e_flags & 1:
                        if p_off + 2 > data_end:
                            break
                        n_len = struct.unpack_from("<H", buf, p_off)[0]
                        p_off += 2 + n_len
                    idx = first_idx + i
                    if 0 <= idx < len(palette):
                        palette[idx] = (r, g, b, a)
            elif chunk_type in (CHUNK_OLD_PALETTE, CHUNK_OLD_PALETTE2) and data_start + 2 <= data_end:
                packets = struct.unpack_from("<H", buf, data_start)[0]
                p_off = data_start + 2
                c_idx = 0
                scale = 4 if chunk_type == CHUNK_OLD_PALETTE2 else 1
                for _p in range(packets):
                    if p_off + 2 > data_end:
                        break
                    skip, count = buf[p_off], buf[p_off + 1]
                    p_off += 2
                    c_idx += skip
                    if count == 0:
                        count = 256
                    for _i in range(count):
                        if p_off + 3 > data_end:
                            break
                        r, g, b = buf[p_off] * scale, buf[p_off + 1] * scale, buf[p_off + 2] * scale
                        p_off += 3
                        if 0 <= c_idx < len(palette):
                            palette[c_idx] = (min(255, r), min(255, g), min(255, b), 255)
                        c_idx += 1
            elif chunk_type == CHUNK_FRAME_TAGS and data_start + 10 <= data_end:
                tag_count = struct.unpack_from("<H", buf, data_start)[0]
                t_off = data_start + 10
                for _t in range(tag_count):
                    if t_off + 19 > data_end:
                        break
                    t_from, t_to, loop_b, repeat = struct.unpack_from("<HHBH", buf, t_off)
                    r, g, b = buf[t_off + 13], buf[t_off + 14], buf[t_off + 15]
                    n_len = struct.unpack_from("<H", buf, t_off + 17)[0]
                    t_name = buf[t_off + 19 : t_off + 19 + n_len].decode("utf-8", errors="replace")
                    t_off += 19 + n_len
                    tags.append(
                        AsepriteTag(
                            name=t_name,
                            from_frame=t_from,
                            to_frame=t_to,
                            loop_direction=LOOP_DIRECTIONS.get(loop_b, "Forward"),
                            color=(r, g, b),
                            repeat=repeat,
                        )
                    )
            elif chunk_type == CHUNK_SLICE and data_start + 14 <= data_end:
                num_keys, s_flags, _s_res, n_len = struct.unpack_from("<IIIH", buf, data_start)
                s_name = buf[data_start + 14 : data_start + 14 + n_len].decode("utf-8", errors="replace")
                k_off = data_start + 14 + n_len
                keys: list[AsepriteSliceKey] = []
                for _k in range(num_keys):
                    if k_off + 20 > data_end:
                        break
                    f_num, sx, sy, sw, sh = struct.unpack_from("<IiiII", buf, k_off)
                    k_off += 20
                    center = None
                    pivot = None
                    if (s_flags & 1) and k_off + 16 <= data_end:
                        cx, cy, cw, ch = struct.unpack_from("<iiII", buf, k_off)
                        center = (cx, cy, cw, ch)
                        k_off += 16
                    if (s_flags & 2) and k_off + 8 <= data_end:
                        px, py = struct.unpack_from("<ii", buf, k_off)
                        pivot = (px, py)
                        k_off += 8
                    keys.append(
                        AsepriteSliceKey(
                            frame_number=f_num,
                            x=sx,
                            y=sy,
                            width=sw,
                            height=sh,
                            pivot=pivot,
                            center=center,
                        )
                    )
                slices.append(AsepriteSlice(name=s_name, keys=keys))
            elif chunk_type == CHUNK_CEL and data_start + 16 <= data_end:
                layer_idx, cx, cy, c_op, cel_type, z_idx = struct.unpack_from("<HhhBHh", buf, data_start)
                if cel_type == 1 and data_start + 18 <= data_end:
                    linked = struct.unpack_from("<H", buf, data_start + 16)[0]
                    frame.cels.append(
                        AsepriteCel(
                            layer_index=layer_idx,
                            x=cx,
                            y=cy,
                            opacity=c_op,
                            cel_type=1,
                            linked_frame=linked,
                            z_index=z_idx,
                        )
                    )
                elif cel_type in (0, 2) and data_start + 20 <= data_end:
                    cw, ch = struct.unpack_from("<HH", buf, data_start + 16)
                    payload = buf[data_start + 20 : data_end]
                    raw_pixels = zlib.decompress(payload) if cel_type == 2 else bytes(payload)
                    frame.cels.append(
                        AsepriteCel(
                            layer_index=layer_idx,
                            x=cx,
                            y=cy,
                            opacity=c_op,
                            cel_type=cel_type,
                            width=cw,
                            height=ch,
                            raw_pixels=raw_pixels,
                            z_index=z_idx,
                        )
                    )

            chunk_off += chunk_len

        frames.append(frame)
        offset += frame_bytes

    return AsepriteDocument(
        width=width,
        height=height,
        color_depth=color_depth,
        transparent_index=transparent_idx,
        palette=palette,
        layers=layers,
        frames=frames,
        tags=tags,
        slices=slices,
    )


def _pack_chunk(chunk_type: int, payload: bytes) -> bytes:
    return struct.pack("<IH", 6 + len(payload), chunk_type) + payload


def _encode_palette_chunk(palette: Iterable[tuple[int, int, int, int]]) -> bytes:
    entries = list(palette)
    if not entries:
        entries = [(0, 0, 0, 0)]
    buf = bytearray(struct.pack("<III8s", len(entries), 0, len(entries) - 1, b"\x00" * 8))
    for r, g, b, a in entries:
        buf.extend(struct.pack("<HBBBB", 0, r & 0xFF, g & 0xFF, b & 0xFF, a & 0xFF))
    return _pack_chunk(CHUNK_PALETTE, bytes(buf))


def _encode_layer_chunk(layer: AsepriteLayer) -> bytes:
    name_b = layer.name.encode("utf-8")
    payload = struct.pack(
        "<HHHHHHB3sH",
        layer.flags & 0xFFFF,
        layer.layer_type & 0xFFFF,
        layer.child_level & 0xFFFF,
        0,
        0,
        layer.blend_mode & 0xFFFF,
        layer.opacity & 0xFF,
        b"\x00\x00\x00",
        len(name_b),
    ) + name_b
    return _pack_chunk(CHUNK_LAYER, payload)


def _encode_tags_chunk(tags: list[AsepriteTag]) -> bytes:
    buf = bytearray(struct.pack("<H8s", len(tags), b"\x00" * 8))
    for tag in tags:
        name_b = tag.name.encode("utf-8")
        loop_b = LOOP_DIRECTION_TO_BYTE.get(tag.loop_direction, 0)
        r, g, b = tag.color
        buf.extend(
            struct.pack(
                "<HHBH6sBBBbH",
                tag.from_frame & 0xFFFF,
                tag.to_frame & 0xFFFF,
                loop_b & 0xFF,
                tag.repeat & 0xFFFF,
                b"\x00" * 6,
                r & 0xFF,
                g & 0xFF,
                b & 0xFF,
                0,
                len(name_b),
            )
        )
        buf.extend(name_b)
    return _pack_chunk(CHUNK_FRAME_TAGS, bytes(buf))


def _encode_slice_chunk(sl: AsepriteSlice) -> bytes:
    flags = sl.flags
    name_b = sl.name.encode("utf-8")
    buf = bytearray(struct.pack("<IIIH", len(sl.keys), flags, 0, len(name_b)))
    buf.extend(name_b)
    for key in sl.keys:
        buf.extend(
            struct.pack(
                "<IiiII",
                key.frame_number,
                key.x,
                key.y,
                max(0, key.width),
                max(0, key.height),
            )
        )
        if flags & 1:
            cx, cy, cw, ch = key.center if key.center is not None else (0, 0, max(1, key.width), max(1, key.height))
            buf.extend(struct.pack("<iiII", cx, cy, max(0, cw), max(0, ch)))
        if flags & 2:
            px, py = key.pivot if key.pivot is not None else (key.width // 2, key.height // 2)
            buf.extend(struct.pack("<ii", px, py))
    return _pack_chunk(CHUNK_SLICE, bytes(buf))


def _encode_cel_chunk(cel: AsepriteCel) -> bytes:
    hdr = struct.pack(
        "<HhhBHh5s",
        cel.layer_index & 0xFFFF,
        cel.x,
        cel.y,
        cel.opacity & 0xFF,
        cel.cel_type & 0xFFFF,
        cel.z_index,
        b"\x00" * 5,
    )
    if cel.cel_type == 1:
        linked = (cel.linked_frame or 0) & 0xFFFF
        return _pack_chunk(CHUNK_CEL, hdr + struct.pack("<H", linked))
    data = zlib.compress(cel.raw_pixels, level=6) if cel.cel_type == 2 else cel.raw_pixels
    return _pack_chunk(CHUNK_CEL, hdr + struct.pack("<HH", cel.width & 0xFFFF, cel.height & 0xFFFF) + data)


def write_aseprite(doc: AsepriteDocument, target: str | Path | None = None) -> bytes:
    """Serializes an AsepriteDocument into .aseprite 1.3 bytes (and writes to target if given)."""
    doc.ensure_default_frame_and_layer()

    frame_blobs: list[bytes] = []
    for f_idx, frame in enumerate(doc.frames):
        chunks: list[bytes] = []
        if f_idx == 0:
            chunks.append(_encode_palette_chunk(doc.palette[:256]))
            for layer in doc.layers:
                chunks.append(_encode_layer_chunk(layer))
        for cel in sorted(frame.cels, key=lambda c: c.layer_index):
            chunks.append(_encode_cel_chunk(cel))
        if f_idx == 0:
            if doc.tags:
                chunks.append(_encode_tags_chunk(doc.tags))
            for sl in doc.slices:
                chunks.append(_encode_slice_chunk(sl))

        body = b"".join(chunks)
        n_chunks = len(chunks)
        old_chunks = n_chunks if n_chunks < 0xFFFF else 0xFFFF
        frame_hdr = struct.pack(
            "<IHHH2sI",
            16 + len(body),
            ASE_FRAME_MAGIC,
            old_chunks,
            max(1, min(65535, frame.duration_ms)),
            b"\x00\x00",
            n_chunks,
        )
        frame_blobs.append(frame_hdr + body)

    all_frames = b"".join(frame_blobs)
    total_size = 128 + len(all_frames)
    num_colors = min(256, len(doc.palette)) if doc.color_depth == 8 else 0
    header = bytearray(128)
    struct.pack_into(
        "<IHHHHHIHIIBBBBhhHH",
        header,
        0,
        total_size,
        ASE_MAGIC,
        len(doc.frames),
        doc.width,
        doc.height,
        doc.color_depth,
        1,  # layer opacity valid
        doc.frames[0].duration_ms if doc.frames else 100,
        0,
        0,
        doc.transparent_index & 0xFF,
        0,
        0,
        0,
        0,
        0,
        16,
        16,
    )
    struct.pack_into("<HBB", header, 32, num_colors, 1, 1)

    output = bytes(header) + all_frames
    if target is not None:
        out_path = Path(target)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(output)
    return output
