// spellsource_luau.cpp — Sandboxed Luau VM + deterministic 50 PPU pixel-art drawing kernel
#include "spellsource_luau.h"

#include "lua.h"
#include "lualib.h"

#ifdef SS_LUAU_ENABLE_COMPILER
#include "luacode.h"
#endif

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace {

constexpr size_t kDefaultMaxHeapBytes = 2u * 1024u * 1024u;
constexpr int32_t kMaxCanvasDim = 2048;
constexpr uint8_t kOpaqueAlphaThreshold = 224u;

struct Pcg32 {
    uint64_t state = 0x853c49e6748fea9bULL;
    uint64_t inc   = 0xda3e39cb94b95bdbULL;

    void seed(uint64_t init_state, uint64_t init_seq = 0x6d2b79f5a5c3b1d7ULL) {
        state = 0u;
        inc = (init_seq << 1u) | 1u;
        next_u32();
        state += init_state;
        next_u32();
    }

    uint32_t next_u32() {
        uint64_t oldstate = state;
        state = oldstate * 6364136223846793005ULL + inc;
        uint32_t xorshifted = static_cast<uint32_t>(((oldstate >> 18u) ^ oldstate) >> 27u);
        uint32_t rot = static_cast<uint32_t>(oldstate >> 59u);
        return (xorshifted >> rot) | (xorshifted << ((-rot) & 31u));
    }

    uint32_t bounded(uint32_t bound) {
        if (bound <= 1u) {
            return 0u;
        }
        uint32_t threshold = (-bound) % bound;
        for (;;) {
            uint32_t r = next_u32();
            if (r >= threshold) {
                return r % bound;
            }
        }
    }
};

struct AllocatorState {
    size_t used_bytes = 0;
    size_t peak_bytes = 0;
    size_t max_bytes = kDefaultMaxHeapBytes;
    bool oom_hit = false;
};

struct RunContext {
    int32_t width = 0;
    int32_t height = 0;
    const uint8_t* ink_mask = nullptr;
    const uint8_t* protected_mask = nullptr;
    int32_t tick = 0;
    uint32_t seed = 0;
    uint8_t* layers[3] = {nullptr, nullptr, nullptr};

    uint32_t insn_count = 0;
    uint32_t max_vm_insns = 0;
    uint32_t pixel_ops = 0;
    uint32_t max_pixel_ops = 0;

    bool insn_limit_hit = false;
    bool pixel_limit_hit = false;
    uint32_t protected_blocked_px = 0;

    Pcg32 rng;
};

static void write_err(char* buf, size_t cap, const char* msg) {
    if (!buf || cap == 0) {
        return;
    }
    if (!msg) {
        buf[0] = '\0';
        return;
    }
    size_t n = std::strlen(msg);
    if (n >= cap) {
        n = cap - 1;
    }
    std::memcpy(buf, msg, n);
    buf[n] = '\0';
}

static void* ss_lua_alloc(void* ud, void* ptr, size_t osize, size_t nsize) {
    auto* alloc = static_cast<AllocatorState*>(ud);
    if (nsize == 0) {
        if (ptr != nullptr) {
            if (alloc->used_bytes >= osize) {
                alloc->used_bytes -= osize;
            } else {
                alloc->used_bytes = 0;
            }
            std::free(ptr);
        }
        return nullptr;
    }

    size_t prev_size = (ptr != nullptr) ? osize : 0;
    if (nsize > prev_size) {
        size_t delta = nsize - prev_size;
        if (delta > alloc->max_bytes || alloc->used_bytes + delta > alloc->max_bytes) {
            alloc->oom_hit = true;
            return nullptr;
        }
    }

    void* np = std::realloc(ptr, nsize);
    if (!np) {
        alloc->oom_hit = true;
        return nullptr;
    }

    if (nsize >= prev_size) {
        alloc->used_bytes += (nsize - prev_size);
    } else {
        size_t shrink = prev_size - nsize;
        alloc->used_bytes = (alloc->used_bytes >= shrink) ? (alloc->used_bytes - shrink) : 0;
    }
    if (alloc->used_bytes > alloc->peak_bytes) {
        alloc->peak_bytes = alloc->used_bytes;
    }
    return np;
}

static inline uint8_t clamp_u8(int32_t v) {
    if (v < 0) return 0u;
    if (v > 255) return 255u;
    return static_cast<uint8_t>(v);
}

static inline int32_t iabs32(int32_t v) {
    return v < 0 ? -v : v;
}

} // namespace

struct SsLuauVm {
    AllocatorState alloc;
    lua_State* L = nullptr;
    RunContext ctx;
};

namespace {

static SsLuauVm* get_vm(lua_State* L) {
    return static_cast<SsLuauVm*>(lua_callbacks(L)->userdata);
}

static void ss_interrupt_cb(lua_State* L, int gc) {
    if (gc >= 0) {
        return;
    }
    SsLuauVm* vm = get_vm(L);
    if (!vm || vm->ctx.max_vm_insns == 0) {
        return;
    }
    vm->ctx.insn_count++;
    if (vm->ctx.insn_count > vm->ctx.max_vm_insns) {
        vm->ctx.insn_limit_hit = true;
        luaL_error(L, "VM instruction budget exceeded");
    }
}

static inline void charge_pixel_op(lua_State* L, RunContext* ctx) {
    ctx->pixel_ops++;
    if (ctx->max_pixel_ops > 0 && ctx->pixel_ops > ctx->max_pixel_ops) {
        ctx->pixel_limit_hit = true;
        luaL_error(L, "Pixel operation budget exceeded");
    }
}

static int parse_layer_arg(lua_State* L, int idx) {
    if (lua_isnumber(L, idx)) {
        int l = luaL_checkinteger(L, idx);
        if (l < 0 || l > 2) {
            luaL_argerror(L, idx, "layer index must be 0 (back), 1 (front), or 2 (contour)");
        }
        return l;
    }
    const char* name = luaL_checkstring(L, idx);
    if (std::strcmp(name, "back") == 0) return 0;
    if (std::strcmp(name, "front") == 0) return 1;
    if (std::strcmp(name, "contour") == 0) return 2;
    luaL_argerror(L, idx, "layer must be 'back', 'front', or 'contour'");
    return 0;
}

static inline bool is_in_bounds(const RunContext* ctx, int32_t x, int32_t y) {
    return x >= 0 && x < ctx->width && y >= 0 && y < ctx->height;
}

static inline bool query_ink(const RunContext* ctx, int32_t x, int32_t y) {
    if (!ctx->ink_mask || !is_in_bounds(ctx, x, y)) {
        return false;
    }
    return ctx->ink_mask[static_cast<size_t>(y) * static_cast<size_t>(ctx->width) + static_cast<size_t>(x)] != 0;
}

static inline bool query_protected(const RunContext* ctx, int32_t x, int32_t y) {
    if (!ctx->protected_mask || !is_in_bounds(ctx, x, y)) {
        return false;
    }
    return ctx->protected_mask[static_cast<size_t>(y) * static_cast<size_t>(ctx->width) + static_cast<size_t>(x)] != 0;
}

static void write_pixel_checked(lua_State* L, RunContext* ctx, int layer, int32_t x, int32_t y,
                                uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    charge_pixel_op(L, ctx);
    if (!is_in_bounds(ctx, x, y)) {
        return;
    }
    // Strictly refuse opaque pixels over protected_mask cells (eyes, visors, weapons).
    if (a >= kOpaqueAlphaThreshold && query_protected(ctx, x, y)) {
        ctx->protected_blocked_px++;
        return;
    }
    uint8_t* dst = ctx->layers[layer];
    if (!dst) {
        return;
    }
    size_t off = (static_cast<size_t>(y) * static_cast<size_t>(ctx->width) + static_cast<size_t>(x)) * 4u;
    dst[off + 0] = r;
    dst[off + 1] = g;
    dst[off + 2] = b;
    dst[off + 3] = a;
}

static void draw_bresenham(lua_State* L, RunContext* ctx, int layer,
                           int32_t x0, int32_t y0, int32_t x1, int32_t y1,
                           uint8_t r, uint8_t g, uint8_t b, uint8_t a,
                           int32_t dash_on, int32_t dash_off, int32_t phase) {
    int32_t dx = iabs32(x1 - x0);
    int32_t sx = (x0 < x1) ? 1 : -1;
    int32_t dy = -iabs32(y1 - y0);
    int32_t sy = (y0 < y1) ? 1 : -1;
    int32_t err = dx + dy;
    int32_t step = 0;
    int32_t period = (dash_on > 0 && dash_off > 0) ? (dash_on + dash_off) : 0;

    for (;;) {
        bool draw = true;
        if (period > 0) {
            int32_t p = (step + phase) % period;
            if (p < 0) p += period;
            draw = (p < dash_on);
        }
        if (draw) {
            write_pixel_checked(L, ctx, layer, x0, y0, r, g, b, a);
        } else {
            charge_pixel_op(L, ctx);
        }
        if (x0 == x1 && y0 == y1) {
            break;
        }
        int32_t e2 = 2 * err;
        if (e2 >= dy) {
            err += dy;
            x0 += sx;
        }
        if (e2 <= dx) {
            err += dx;
            y0 += sy;
        }
        step++;
    }
}

// ---------- rng library ----------

static int l_rng_next_u32(lua_State* L) {
    SsLuauVm* vm = get_vm(L);
    uint32_t v = vm->ctx.rng.next_u32();
    lua_pushnumber(L, static_cast<double>(v));
    return 1;
}

static int l_rng_int(lua_State* L) {
    SsLuauVm* vm = get_vm(L);
    int32_t lo = luaL_checkinteger(L, 1);
    int32_t hi = luaL_checkinteger(L, 2);
    if (hi < lo) {
        int32_t tmp = lo;
        lo = hi;
        hi = tmp;
    }
    uint64_t span = static_cast<uint64_t>(static_cast<int64_t>(hi) - static_cast<int64_t>(lo)) + 1ULL;
    uint32_t offset = (span >= 0x100000000ULL)
        ? vm->ctx.rng.next_u32()
        : vm->ctx.rng.bounded(static_cast<uint32_t>(span));
    lua_pushinteger(L, static_cast<int>(static_cast<int64_t>(lo) + static_cast<int64_t>(offset)));
    return 1;
}

static int l_rng_float(lua_State* L) {
    SsLuauVm* vm = get_vm(L);
    uint32_t v = vm->ctx.rng.next_u32() >> 8u;
    lua_pushnumber(L, static_cast<double>(v) * (1.0 / 16777216.0));
    return 1;
}

static int l_rng_reseed(lua_State* L) {
    SsLuauVm* vm = get_vm(L);
    uint32_t s = luaL_checkunsigned(L, 1);
    uint32_t seq = static_cast<uint32_t>(luaL_optunsigned(L, 2, 0x6d2b79f5u));
    vm->ctx.rng.seed(static_cast<uint64_t>(s), static_cast<uint64_t>(seq));
    return 0;
}

// ---------- canvas library ----------

static int l_canvas_width(lua_State* L) {
    lua_pushinteger(L, get_vm(L)->ctx.width);
    return 1;
}

static int l_canvas_height(lua_State* L) {
    lua_pushinteger(L, get_vm(L)->ctx.height);
    return 1;
}

static int l_canvas_tick(lua_State* L) {
    lua_pushinteger(L, get_vm(L)->ctx.tick);
    return 1;
}

static int l_canvas_seed(lua_State* L) {
    lua_pushnumber(L, static_cast<double>(get_vm(L)->ctx.seed));
    return 1;
}

static int l_canvas_is_ink(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int32_t x = luaL_checkinteger(L, 1);
    int32_t y = luaL_checkinteger(L, 2);
    charge_pixel_op(L, ctx);
    lua_pushboolean(L, query_ink(ctx, x, y) ? 1 : 0);
    return 1;
}

static int l_canvas_is_protected(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int32_t x = luaL_checkinteger(L, 1);
    int32_t y = luaL_checkinteger(L, 2);
    charge_pixel_op(L, ctx);
    lua_pushboolean(L, query_protected(ctx, x, y) ? 1 : 0);
    return 1;
}

static int l_canvas_pset(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int layer = parse_layer_arg(L, 1);
    int32_t x = luaL_checkinteger(L, 2);
    int32_t y = luaL_checkinteger(L, 3);
    uint8_t r = clamp_u8(luaL_checkinteger(L, 4));
    uint8_t g = clamp_u8(luaL_checkinteger(L, 5));
    uint8_t b = clamp_u8(luaL_checkinteger(L, 6));
    uint8_t a = clamp_u8(luaL_optinteger(L, 7, 255));
    write_pixel_checked(L, ctx, layer, x, y, r, g, b, a);
    return 0;
}

static int l_canvas_line(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int layer = parse_layer_arg(L, 1);
    int32_t x0 = luaL_checkinteger(L, 2);
    int32_t y0 = luaL_checkinteger(L, 3);
    int32_t x1 = luaL_checkinteger(L, 4);
    int32_t y1 = luaL_checkinteger(L, 5);
    uint8_t r = clamp_u8(luaL_checkinteger(L, 6));
    uint8_t g = clamp_u8(luaL_checkinteger(L, 7));
    uint8_t b = clamp_u8(luaL_checkinteger(L, 8));
    uint8_t a = clamp_u8(luaL_optinteger(L, 9, 255));
    int32_t dash_on  = luaL_optinteger(L, 10, 0);
    int32_t dash_off = luaL_optinteger(L, 11, 0);
    int32_t phase    = luaL_optinteger(L, 12, 0);

    draw_bresenham(L, ctx, layer, x0, y0, x1, y1, r, g, b, a, dash_on, dash_off, phase);
    return 0;
}

// canvas.bow(layer, x0, y0, x1, y1, sag_px, r, g, b, a [, split_behind_ink, cuff_px, cuff_r, cuff_g, cuff_b, cuff_a])
static int l_canvas_bow(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int layer = parse_layer_arg(L, 1);
    int32_t x0 = luaL_checkinteger(L, 2);
    int32_t y0 = luaL_checkinteger(L, 3);
    int32_t x1 = luaL_checkinteger(L, 4);
    int32_t y1 = luaL_checkinteger(L, 5);
    int32_t sag_px = luaL_checkinteger(L, 6);
    uint8_t r = clamp_u8(luaL_checkinteger(L, 7));
    uint8_t g = clamp_u8(luaL_checkinteger(L, 8));
    uint8_t b = clamp_u8(luaL_checkinteger(L, 9));
    uint8_t a = clamp_u8(luaL_optinteger(L, 10, 255));

    bool split_behind_ink = luaL_optboolean(L, 11, 0) != 0;
    int32_t cuff_px = luaL_optinteger(L, 12, 0);
    uint8_t cr = clamp_u8(luaL_optinteger(L, 13, r));
    uint8_t cg = clamp_u8(luaL_optinteger(L, 14, g));
    uint8_t cb = clamp_u8(luaL_optinteger(L, 15, b));
    uint8_t ca = clamp_u8(luaL_optinteger(L, 16, a));

    int32_t dx = x1 - x0;
    int32_t dy = y1 - y0;
    int32_t steps = std::max(iabs32(dx), iabs32(dy));
    if (steps < 1) {
        write_pixel_checked(L, ctx, layer, x0, y0, r, g, b, a);
        return 0;
    }

    int64_t denom = static_cast<int64_t>(steps) * static_cast<int64_t>(steps);
    int32_t prev_x = x0;
    int32_t prev_y = y0;

    for (int32_t t = 0; t <= steps; ++t) {
        // Pure integer linear interpolation + integer quadratic catenary sag (downward in bottom-left coords)
        int32_t px = x0 + static_cast<int32_t>((static_cast<int64_t>(dx) * t + (dx >= 0 ? steps / 2 : -steps / 2)) / steps);
        int64_t sag_num = 4LL * static_cast<int64_t>(sag_px) * static_cast<int64_t>(t) * static_cast<int64_t>(steps - t);
        int32_t sag_off = static_cast<int32_t>((sag_num + (sag_num >= 0 ? denom / 2 : -denom / 2)) / denom);
        int32_t py = y0 + static_cast<int32_t>((static_cast<int64_t>(dy) * t + (dy >= 0 ? steps / 2 : -steps / 2)) / steps) - sag_off;

        int target_layer = layer;
        uint8_t pr = r, pg = g, pb = b, pa = a;
        if (split_behind_ink) {
            bool is_cuff = (cuff_px > 0) && (t < cuff_px || (steps - t) < cuff_px);
            if (is_cuff) {
                target_layer = 1; // front
                pr = cr; pg = cg; pb = cb; pa = ca;
            } else if (query_ink(ctx, px, py)) {
                target_layer = 0; // back
            }
        }

        if (t == 0) {
            write_pixel_checked(L, ctx, target_layer, px, py, pr, pg, pb, pa);
        } else if (px != prev_x || py != prev_y) {
            draw_bresenham(L, ctx, target_layer, prev_x, prev_y, px, py, pr, pg, pb, pa, 0, 0, 0);
        }
        prev_x = px;
        prev_y = py;
    }
    return 0;
}

// canvas.rect(layer, x, y, w, h, r, g, b, a [, filled])
static int l_canvas_rect(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int layer = parse_layer_arg(L, 1);
    int32_t x = luaL_checkinteger(L, 2);
    int32_t y = luaL_checkinteger(L, 3);
    int32_t w = luaL_checkinteger(L, 4);
    int32_t h = luaL_checkinteger(L, 5);
    uint8_t r = clamp_u8(luaL_checkinteger(L, 6));
    uint8_t g = clamp_u8(luaL_checkinteger(L, 7));
    uint8_t b = clamp_u8(luaL_checkinteger(L, 8));
    uint8_t a = clamp_u8(luaL_optinteger(L, 9, 255));
    bool filled = luaL_optboolean(L, 10, 1) != 0;

    if (w <= 0 || h <= 0) {
        return 0;
    }

    int32_t x0 = std::max<int32_t>(0, x);
    int32_t y0 = std::max<int32_t>(0, y);
    int32_t x1 = std::min<int32_t>(ctx->width, x + w);
    int32_t y1 = std::min<int32_t>(ctx->height, y + h);

    if (filled) {
        for (int32_t py = y0; py < y1; ++py) {
            for (int32_t px = x0; px < x1; ++px) {
                write_pixel_checked(L, ctx, layer, px, py, r, g, b, a);
            }
        }
    } else {
        int32_t rx1 = x + w - 1;
        int32_t ry1 = y + h - 1;
        for (int32_t px = x; px <= rx1; ++px) {
            write_pixel_checked(L, ctx, layer, px, y, r, g, b, a);
            if (ry1 != y) {
                write_pixel_checked(L, ctx, layer, px, ry1, r, g, b, a);
            }
        }
        for (int32_t py = y + 1; py < ry1; ++py) {
            write_pixel_checked(L, ctx, layer, x, py, r, g, b, a);
            if (rx1 != x) {
                write_pixel_checked(L, ctx, layer, rx1, py, r, g, b, a);
            }
        }
    }
    return 0;
}

// canvas.dither(layer, x, y, w, h, r, g, b, a, density [, matrix_size, ink_only])
static int l_canvas_dither(lua_State* L) {
    static constexpr uint8_t kBayer2[2][2] = {
        {0, 2},
        {3, 1},
    };
    static constexpr uint8_t kBayer4[4][4] = {
        { 0,  8,  2, 10},
        {12,  4, 14,  6},
        { 3, 11,  1,  9},
        {15,  7, 13,  5},
    };

    RunContext* ctx = &get_vm(L)->ctx;
    int layer = parse_layer_arg(L, 1);
    int32_t x = luaL_checkinteger(L, 2);
    int32_t y = luaL_checkinteger(L, 3);
    int32_t w = luaL_checkinteger(L, 4);
    int32_t h = luaL_checkinteger(L, 5);
    uint8_t r = clamp_u8(luaL_checkinteger(L, 6));
    uint8_t g = clamp_u8(luaL_checkinteger(L, 7));
    uint8_t b = clamp_u8(luaL_checkinteger(L, 8));
    uint8_t a = clamp_u8(luaL_checkinteger(L, 9));
    double density = luaL_checknumber(L, 10);
    int32_t mat_size = luaL_optinteger(L, 11, 4);
    bool ink_only = luaL_optboolean(L, 12, 0) != 0;

    if (w <= 0 || h <= 0 || density <= 0.0) {
        return 0;
    }
    if (mat_size != 2 && mat_size != 4) {
        mat_size = 4;
    }

    int32_t x0 = std::max<int32_t>(0, x);
    int32_t y0 = std::max<int32_t>(0, y);
    int32_t x1 = std::min<int32_t>(ctx->width, x + w);
    int32_t y1 = std::min<int32_t>(ctx->height, y + h);

    // Integer threshold scaled by (mat_size * mat_size) for exact cross-platform determinism
    int32_t levels = mat_size * mat_size;
    int32_t thresh = static_cast<int32_t>(std::floor(density * static_cast<double>(levels) + 0.5));
    if (thresh > levels) thresh = levels;

    for (int32_t py = y0; py < y1; ++py) {
        for (int32_t px = x0; px < x1; ++px) {
            if (ink_only && !query_ink(ctx, px, py)) {
                charge_pixel_op(L, ctx);
                continue;
            }
            uint8_t m = (mat_size == 2)
                ? kBayer2[py & 1][px & 1]
                : kBayer4[py & 3][px & 3];
            if (static_cast<int32_t>(m) < thresh) {
                write_pixel_checked(L, ctx, layer, px, py, r, g, b, a);
            } else {
                charge_pixel_op(L, ctx);
            }
        }
    }
    return 0;
}

// canvas.outline(layer, ring, r, g, b, a [, dash_on, dash_off, phase])
static int l_canvas_outline(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int layer = parse_layer_arg(L, 1);
    int32_t ring = luaL_checkinteger(L, 2);
    uint8_t r = clamp_u8(luaL_checkinteger(L, 3));
    uint8_t g = clamp_u8(luaL_checkinteger(L, 4));
    uint8_t b = clamp_u8(luaL_checkinteger(L, 5));
    uint8_t a = clamp_u8(luaL_optinteger(L, 6, 255));
    int32_t dash_on  = luaL_optinteger(L, 7, 0);
    int32_t dash_off = luaL_optinteger(L, 8, 0);
    int32_t phase    = luaL_optinteger(L, 9, 0);

    if (!ctx->ink_mask || ring < 1 || ring > 8) {
        return 0;
    }

    int32_t min_d2_exclusive = (ring - 1) * (ring - 1);
    int32_t max_d2_inclusive = ring * ring;
    int32_t period = (dash_on > 0 && dash_off > 0) ? (dash_on + dash_off) : 0;

    for (int32_t y = 0; y < ctx->height; ++y) {
        for (int32_t x = 0; x < ctx->width; ++x) {
            charge_pixel_op(L, ctx);
            if (query_ink(ctx, x, y)) {
                continue;
            }
            int32_t best_d2 = max_d2_inclusive + 1;
            for (int32_t dy = -ring; dy <= ring; ++dy) {
                int32_t ny = y + dy;
                if (ny < 0 || ny >= ctx->height) continue;
                for (int32_t dx = -ring; dx <= ring; ++dx) {
                    int32_t d2 = dx * dx + dy * dy;
                    if (d2 == 0 || d2 >= best_d2) continue;
                    int32_t nx = x + dx;
                    if (nx < 0 || nx >= ctx->width) continue;
                    if (ctx->ink_mask[static_cast<size_t>(ny) * static_cast<size_t>(ctx->width) + static_cast<size_t>(nx)] != 0) {
                        best_d2 = d2;
                    }
                }
            }
            if (best_d2 > min_d2_exclusive && best_d2 <= max_d2_inclusive) {
                if (period > 0) {
                    int32_t p = (x + y + phase) % period;
                    if (p < 0) p += period;
                    if (p >= dash_on) {
                        continue;
                    }
                }
                write_pixel_checked(L, ctx, layer, x, y, r, g, b, a);
            }
        }
    }
    return 0;
}

static const luaL_Reg kRngLib[] = {
    {"next_u32", l_rng_next_u32},
    {"int",      l_rng_int},
    {"float",    l_rng_float},
    {"reseed",   l_rng_reseed},
    {nullptr,    nullptr},
};

static const luaL_Reg kCanvasLib[] = {
    {"width",        l_canvas_width},
    {"height",       l_canvas_height},
    {"tick",         l_canvas_tick},
    {"seed",         l_canvas_seed},
    {"is_ink",       l_canvas_is_ink},
    {"is_protected", l_canvas_is_protected},
    {"pset",         l_canvas_pset},
    {"line",         l_canvas_line},
    {"bow",          l_canvas_bow},
    {"rect",         l_canvas_rect},
    {"dither",       l_canvas_dither},
    {"outline",      l_canvas_outline},
    {nullptr,        nullptr},
};

static int l_open_safe_libs(lua_State* L) {
    static const luaL_Reg kSafeLibs[] = {
        {"",                luaopen_base},
        {LUA_MATHLIBNAME,   luaopen_math},
        {LUA_TABLIBNAME,    luaopen_table},
        {LUA_STRLIBNAME,    luaopen_string},
        {LUA_BITLIBNAME,    luaopen_bit32},
        {LUA_BUFFERLIBNAME, luaopen_buffer},
        {LUA_UTF8LIBNAME,   luaopen_utf8},
        {LUA_VECLIBNAME,    luaopen_vector},
        {nullptr,           nullptr},
    };

    for (const luaL_Reg* lib = kSafeLibs; lib->func != nullptr; ++lib) {
        lua_pushcfunction(L, lib->func, lib->name);
        lua_pushstring(L, lib->name);
        lua_call(L, 1, 0);
    }

    // Remove non-deterministic or unsafe globals before sandboxing
    static const char* kStripGlobals[] = {
        "collectgarbage", "dofile", "loadfile", "loadstring", "getfenv", "setfenv", nullptr
    };
    for (const char** g = kStripGlobals; *g != nullptr; ++g) {
        lua_pushnil(L);
        lua_setglobal(L, *g);
    }

    // Strip math.random / math.randomseed so scripts use deterministic PCG32 `rng`
    lua_getglobal(L, LUA_MATHLIBNAME);
    if (lua_istable(L, -1)) {
        lua_pushnil(L);
        lua_setfield(L, -2, "random");
        lua_pushnil(L);
        lua_setfield(L, -2, "randomseed");
    }
    lua_pop(L, 1);

    luaL_register(L, "rng", kRngLib);
    lua_pop(L, 1);

    luaL_register(L, "canvas", kCanvasLib);
    lua_pop(L, 1);

    // Freeze all globals and standard metatables read-only
    luaL_sandbox(L);
    return 0;
}

struct ProtectedRunArgs {
    SsLuauVm* vm;
    const uint8_t* bytecode;
    size_t bytecode_len;
    int32_t load_failed;
    char err_msg[256];
};

static int l_run_status_protected(lua_State* L) {
    auto* args = static_cast<ProtectedRunArgs*>(lua_touserdata(L, 1));
    SsLuauVm* vm = args->vm;

    // Run inside a fresh sandboxed coroutine thread so scripts cannot pollute globals
    lua_State* T = lua_newthread(L);
    luaL_sandboxthread(T);

    // Expose per-run convenience globals inside the sandboxed thread
    lua_pushinteger(T, vm->ctx.width);
    lua_setglobal(T, "width");
    lua_pushinteger(T, vm->ctx.height);
    lua_setglobal(T, "height");
    lua_pushinteger(T, vm->ctx.tick);
    lua_setglobal(T, "tick");
    lua_pushnumber(T, static_cast<double>(vm->ctx.seed));
    lua_setglobal(T, "seed");

    int load_rc = luau_load(T, "@status_program",
                            reinterpret_cast<const char*>(args->bytecode),
                            args->bytecode_len, 0);
    if (load_rc != 0) {
        args->load_failed = 1;
        const char* msg = lua_tostring(T, -1);
        write_err(args->err_msg, sizeof(args->err_msg), msg ? msg : "Failed to load Luau bytecode");
        return 0;
    }

    int pcall_rc = lua_pcall(T, 0, 1, 0);
    if (pcall_rc == LUA_OK && lua_isfunction(T, -1)) {
        pcall_rc = lua_pcall(T, 0, 0, 0);
    }

    if (pcall_rc != LUA_OK) {
        if (pcall_rc != LUA_ERRMEM) {
            const char* msg = lua_tostring(T, -1);
            write_err(args->err_msg, sizeof(args->err_msg), msg ? msg : "Luau runtime error");
        }
        lua_pushinteger(L, pcall_rc);
        return 1;
    }

    lua_pushinteger(L, LUA_OK);
    return 1;
}

static void clear_outputs(int32_t width, int32_t height,
                          uint8_t* out_back, uint8_t* out_front, uint8_t* out_contour) {
    size_t nbytes = static_cast<size_t>(width) * static_cast<size_t>(height) * 4u;
    if (out_back)    std::memset(out_back, 0, nbytes);
    if (out_front)   std::memset(out_front, 0, nbytes);
    if (out_contour) std::memset(out_contour, 0, nbytes);
}

} // namespace

extern "C" {

SS_LUAU_API uint32_t ss_luau_abi_version(void) {
    return SS_LUAU_ABI_VERSION;
}

SS_LUAU_API SsLuauVm* ss_luau_vm_create(size_t max_heap_bytes) {
    auto* vm = static_cast<SsLuauVm*>(std::calloc(1, sizeof(SsLuauVm)));
    if (!vm) {
        return nullptr;
    }
    vm->alloc.max_bytes = (max_heap_bytes == 0) ? kDefaultMaxHeapBytes : max_heap_bytes;
    vm->L = lua_newstate(ss_lua_alloc, &vm->alloc);
    if (!vm->L) {
        std::free(vm);
        return nullptr;
    }

    lua_callbacks(vm->L)->userdata = vm;
    lua_pushcfunction(vm->L, l_open_safe_libs, "open_safe_libs");
    if (lua_pcall(vm->L, 0, 0, 0) != LUA_OK) {
        lua_close(vm->L);
        std::free(vm);
        return nullptr;
    }
    lua_gc(vm->L, LUA_GCCOLLECT, 0);
    return vm;
}

SS_LUAU_API void ss_luau_vm_destroy(SsLuauVm* vm) {
    if (!vm) {
        return;
    }
    if (vm->L) {
        lua_close(vm->L);
        vm->L = nullptr;
    }
    std::free(vm);
}

SS_LUAU_API void ss_luau_free_buffer(void* ptr) {
    std::free(ptr);
}

SS_LUAU_API int32_t ss_luau_compile(
    const char* source,
    size_t len,
    uint8_t** out_bytecode,
    size_t* out_len,
    char* err_buf,
    size_t err_cap) {
    write_err(err_buf, err_cap, "");
    if (!source || !out_bytecode || !out_len) {
        write_err(err_buf, err_cap, "Invalid NULL argument to ss_luau_compile");
        return SS_LUAU_ERR_INVALID_ARG;
    }
    *out_bytecode = nullptr;
    *out_len = 0;

#ifdef SS_LUAU_ENABLE_COMPILER
    lua_CompileOptions opts;
    std::memset(&opts, 0, sizeof(opts));
    opts.optimizationLevel = 1;
    opts.debugLevel = 1;

    size_t bc_size = 0;
    char* bc = luau_compile(source, len, &opts, &bc_size);
    if (!bc || bc_size == 0) {
        std::free(bc);
        write_err(err_buf, err_cap, "luau_compile returned empty bytecode");
        return SS_LUAU_ERR_COMPILE;
    }

    // Luau encodes syntax/compile errors as a leading 0 byte followed by the error string.
    if (static_cast<uint8_t>(bc[0]) == 0u) {
        if (bc_size > 1) {
            size_t msg_len = bc_size - 1;
            if (err_buf && err_cap > 0) {
                size_t copy_len = (msg_len >= err_cap) ? (err_cap - 1) : msg_len;
                std::memcpy(err_buf, bc + 1, copy_len);
                err_buf[copy_len] = '\0';
            }
        } else {
            write_err(err_buf, err_cap, "Luau compilation error");
        }
        std::free(bc);
        return SS_LUAU_ERR_COMPILE;
    }

    *out_bytecode = reinterpret_cast<uint8_t*>(bc);
    *out_len = bc_size;
    return SS_LUAU_OK;
#else
    (void)len;
    write_err(err_buf, err_cap, "Luau compiler disabled in this VM-only build");
    return SS_LUAU_ERR_UNSUPPORTED;
#endif
}

SS_LUAU_API int32_t ss_luau_run_status_program(
    SsLuauVm* vm,
    const uint8_t* bytecode,
    size_t bytecode_len,
    int32_t width,
    int32_t height,
    const uint8_t* ink_mask,
    const uint8_t* protected_mask,
    int32_t tick,
    uint32_t seed,
    uint8_t* out_back_rgba,
    uint8_t* out_front_rgba,
    uint8_t* out_contour_rgba,
    uint32_t max_vm_insns,
    uint32_t max_pixel_ops,
    char* err_buf,
    size_t err_cap) {
    write_err(err_buf, err_cap, "");
    if (!vm || !vm->L || !bytecode || bytecode_len == 0 ||
        width <= 0 || height <= 0 || width > kMaxCanvasDim || height > kMaxCanvasDim) {
        write_err(err_buf, err_cap, "Invalid argument to ss_luau_run_status_program");
        return SS_LUAU_ERR_INVALID_ARG;
    }

    clear_outputs(width, height, out_back_rgba, out_front_rgba, out_contour_rgba);

    // Prepare per-run execution context
    vm->ctx = RunContext{};
    vm->ctx.width = width;
    vm->ctx.height = height;
    vm->ctx.ink_mask = ink_mask;
    vm->ctx.protected_mask = protected_mask;
    vm->ctx.tick = tick;
    vm->ctx.seed = seed;
    vm->ctx.layers[0] = out_back_rgba;
    vm->ctx.layers[1] = out_front_rgba;
    vm->ctx.layers[2] = out_contour_rgba;
    vm->ctx.max_vm_insns = max_vm_insns;
    vm->ctx.max_pixel_ops = max_pixel_ops;
    vm->ctx.rng.seed(static_cast<uint64_t>(seed));

    vm->alloc.oom_hit = false;

    lua_State* L = vm->L;
    int saved_top = lua_gettop(L);

    lua_Callbacks* cbs = lua_callbacks(L);
    cbs->userdata = vm;
    cbs->interrupt = ss_interrupt_cb;

    ProtectedRunArgs run_args{};
    run_args.vm = vm;
    run_args.bytecode = bytecode;
    run_args.bytecode_len = bytecode_len;
    run_args.load_failed = 0;
    run_args.err_msg[0] = '\0';

    int32_t result = SS_LUAU_OK;

    lua_pushcfunction(L, l_run_status_protected, "run_status_protected");
    lua_pushlightuserdata(L, &run_args);
    int outer_rc = lua_pcall(L, 1, 1, 0);

    cbs->interrupt = nullptr;

    if (vm->ctx.insn_limit_hit) {
        write_err(err_buf, err_cap, "VM instruction budget exceeded");
        result = SS_LUAU_ERR_INSN_LIMIT;
    } else if (vm->ctx.pixel_limit_hit) {
        write_err(err_buf, err_cap, "Pixel operation budget exceeded");
        result = SS_LUAU_ERR_PIXEL_LIMIT;
    } else if (outer_rc == LUA_ERRMEM || vm->alloc.oom_hit) {
        write_err(err_buf, err_cap, "VM heap memory budget exceeded");
        result = SS_LUAU_ERR_MEMORY_LIMIT;
    } else if (outer_rc != LUA_OK) {
        const char* msg = lua_tostring(L, -1);
        write_err(err_buf, err_cap, msg ? msg : "Luau runtime error");
        result = SS_LUAU_ERR_RUNTIME;
    } else if (run_args.load_failed) {
        write_err(err_buf, err_cap, run_args.err_msg);
        result = SS_LUAU_ERR_LOAD;
    } else {
        int inner_rc = lua_tointeger(L, -1);
        if (inner_rc == LUA_ERRMEM) {
            write_err(err_buf, err_cap, "VM heap memory budget exceeded");
            result = SS_LUAU_ERR_MEMORY_LIMIT;
        } else if (inner_rc != LUA_OK) {
            write_err(err_buf, err_cap, run_args.err_msg[0] ? run_args.err_msg : "Luau runtime error");
            result = SS_LUAU_ERR_RUNTIME;
        }
    }

    lua_settop(L, saved_top);
    lua_gc(L, LUA_GCCOLLECT, 0);

    if (result != SS_LUAU_OK) {
        clear_outputs(width, height, out_back_rgba, out_front_rgba, out_contour_rgba);
    }

    return result;
}

} // extern "C"
