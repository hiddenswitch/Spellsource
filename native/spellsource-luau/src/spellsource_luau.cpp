// spellsource_luau.cpp — Sandboxed Luau VM + deterministic 50 PPU pixel-art kernel + VFX/Feel choreography ABI v2
#include "spellsource_luau.h"

#include "lua.h"
#include "lualib.h"

#ifdef SS_LUAU_ENABLE_COMPILER
#include "luacode.h"
#ifdef SS_LUAU_CLI
#include "cli_coverage.h"
#include "cli_preview.h"
#endif
#endif

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

static_assert(sizeof(SsLuauActorInfo) == 160, "SsLuauActorInfo must be 160 bytes across 32/64-bit targets");
static_assert(sizeof(SsLuauEventContext) == 416, "SsLuauEventContext must be 416 bytes across 32/64-bit targets");
static_assert(sizeof(SsLuauVfxCmd) == 88, "SsLuauVfxCmd must be 88 bytes across 32/64-bit targets");

namespace {

constexpr size_t kDefaultMaxHeapBytes = 2u * 1024u * 1024u;
constexpr int32_t kMaxCanvasDim = 2048;
constexpr int32_t kMaxSpriteDim = 512;
constexpr int32_t kMaxSpriteFrames = 64;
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
    const SsPlanInput* plan = nullptr;
    const SsPlanActor* targets = nullptr;
    const SsPlanAnchors* anchors = nullptr;
    const SsPlanCardAnchors* card_anchors = nullptr;
    SsPlanTrack* tracks = nullptr;
    uint32_t hooks = 0;
    bool overflow = false;
    int32_t width = 0;
    int32_t height = 0;
    const uint8_t* ink_mask = nullptr;
    const uint8_t* protected_mask = nullptr;
    int32_t tick = 0;
    int32_t frame_count = 1;
    uint32_t seed = 0;
    uint8_t* layers[3] = {nullptr, nullptr, nullptr};

    // VFX command output buffer (only set during ss_luau_run_vfx_event)
    SsLuauVfxCmd* out_cmds = nullptr;
    uint32_t max_cmds = 0;
    uint32_t cmd_count = 0;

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

static void copy_cstr_trunc(char* dst, size_t cap, const char* src) {
    if (!dst || cap == 0) return;
    if (!src) {
        dst[0] = '\0';
        return;
    }
    size_t n = std::strlen(src);
    if (n >= cap) n = cap - 1;
    std::memcpy(dst, src, n);
    dst[n] = '\0';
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

static bool ascii_ieq(const char* a, const char* b) {
    if (!a || !b) return false;
    while (*a && *b) {
        char ca = (*a >= 'A' && *a <= 'Z') ? static_cast<char>(*a - 'A' + 'a') : *a;
        char cb = (*b >= 'A' && *b <= 'Z') ? static_cast<char>(*b - 'A' + 'a') : *b;
        if (ca != cb) return false;
        ++a;
        ++b;
    }
    return *a == '\0' && *b == '\0';
}

static int hex_nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    return -1;
}

static bool parse_hex_rgba(const char* s, uint32_t* out_rgba) {
    if (!s || !out_rgba) return false;
    while (*s == ' ' || *s == '\t') ++s;
    if (*s == '#') ++s;
    size_t n = std::strlen(s);
    if (n != 6 && n != 8) return false;
    uint8_t bytes[4] = {0, 0, 0, 255};
    size_t pairs = n / 2;
    for (size_t i = 0; i < pairs; ++i) {
        int hi = hex_nibble(s[i * 2]);
        int lo = hex_nibble(s[i * 2 + 1]);
        if (hi < 0 || lo < 0) return false;
        bytes[i] = static_cast<uint8_t>((hi << 4) | lo);
    }
    *out_rgba = (static_cast<uint32_t>(bytes[0]) << 24u) |
                (static_cast<uint32_t>(bytes[1]) << 16u) |
                (static_cast<uint32_t>(bytes[2]) << 8u)  |
                static_cast<uint32_t>(bytes[3]);
    return true;
}

static int32_t parse_ease_code(const char* name) {
    if (!name || !name[0] || ascii_ieq(name, "linear")) return SS_LUAU_EASE_LINEAR;
    if (ascii_ieq(name, "in_quad") || ascii_ieq(name, "inquad")) return SS_LUAU_EASE_IN_QUAD;
    if (ascii_ieq(name, "out_quad") || ascii_ieq(name, "outquad")) return SS_LUAU_EASE_OUT_QUAD;
    if (ascii_ieq(name, "in_out_quad") || ascii_ieq(name, "inoutquad")) return SS_LUAU_EASE_IN_OUT_QUAD;
    if (ascii_ieq(name, "out_back") || ascii_ieq(name, "outback")) return SS_LUAU_EASE_OUT_BACK;
    if (ascii_ieq(name, "out_elastic") || ascii_ieq(name, "outelastic")) return SS_LUAU_EASE_OUT_ELASTIC;
    if (ascii_ieq(name, "out_bounce") || ascii_ieq(name, "outbounce")) return SS_LUAU_EASE_OUT_BOUNCE;
    return SS_LUAU_EASE_OUT_QUAD;
}

static double eval_ease(int32_t code, double t) {
    if (t <= 0.0) return 0.0;
    if (t >= 1.0) return 1.0;
    switch (code) {
        case SS_LUAU_EASE_IN_QUAD:
            return t * t;
        case SS_LUAU_EASE_OUT_QUAD:
            return 1.0 - (1.0 - t) * (1.0 - t);
        case SS_LUAU_EASE_IN_OUT_QUAD:
            return t < 0.5 ? 2.0 * t * t : 1.0 - std::pow(-2.0 * t + 2.0, 2.0) * 0.5;
        case SS_LUAU_EASE_OUT_BACK: {
            constexpr double c1 = 1.70158;
            constexpr double c3 = c1 + 1.0;
            double u = t - 1.0;
            return 1.0 + c3 * u * u * u + c1 * u * u;
        }
        case SS_LUAU_EASE_OUT_ELASTIC: {
            constexpr double c4 = (2.0 * 3.14159265358979323846) / 3.0;
            return std::pow(2.0, -10.0 * t) * std::sin((t * 10.0 - 0.75) * c4) + 1.0;
        }
        case SS_LUAU_EASE_OUT_BOUNCE: {
            constexpr double n1 = 7.5625;
            constexpr double d1 = 2.75;
            if (t < 1.0 / d1) {
                return n1 * t * t;
            } else if (t < 2.0 / d1) {
                double u = t - 1.5 / d1;
                return n1 * u * u + 0.75;
            } else if (t < 2.5 / d1) {
                double u = t - 2.25 / d1;
                return n1 * u * u + 0.9375;
            } else {
                double u = t - 2.625 / d1;
                return n1 * u * u + 0.984375;
            }
        }
        case SS_LUAU_EASE_LINEAR:
        default:
            return t;
    }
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

static inline void charge_pixel_op(lua_State* L, RunContext* ctx, uint32_t count = 1u) {
    if (ctx->max_pixel_ops > 0 && (count > ctx->max_pixel_ops || ctx->pixel_ops + count > ctx->max_pixel_ops)) {
        ctx->pixel_ops = ctx->max_pixel_ops + 1u;
        ctx->pixel_limit_hit = true;
        luaL_error(L, "Pixel operation budget exceeded");
    }
    ctx->pixel_ops += count;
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

static void write_hline_checked(lua_State* L, RunContext* ctx, int layer,
                                int32_t x0, int32_t x1, int32_t y,
                                uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    if (x1 < x0) std::swap(x0, x1);
    for (int32_t x = x0; x <= x1; ++x) {
        write_pixel_checked(L, ctx, layer, x, y, r, g, b, a);
    }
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

static int l_rng_chance(lua_State* L) {
    SsLuauVm* vm = get_vm(L);
    double prob = luaL_checknumber(L, 1);
    uint32_t v = vm->ctx.rng.next_u32() >> 8u;
    double sample = static_cast<double>(v) * (1.0 / 16777216.0);
    lua_pushboolean(L, sample < prob ? 1 : 0);
    return 1;
}

static int l_rng_reseed(lua_State* L) {
    SsLuauVm* vm = get_vm(L);
    uint32_t s = luaL_checkunsigned(L, 1);
    uint32_t seq = static_cast<uint32_t>(luaL_optunsigned(L, 2, 0x6d2b79f5u));
    vm->ctx.rng.seed(static_cast<uint64_t>(s), static_cast<uint64_t>(seq));
    return 0;
}

// ---------- ease library ----------

static int l_ease_eval(lua_State* L) {
    int32_t code = SS_LUAU_EASE_LINEAR;
    if (lua_isnumber(L, 1)) {
        code = luaL_checkinteger(L, 1);
    } else {
        code = parse_ease_code(luaL_checkstring(L, 1));
    }
    double t = luaL_checknumber(L, 2);
    lua_pushnumber(L, eval_ease(code, t));
    return 1;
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

static int l_canvas_frame_count(lua_State* L) {
    lua_pushinteger(L, get_vm(L)->ctx.frame_count);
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

static int l_canvas_clear(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    if (ctx->width <= 0 || ctx->height <= 0) return 0;
    bool all_layers = lua_isnoneornil(L, 1);
    int single_layer = all_layers ? -1 : parse_layer_arg(L, 1);
    uint8_t r = clamp_u8(luaL_optinteger(L, 2, 0));
    uint8_t g = clamp_u8(luaL_optinteger(L, 3, 0));
    uint8_t b = clamp_u8(luaL_optinteger(L, 4, 0));
    uint8_t a = clamp_u8(luaL_optinteger(L, 5, 0));

    size_t npix = static_cast<size_t>(ctx->width) * static_cast<size_t>(ctx->height);
    for (int l = 0; l < 3; ++l) {
        if (!all_layers && l != single_layer) continue;
        uint8_t* dst = ctx->layers[l];
        if (!dst) continue;
        charge_pixel_op(L, ctx, static_cast<uint32_t>(npix));
        if (r == 0 && g == 0 && b == 0 && a == 0) {
            std::memset(dst, 0, npix * 4u);
        } else {
            for (int32_t y = 0; y < ctx->height; ++y) {
                for (int32_t x = 0; x < ctx->width; ++x) {
                    if (a >= kOpaqueAlphaThreshold && query_protected(ctx, x, y)) continue;
                    size_t off = (static_cast<size_t>(y) * static_cast<size_t>(ctx->width) + static_cast<size_t>(x)) * 4u;
                    dst[off + 0] = r;
                    dst[off + 1] = g;
                    dst[off + 2] = b;
                    dst[off + 3] = a;
                }
            }
        }
    }
    return 0;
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

static int l_canvas_pget(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int layer = parse_layer_arg(L, 1);
    int32_t x = luaL_checkinteger(L, 2);
    int32_t y = luaL_checkinteger(L, 3);
    charge_pixel_op(L, ctx);
    const uint8_t* src = ctx->layers[layer];
    if (!src || !is_in_bounds(ctx, x, y)) {
        lua_pushinteger(L, 0);
        lua_pushinteger(L, 0);
        lua_pushinteger(L, 0);
        lua_pushinteger(L, 0);
        return 4;
    }
    size_t off = (static_cast<size_t>(y) * static_cast<size_t>(ctx->width) + static_cast<size_t>(x)) * 4u;
    lua_pushinteger(L, src[off + 0]);
    lua_pushinteger(L, src[off + 1]);
    lua_pushinteger(L, src[off + 2]);
    lua_pushinteger(L, src[off + 3]);
    return 4;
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

// canvas.circle(layer, cx, cy, radius, r, g, b [, a, filled])
static int l_canvas_circle(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int layer = parse_layer_arg(L, 1);
    int32_t cx = luaL_checkinteger(L, 2);
    int32_t cy = luaL_checkinteger(L, 3);
    int32_t radius = luaL_checkinteger(L, 4);
    uint8_t r = clamp_u8(luaL_checkinteger(L, 5));
    uint8_t g = clamp_u8(luaL_checkinteger(L, 6));
    uint8_t b = clamp_u8(luaL_checkinteger(L, 7));
    uint8_t a = clamp_u8(luaL_optinteger(L, 8, 255));
    bool filled = luaL_optboolean(L, 9, 1) != 0;

    if (radius < 0) return 0;
    if (radius == 0) {
        write_pixel_checked(L, ctx, layer, cx, cy, r, g, b, a);
        return 0;
    }

    int32_t x = radius;
    int32_t y = 0;
    int32_t err = 1 - radius;

    while (x >= y) {
        if (filled) {
            write_hline_checked(L, ctx, layer, cx - x, cx + x, cy + y, r, g, b, a);
            if (y != 0) {
                write_hline_checked(L, ctx, layer, cx - x, cx + x, cy - y, r, g, b, a);
            }
            if (x != y) {
                write_hline_checked(L, ctx, layer, cx - y, cx + y, cy + x, r, g, b, a);
                write_hline_checked(L, ctx, layer, cx - y, cx + y, cy - x, r, g, b, a);
            }
        } else {
            write_pixel_checked(L, ctx, layer, cx + x, cy + y, r, g, b, a);
            write_pixel_checked(L, ctx, layer, cx - x, cy + y, r, g, b, a);
            if (y != 0) {
                write_pixel_checked(L, ctx, layer, cx + x, cy - y, r, g, b, a);
                write_pixel_checked(L, ctx, layer, cx - x, cy - y, r, g, b, a);
            }
            if (x != y) {
                write_pixel_checked(L, ctx, layer, cx + y, cy + x, r, g, b, a);
                write_pixel_checked(L, ctx, layer, cx - y, cy + x, r, g, b, a);
                if (y != 0) {
                    write_pixel_checked(L, ctx, layer, cx + y, cy - x, r, g, b, a);
                    write_pixel_checked(L, ctx, layer, cx - y, cy - x, r, g, b, a);
                }
            }
        }
        ++y;
        if (err < 0) {
            err += 2 * y + 1;
        } else {
            --x;
            err += 2 * (y - x) + 1;
        }
    }
    return 0;
}

// canvas.ellipse(layer, cx, cy, rx, ry, r, g, b [, a, filled])
static int l_canvas_ellipse(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int layer = parse_layer_arg(L, 1);
    int32_t cx = luaL_checkinteger(L, 2);
    int32_t cy = luaL_checkinteger(L, 3);
    int32_t rx = luaL_checkinteger(L, 4);
    int32_t ry = luaL_checkinteger(L, 5);
    uint8_t r = clamp_u8(luaL_checkinteger(L, 6));
    uint8_t g = clamp_u8(luaL_checkinteger(L, 7));
    uint8_t b = clamp_u8(luaL_checkinteger(L, 8));
    uint8_t a = clamp_u8(luaL_optinteger(L, 9, 255));
    bool filled = luaL_optboolean(L, 10, 1) != 0;

    if (rx < 0 || ry < 0) return 0;
    if (rx == 0 && ry == 0) {
        write_pixel_checked(L, ctx, layer, cx, cy, r, g, b, a);
        return 0;
    }
    if (rx == 0) {
        draw_bresenham(L, ctx, layer, cx, cy - ry, cx, cy + ry, r, g, b, a, 0, 0, 0);
        return 0;
    }
    if (ry == 0) {
        draw_bresenham(L, ctx, layer, cx - rx, cy, cx + rx, cy, r, g, b, a, 0, 0, 0);
        return 0;
    }

    int64_t rx2 = static_cast<int64_t>(rx) * static_cast<int64_t>(rx);
    int64_t ry2 = static_cast<int64_t>(ry) * static_cast<int64_t>(ry);
    int64_t x = 0;
    int64_t y = ry;
    int64_t px = 0;
    int64_t py = 2 * rx2 * y;
    int32_t last_fill_y = -1;

    auto emit_sym = [&](int32_t ex, int32_t ey) {
        if (filled) {
            if (ey != last_fill_y) {
                write_hline_checked(L, ctx, layer, cx - ex, cx + ex, cy + ey, r, g, b, a);
                if (ey != 0) {
                    write_hline_checked(L, ctx, layer, cx - ex, cx + ex, cy - ey, r, g, b, a);
                }
                last_fill_y = ey;
            }
        } else {
            write_pixel_checked(L, ctx, layer, cx + ex, cy + ey, r, g, b, a);
            if (ex != 0) write_pixel_checked(L, ctx, layer, cx - ex, cy + ey, r, g, b, a);
            if (ey != 0) {
                write_pixel_checked(L, ctx, layer, cx + ex, cy - ey, r, g, b, a);
                if (ex != 0) write_pixel_checked(L, ctx, layer, cx - ex, cy - ey, r, g, b, a);
            }
        }
    };

    // Region 1
    int64_t p = ry2 - (rx2 * ry) + (rx2 / 4);
    while (px < py) {
        if (!filled) emit_sym(static_cast<int32_t>(x), static_cast<int32_t>(y));
        ++x;
        px += 2 * ry2;
        if (p < 0) {
            p += ry2 + px;
        } else {
            if (filled) emit_sym(static_cast<int32_t>(x - 1), static_cast<int32_t>(y));
            --y;
            py -= 2 * rx2;
            p += ry2 + px - py;
        }
    }

    // Region 2
    p = ry2 * (x * x + x) + rx2 * (y - 1) * (y - 1) - rx2 * ry2;
    while (y >= 0) {
        emit_sym(static_cast<int32_t>(x), static_cast<int32_t>(y));
        --y;
        py -= 2 * rx2;
        if (p > 0) {
            p += rx2 - py;
        } else {
            ++x;
            px += 2 * ry2;
            p += rx2 - py + px;
        }
    }
    return 0;
}

// canvas.ring(layer, cx, cy, inner_r, outer_r, r, g, b [, a])
static int l_canvas_ring(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int layer = parse_layer_arg(L, 1);
    int32_t cx = luaL_checkinteger(L, 2);
    int32_t cy = luaL_checkinteger(L, 3);
    int32_t inner_r = std::max<int32_t>(0, luaL_checkinteger(L, 4));
    int32_t outer_r = luaL_checkinteger(L, 5);
    uint8_t r = clamp_u8(luaL_checkinteger(L, 6));
    uint8_t g = clamp_u8(luaL_checkinteger(L, 7));
    uint8_t b = clamp_u8(luaL_checkinteger(L, 8));
    uint8_t a = clamp_u8(luaL_optinteger(L, 9, 255));

    if (outer_r < 0 || outer_r < inner_r) return 0;
    int64_t in2 = static_cast<int64_t>(inner_r) * static_cast<int64_t>(inner_r);
    int64_t out2 = static_cast<int64_t>(outer_r) * static_cast<int64_t>(outer_r);

    int32_t x0 = std::max<int32_t>(0, cx - outer_r);
    int32_t x1 = std::min<int32_t>(ctx->width - 1, cx + outer_r);
    int32_t y0 = std::max<int32_t>(0, cy - outer_r);
    int32_t y1 = std::min<int32_t>(ctx->height - 1, cy + outer_r);

    for (int32_t py = y0; py <= y1; ++py) {
        int64_t dy = py - cy;
        for (int32_t px = x0; px <= x1; ++px) {
            int64_t dx = px - cx;
            int64_t d2 = dx * dx + dy * dy;
            if (d2 >= in2 && d2 <= out2) {
                write_pixel_checked(L, ctx, layer, px, py, r, g, b, a);
            } else {
                charge_pixel_op(L, ctx);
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

// canvas.outline_layer(src_layer, dst_layer, r, g, b [, a, connectivity])
static int l_canvas_outline_layer(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int src_layer = parse_layer_arg(L, 1);
    int dst_layer = parse_layer_arg(L, 2);
    uint8_t r = clamp_u8(luaL_checkinteger(L, 3));
    uint8_t g = clamp_u8(luaL_checkinteger(L, 4));
    uint8_t b = clamp_u8(luaL_checkinteger(L, 5));
    uint8_t a = clamp_u8(luaL_optinteger(L, 6, 255));
    int32_t conn = luaL_optinteger(L, 7, 4);

    const uint8_t* src = ctx->layers[src_layer];
    uint8_t* dst = ctx->layers[dst_layer];
    if (!src || !dst || ctx->width <= 0 || ctx->height <= 0) {
        return 0;
    }

    size_t npix = static_cast<size_t>(ctx->width) * static_cast<size_t>(ctx->height);
    charge_pixel_op(L, ctx, static_cast<uint32_t>(npix));

    std::vector<uint8_t> occ(npix, 0u);
    for (size_t i = 0; i < npix; ++i) {
        occ[i] = src[i * 4u + 3u] > 0u ? 1u : 0u;
    }

    auto has_occ = [&](int32_t x, int32_t y) -> bool {
        if (x < 0 || x >= ctx->width || y < 0 || y >= ctx->height) return false;
        return occ[static_cast<size_t>(y) * static_cast<size_t>(ctx->width) + static_cast<size_t>(x)] != 0u;
    };

    for (int32_t y = 0; y < ctx->height; ++y) {
        for (int32_t x = 0; x < ctx->width; ++x) {
            if (has_occ(x, y)) continue;
            bool adj = has_occ(x - 1, y) || has_occ(x + 1, y) || has_occ(x, y - 1) || has_occ(x, y + 1);
            if (!adj && conn == 8) {
                adj = has_occ(x - 1, y - 1) || has_occ(x + 1, y - 1) ||
                      has_occ(x - 1, y + 1) || has_occ(x + 1, y + 1);
            }
            if (adj) {
                write_pixel_checked(L, ctx, dst_layer, x, y, r, g, b, a);
            }
        }
    }
    return 0;
}

// canvas.remap_palette(layer, from_r, from_g, from_b, to_r, to_g, to_b [, to_a])
static int l_canvas_remap_palette(lua_State* L) {
    RunContext* ctx = &get_vm(L)->ctx;
    int layer = parse_layer_arg(L, 1);
    uint8_t fr = clamp_u8(luaL_checkinteger(L, 2));
    uint8_t fg = clamp_u8(luaL_checkinteger(L, 3));
    uint8_t fb = clamp_u8(luaL_checkinteger(L, 4));
    uint8_t tr = clamp_u8(luaL_checkinteger(L, 5));
    uint8_t tg = clamp_u8(luaL_checkinteger(L, 6));
    uint8_t tb = clamp_u8(luaL_checkinteger(L, 7));
    bool override_alpha = !lua_isnoneornil(L, 8);
    uint8_t ta = clamp_u8(luaL_optinteger(L, 8, 255));

    uint8_t* buf = ctx->layers[layer];
    if (!buf || ctx->width <= 0 || ctx->height <= 0) return 0;
    size_t npix = static_cast<size_t>(ctx->width) * static_cast<size_t>(ctx->height);
    charge_pixel_op(L, ctx, static_cast<uint32_t>(npix));

    for (size_t i = 0; i < npix; ++i) {
        size_t off = i * 4u;
        if (buf[off + 3] > 0 && buf[off + 0] == fr && buf[off + 1] == fg && buf[off + 2] == fb) {
            buf[off + 0] = tr;
            buf[off + 1] = tg;
            buf[off + 2] = tb;
            if (override_alpha) buf[off + 3] = ta;
        }
    }
    return 0;
}

// ---------- VFX command emitter (`fx.*`) ----------

static int32_t parse_slot_arg(lua_State* L, int idx) {
    if (lua_isnumber(L, idx)) {
        int s = luaL_checkinteger(L, idx);
        if (s < SS_LUAU_SLOT_SOURCE || s > SS_LUAU_SLOT_TARGET_ICON_TRAY) {
            luaL_argerror(L, idx, "slot index out of range (0..11)");
        }
        return s;
    }
    const char* name = luaL_checkstring(L, idx);
    if (ascii_ieq(name, "source") || ascii_ieq(name, "caster")) return SS_LUAU_SLOT_SOURCE;
    if (ascii_ieq(name, "target") || ascii_ieq(name, "victim")) return SS_LUAU_SLOT_TARGET;
    if (ascii_ieq(name, "board") || ascii_ieq(name, "stage") || ascii_ieq(name, "camera")) return SS_LUAU_SLOT_BOARD;
    if (ascii_ieq(name, "missile") || ascii_ieq(name, "bolt") || ascii_ieq(name, "projectile")) return SS_LUAU_SLOT_MISSILE;
    if (ascii_ieq(name, "source_base_card") || ascii_ieq(name, "caster_base_card")) return SS_LUAU_SLOT_SOURCE_BASE_CARD;
    if (ascii_ieq(name, "target_base_card") || ascii_ieq(name, "base_card") || ascii_ieq(name, "pedestal")) return SS_LUAU_SLOT_TARGET_BASE_CARD;
    if (ascii_ieq(name, "source_attack") || ascii_ieq(name, "source_attack_badge") || ascii_ieq(name, "source_attack_icon")) return SS_LUAU_SLOT_SOURCE_ATTACK;
    if (ascii_ieq(name, "target_attack") || ascii_ieq(name, "attack_badge") || ascii_ieq(name, "attack_icon")) return SS_LUAU_SLOT_TARGET_ATTACK;
    if (ascii_ieq(name, "source_health") || ascii_ieq(name, "source_health_badge") || ascii_ieq(name, "source_health_icon")) return SS_LUAU_SLOT_SOURCE_HEALTH;
    if (ascii_ieq(name, "target_health") || ascii_ieq(name, "health_badge") || ascii_ieq(name, "health_icon")) return SS_LUAU_SLOT_TARGET_HEALTH;
    if (ascii_ieq(name, "source_icon_tray") || ascii_ieq(name, "source_status_icons")) return SS_LUAU_SLOT_SOURCE_ICON_TRAY;
    if (ascii_ieq(name, "target_icon_tray") || ascii_ieq(name, "icon_tray") || ascii_ieq(name, "status_icons")) return SS_LUAU_SLOT_TARGET_ICON_TRAY;
    luaL_argerror(L, idx, "slot must be 'source', 'target', 'board', 'missile', or a '[source_|target_]{base_card|attack|health|icon_tray}' socket");
    return SS_LUAU_SLOT_TARGET;
}

static uint32_t parse_rgba_arg(lua_State* L, int idx, uint32_t fallback = 0xFFFFFFFFu) {
    if (lua_isnoneornil(L, idx)) return fallback;
    if (lua_isnumber(L, idx)) {
        double v = lua_tonumber(L, idx);
        if (v < 0.0) return 0u;
        if (v > 4294967295.0) return 0xFFFFFFFFu;
        return static_cast<uint32_t>(v);
    }
    if (lua_isstring(L, idx)) {
        uint32_t parsed = fallback;
        if (!parse_hex_rgba(lua_tostring(L, idx), &parsed)) {
            luaL_argerror(L, idx, "invalid hex color (expected '#RRGGBB' or '#RRGGBBAA')");
        }
        return parsed;
    }
    if (lua_istable(L, idx)) {
        auto get_comp = [&](int arr_idx, const char* key, int def_val) -> uint8_t {
            lua_getfield(L, idx, key);
            if (lua_isnumber(L, -1)) {
                int v = static_cast<int>(lua_tonumber(L, -1));
                lua_pop(L, 1);
                return clamp_u8(v);
            }
            lua_pop(L, 1);
            lua_rawgeti(L, idx, arr_idx);
            if (lua_isnumber(L, -1)) {
                int v = static_cast<int>(lua_tonumber(L, -1));
                lua_pop(L, 1);
                return clamp_u8(v);
            }
            lua_pop(L, 1);
            return clamp_u8(def_val);
        };
        uint8_t r = get_comp(1, "r", 255);
        uint8_t g = get_comp(2, "g", 255);
        uint8_t b = get_comp(3, "b", 255);
        uint8_t a = get_comp(4, "a", 255);
        return (static_cast<uint32_t>(r) << 24u) |
               (static_cast<uint32_t>(g) << 16u) |
               (static_cast<uint32_t>(b) << 8u)  |
               static_cast<uint32_t>(a);
    }
    luaL_argerror(L, idx, "color must be '#RRGGBB[AA]', 0xRRGGBBAA, or {r,g,b[,a]}");
    return fallback;
}

static SsLuauVfxCmd* alloc_vfx_cmd(lua_State* L, int32_t cmd_type, int32_t slot, int32_t delay_ms) {
    RunContext* ctx = &get_vm(L)->ctx;
    if (!ctx->out_cmds || ctx->cmd_count >= ctx->max_cmds) {
        ctx->overflow = true;
        luaL_error(L, "VFX command budget exceeded");
        return nullptr;
    }
    SsLuauVfxCmd* cmd = &ctx->out_cmds[ctx->cmd_count++];
    std::memset(cmd, 0, sizeof(SsLuauVfxCmd));
    cmd->cmd_type = cmd_type;
    cmd->target_slot = slot;
    cmd->delay_ms = std::max<int32_t>(0, delay_ms);
    return cmd;
}

// fx.play_anim(slot, tag_name [, loop_bool, delay_ms])
static int l_fx_play_anim(lua_State* L) {
    int32_t slot = parse_slot_arg(L, 1);
    const char* tag = luaL_checkstring(L, 2);
    int32_t loop_flag = lua_isnoneornil(L, 3) ? -1 : (lua_toboolean(L, 3) ? 1 : 0);
    int32_t delay_ms = luaL_optinteger(L, 4, 0);
    if (SsLuauVfxCmd* cmd = alloc_vfx_cmd(L, SS_LUAU_CMD_PLAY_ANIM, slot, delay_ms)) {
        cmd->i0 = loop_flag;
        copy_cstr_trunc(cmd->str_arg, sizeof(cmd->str_arg), tag);
    }
    return 0;
}

// fx.play_clip(slot, clip_name [, fps, scale, offset_x_px, offset_y_px, delay_ms])
static int l_fx_play_clip(lua_State* L) {
    int32_t slot = parse_slot_arg(L, 1);
    const char* clip = luaL_checkstring(L, 2);
    float fps = static_cast<float>(luaL_optnumber(L, 3, 12.0));
    float scale = static_cast<float>(luaL_optnumber(L, 4, 1.0));
    float ox = static_cast<float>(luaL_optnumber(L, 5, 0.0));
    float oy = static_cast<float>(luaL_optnumber(L, 6, 0.0));
    int32_t delay_ms = luaL_optinteger(L, 7, 0);
    if (SsLuauVfxCmd* cmd = alloc_vfx_cmd(L, SS_LUAU_CMD_PLAY_CLIP, slot, delay_ms)) {
        cmd->f0 = fps > 0.1f ? fps : 12.0f;
        cmd->f1 = scale > 0.01f ? scale : 1.0f;
        cmd->f2 = ox;
        cmd->f3 = oy;
        copy_cstr_trunc(cmd->str_arg, sizeof(cmd->str_arg), clip);
    }
    return 0;
}

// fx.punch_scale(slot, sx, sy, duration_sec [, vibrato, elasticity, delay_ms])
static int l_fx_punch_scale(lua_State* L) {
    int32_t slot = parse_slot_arg(L, 1);
    float sx = static_cast<float>(luaL_checknumber(L, 2));
    float sy = static_cast<float>(luaL_checknumber(L, 3));
    float dur = static_cast<float>(luaL_checknumber(L, 4));
    int32_t vibrato = luaL_optinteger(L, 5, 6);
    float elasticity = static_cast<float>(luaL_optnumber(L, 6, 0.5));
    int32_t delay_ms = luaL_optinteger(L, 7, 0);
    if (SsLuauVfxCmd* cmd = alloc_vfx_cmd(L, SS_LUAU_CMD_PUNCH_SCALE, slot, delay_ms)) {
        cmd->f0 = sx;
        cmd->f1 = sy;
        cmd->f2 = std::max(0.02f, dur);
        cmd->f3 = elasticity;
        cmd->i0 = std::max<int32_t>(1, vibrato);
    }
    return 0;
}

// fx.shake_px(slot, amp_x_px, amp_y_px, duration_sec [, freq_hz, delay_ms])
static int l_fx_shake_px(lua_State* L) {
    int32_t slot = parse_slot_arg(L, 1);
    float ax = static_cast<float>(luaL_checknumber(L, 2));
    float ay = static_cast<float>(luaL_checknumber(L, 3));
    float dur = static_cast<float>(luaL_checknumber(L, 4));
    float freq = static_cast<float>(luaL_optnumber(L, 5, 20.0));
    int32_t delay_ms = luaL_optinteger(L, 6, 0);
    if (SsLuauVfxCmd* cmd = alloc_vfx_cmd(L, SS_LUAU_CMD_SHAKE_PX, slot, delay_ms)) {
        cmd->f0 = ax;
        cmd->f1 = ay;
        cmd->f2 = std::max(0.02f, dur);
        cmd->f3 = std::max(1.0f, freq);
    }
    return 0;
}

// fx.move_arc_px(slot, dx_px, dy_px, arc_height_px, duration_sec [, ease_name, return_to_origin, delay_ms])
static int l_fx_move_arc_px(lua_State* L) {
    int32_t slot = parse_slot_arg(L, 1);
    float dx = static_cast<float>(luaL_checknumber(L, 2));
    float dy = static_cast<float>(luaL_checknumber(L, 3));
    float arc_h = static_cast<float>(luaL_checknumber(L, 4));
    float dur = static_cast<float>(luaL_checknumber(L, 5));
    int32_t ease_code = SS_LUAU_EASE_OUT_QUAD;
    if (!lua_isnoneornil(L, 6)) {
        ease_code = lua_isnumber(L, 6) ? luaL_checkinteger(L, 6) : parse_ease_code(luaL_checkstring(L, 6));
    }
    int32_t ret_origin = luaL_optboolean(L, 7, 1);
    int32_t delay_ms = luaL_optinteger(L, 8, 0);
    if (SsLuauVfxCmd* cmd = alloc_vfx_cmd(L, SS_LUAU_CMD_MOVE_ARC_PX, slot, delay_ms)) {
        cmd->f0 = dx;
        cmd->f1 = dy;
        cmd->f2 = arc_h;
        cmd->f3 = std::max(0.02f, dur);
        cmd->i0 = ease_code;
        cmd->i1 = ret_origin ? 1 : 0;
    }
    return 0;
}

// fx.flash_color(slot, color, duration_sec [, intensity, delay_ms])
static int l_fx_flash_color(lua_State* L) {
    int32_t slot = parse_slot_arg(L, 1);
    uint32_t rgba = parse_rgba_arg(L, 2, 0xFFFFFFFFu);
    float dur = static_cast<float>(luaL_checknumber(L, 3));
    float intensity = static_cast<float>(luaL_optnumber(L, 4, 1.0));
    int32_t delay_ms = luaL_optinteger(L, 5, 0);
    if (SsLuauVfxCmd* cmd = alloc_vfx_cmd(L, SS_LUAU_CMD_FLASH_COLOR, slot, delay_ms)) {
        cmd->rgba = rgba;
        cmd->f0 = std::max(0.02f, dur);
        cmd->f1 = std::clamp(intensity, 0.0f, 1.0f);
    }
    return 0;
}

// fx.set_outline(slot, color, duration_sec [, pulse_hz, delay_ms])
static int l_fx_set_outline(lua_State* L) {
    int32_t slot = parse_slot_arg(L, 1);
    uint32_t rgba = parse_rgba_arg(L, 2, 0xFFD84DFFu);
    float dur = static_cast<float>(luaL_checknumber(L, 3));
    float pulse_hz = static_cast<float>(luaL_optnumber(L, 4, 0.0));
    int32_t delay_ms = luaL_optinteger(L, 5, 0);
    if (SsLuauVfxCmd* cmd = alloc_vfx_cmd(L, SS_LUAU_CMD_SET_OUTLINE, slot, delay_ms)) {
        cmd->rgba = rgba;
        cmd->f0 = std::max(0.0f, dur);
        cmd->f1 = std::max(0.0f, pulse_hz);
    }
    return 0;
}

// fx.shockwave(slot, radius_scale, duration_sec [, color, delay_ms])
static int l_fx_shockwave(lua_State* L) {
    int32_t slot = parse_slot_arg(L, 1);
    float scale = static_cast<float>(luaL_optnumber(L, 2, 1.35));
    float dur = static_cast<float>(luaL_optnumber(L, 3, 0.42));
    uint32_t rgba = parse_rgba_arg(L, 4, 0xFFFFFFFFu);
    int32_t delay_ms = luaL_optinteger(L, 5, 0);
    if (SsLuauVfxCmd* cmd = alloc_vfx_cmd(L, SS_LUAU_CMD_SHOCKWAVE, slot, delay_ms)) {
        cmd->f0 = std::max(0.1f, scale);
        cmd->f1 = std::max(0.05f, dur);
        cmd->rgba = rgba;
    }
    return 0;
}

// fx.burst_particles(slot, count [, node_name, delay_ms])
static int l_fx_burst_particles(lua_State* L) {
    int32_t slot = parse_slot_arg(L, 1);
    int32_t count = luaL_checkinteger(L, 2);
    const char* node = luaL_optstring(L, 3, "");
    int32_t delay_ms = luaL_optinteger(L, 4, 0);
    if (SsLuauVfxCmd* cmd = alloc_vfx_cmd(L, SS_LUAU_CMD_BURST_PARTICLES, slot, delay_ms)) {
        cmd->i0 = std::clamp<int32_t>(count, 1, 256);
        copy_cstr_trunc(cmd->str_arg, sizeof(cmd->str_arg), node);
    }
    return 0;
}

// fx.apply_status(slot, status_id, duration_sec [, primary_color, delay_ms])
static int l_fx_apply_status(lua_State* L) {
    int32_t slot = parse_slot_arg(L, 1);
    const char* status_id = luaL_checkstring(L, 2);
    float dur = static_cast<float>(luaL_optnumber(L, 3, 0.75));
    uint32_t rgba = parse_rgba_arg(L, 4, 0u);
    int32_t delay_ms = luaL_optinteger(L, 5, 0);
    if (SsLuauVfxCmd* cmd = alloc_vfx_cmd(L, SS_LUAU_CMD_APPLY_STATUS, slot, delay_ms)) {
        cmd->f0 = std::max(0.05f, dur);
        cmd->rgba = rgba;
        copy_cstr_trunc(cmd->str_arg, sizeof(cmd->str_arg), status_id);
    }
    return 0;
}

// fx.camera_shake_px(amp_px, duration_sec [, freq_hz, delay_ms])
static int l_fx_camera_shake_px(lua_State* L) {
    float amp = static_cast<float>(luaL_checknumber(L, 1));
    float dur = static_cast<float>(luaL_checknumber(L, 2));
    float freq = static_cast<float>(luaL_optnumber(L, 3, 24.0));
    int32_t delay_ms = luaL_optinteger(L, 4, 0);
    if (SsLuauVfxCmd* cmd = alloc_vfx_cmd(L, SS_LUAU_CMD_CAMERA_SHAKE_PX, SS_LUAU_SLOT_BOARD, delay_ms)) {
        cmd->f0 = std::max(0.0f, amp);
        cmd->f1 = std::max(0.02f, dur);
        cmd->f2 = std::max(1.0f, freq);
    }
    return 0;
}

static const luaL_Reg kRngLib[] = {
    {"next_u32", l_rng_next_u32},
    {"int",      l_rng_int},
    {"float",    l_rng_float},
    {"chance",   l_rng_chance},
    {"reseed",   l_rng_reseed},
    {nullptr,    nullptr},
};

static const luaL_Reg kEaseLib[] = {
    {"eval",  l_ease_eval},
    {nullptr, nullptr},
};

static const luaL_Reg kCanvasLib[] = {
    {"width",         l_canvas_width},
    {"height",        l_canvas_height},
    {"tick",          l_canvas_tick},
    {"frame_count",   l_canvas_frame_count},
    {"seed",          l_canvas_seed},
    {"is_ink",        l_canvas_is_ink},
    {"is_protected",  l_canvas_is_protected},
    {"clear",         l_canvas_clear},
    {"pset",          l_canvas_pset},
    {"pget",          l_canvas_pget},
    {"line",          l_canvas_line},
    {"bow",           l_canvas_bow},
    {"rect",          l_canvas_rect},
    {"circle",        l_canvas_circle},
    {"ellipse",       l_canvas_ellipse},
    {"ring",          l_canvas_ring},
    {"dither",        l_canvas_dither},
    {"outline",       l_canvas_outline},
    {"outline_layer", l_canvas_outline_layer},
    {"remap_palette", l_canvas_remap_palette},
    {nullptr,         nullptr},
};

static const luaL_Reg kFxMethods[] = {
    {"play_anim",       l_fx_play_anim},
    {"play_clip",       l_fx_play_clip},
    {"punch_scale",     l_fx_punch_scale},
    {"shake_px",        l_fx_shake_px},
    {"move_arc_px",     l_fx_move_arc_px},
    {"flash_color",     l_fx_flash_color},
    {"set_outline",     l_fx_set_outline},
    {"shockwave",       l_fx_shockwave},
    {"burst_particles", l_fx_burst_particles},
    {"apply_status",    l_fx_apply_status},
    {"camera_shake_px", l_fx_camera_shake_px},
    {nullptr,           nullptr},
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

    static const char* kStripGlobals[] = {
        "collectgarbage", "dofile", "loadfile", "loadstring", "getfenv", "setfenv", nullptr
    };
    for (const char** g = kStripGlobals; *g != nullptr; ++g) {
        lua_pushnil(L);
        lua_setglobal(L, *g);
    }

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

    luaL_register(L, "ease", kEaseLib);
    lua_pop(L, 1);

    luaL_register(L, "canvas", kCanvasLib);
    lua_pop(L, 1);

    luaL_sandbox(L);
    return 0;
}

struct ProtectedRunArgs {
    SsLuauVm* vm;
    const uint8_t* bytecode;
    size_t bytecode_len;
    const SsLuauEventContext* evt_ctx;
    uint8_t* out_frames_rgba;
    int32_t load_failed;
    char err_msg[256];
};

static int l_run_status_protected(lua_State* L) {
    auto* args = static_cast<ProtectedRunArgs*>(lua_touserdata(L, 1));
    SsLuauVm* vm = args->vm;

    lua_State* T = lua_newthread(L);
    luaL_sandboxthread(T);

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

#ifdef SS_LUAU_CLI
    const int root = coverage::retain(T);
#endif
    int pcall_rc = lua_pcall(T, 0, 1, 0);
    if (pcall_rc == LUA_OK && lua_isfunction(T, -1)) {
        pcall_rc = lua_pcall(T, 0, 0, 0);
    }
#ifdef SS_LUAU_CLI
    if (pcall_rc == LUA_OK) coverage::finish(T, root);
#endif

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

static void alpha_over_rgba(uint8_t* dst, const uint8_t* src, size_t pixel_count) {
    for (size_t i = 0; i < pixel_count; ++i) {
        size_t off = i * 4u;
        uint32_t sa = src[off + 3];
        if (sa == 0u) continue;
        if (sa == 255u || dst[off + 3] == 0u) {
            dst[off + 0] = src[off + 0];
            dst[off + 1] = src[off + 1];
            dst[off + 2] = src[off + 2];
            dst[off + 3] = static_cast<uint8_t>(sa);
            continue;
        }
        uint32_t da = dst[off + 3];
        uint32_t inv_sa = 255u - sa;
        uint32_t out_a_255 = sa * 255u + da * inv_sa; // scaled by 255
        uint32_t out_a = (out_a_255 + 127u) / 255u;
        if (out_a == 0u) continue;
        uint32_t r_num = src[off + 0] * sa * 255u + dst[off + 0] * da * inv_sa;
        uint32_t g_num = src[off + 1] * sa * 255u + dst[off + 1] * da * inv_sa;
        uint32_t b_num = src[off + 2] * sa * 255u + dst[off + 2] * da * inv_sa;
        dst[off + 0] = clamp_u8(static_cast<int32_t>((r_num + out_a_255 / 2u) / out_a_255));
        dst[off + 1] = clamp_u8(static_cast<int32_t>((g_num + out_a_255 / 2u) / out_a_255));
        dst[off + 2] = clamp_u8(static_cast<int32_t>((b_num + out_a_255 / 2u) / out_a_255));
        dst[off + 3] = clamp_u8(static_cast<int32_t>(out_a));
    }
}

static int l_run_sprite_protected(lua_State* L) {
    auto* args = static_cast<ProtectedRunArgs*>(lua_touserdata(L, 1));
    SsLuauVm* vm = args->vm;
    const int32_t W = vm->ctx.width;
    const int32_t H = vm->ctx.height;
    const int32_t N = vm->ctx.frame_count;
    const size_t cel_pixels = static_cast<size_t>(W) * static_cast<size_t>(H);
    const size_t cel_bytes = cel_pixels * 4u;

    lua_State* T = lua_newthread(L);
    luaL_sandboxthread(T);

    lua_pushinteger(T, W);
    lua_setglobal(T, "width");
    lua_pushinteger(T, H);
    lua_setglobal(T, "height");
    lua_pushinteger(T, N);
    lua_setglobal(T, "frame_count");
    lua_pushinteger(T, 0);
    lua_setglobal(T, "tick");
    lua_pushinteger(T, 0);
    lua_setglobal(T, "frame_idx");
    lua_pushnumber(T, static_cast<double>(vm->ctx.seed));
    lua_setglobal(T, "seed");

    int load_rc = luau_load(T, "@sprite_program",
                            reinterpret_cast<const char*>(args->bytecode),
                            args->bytecode_len, 0);
    if (load_rc != 0) {
        args->load_failed = 1;
        const char* msg = lua_tostring(T, -1);
        write_err(args->err_msg, sizeof(args->err_msg), msg ? msg : "Failed to load Luau sprite bytecode");
        return 0;
    }

    std::memset(vm->ctx.layers[0], 0, cel_bytes);
    std::memset(vm->ctx.layers[1], 0, cel_bytes);
    std::memset(vm->ctx.layers[2], 0, cel_bytes);

#ifdef SS_LUAU_CLI
    const int root = coverage::retain(T);
#endif
    int pcall_rc = lua_pcall(T, 0, 1, 0);
    if (pcall_rc != LUA_OK) {
        if (pcall_rc != LUA_ERRMEM) {
            const char* msg = lua_tostring(T, -1);
            write_err(args->err_msg, sizeof(args->err_msg), msg ? msg : "Luau sprite runtime error");
        }
        lua_pushinteger(L, pcall_rc);
        return 1;
    }

    // Resolve callback function on top of T stack: returned fn, returned table.draw_sprite/draw, or global draw_sprite
    bool has_callback = false;
    if (lua_isfunction(T, -1)) {
        has_callback = true;
    } else if (lua_istable(T, -1)) {
        lua_getfield(T, -1, "draw_sprite");
        if (!lua_isfunction(T, -1)) {
            lua_pop(T, 1);
            lua_getfield(T, -1, "draw");
        }
        if (lua_isfunction(T, -1)) {
            lua_remove(T, -2);
            has_callback = true;
        } else {
            lua_pop(T, 2);
        }
    } else {
        lua_pop(T, 1);
    }

    if (!has_callback) {
        lua_getglobal(T, "draw_sprite");
        if (lua_isfunction(T, -1)) {
            has_callback = true;
        } else {
            lua_pop(T, 1);
        }
    }

    for (int32_t f = 0; f < N; ++f) {
        vm->ctx.tick = f;
        vm->ctx.rng.seed(static_cast<uint64_t>(vm->ctx.seed) ^ (static_cast<uint64_t>(f) * 0x9E3779B9ULL));

        lua_pushinteger(T, f);
        lua_setglobal(T, "tick");
        lua_pushinteger(T, f);
        lua_setglobal(T, "frame_idx");

        if (has_callback) {
            std::memset(vm->ctx.layers[0], 0, cel_bytes);
            std::memset(vm->ctx.layers[1], 0, cel_bytes);
            std::memset(vm->ctx.layers[2], 0, cel_bytes);

            lua_pushvalue(T, -1); // duplicate callback function
            lua_pushinteger(T, f);
            lua_pushinteger(T, N);
            pcall_rc = lua_pcall(T, 2, 0, 0);
            if (pcall_rc != LUA_OK) {
                if (pcall_rc != LUA_ERRMEM) {
                    const char* msg = lua_tostring(T, -1);
                    write_err(args->err_msg, sizeof(args->err_msg), msg ? msg : "Luau sprite callback error");
                }
                lua_pushinteger(L, pcall_rc);
                return 1;
            }
        } else if (f > 0) {
            // Top-level imperative script without draw_sprite: re-evaluate chunk per cel after cel 0
            std::memset(vm->ctx.layers[0], 0, cel_bytes);
            std::memset(vm->ctx.layers[1], 0, cel_bytes);
            std::memset(vm->ctx.layers[2], 0, cel_bytes);
            if (luau_load(T, "@sprite_program",
                          reinterpret_cast<const char*>(args->bytecode),
                          args->bytecode_len, 0) != 0) {
                args->load_failed = 1;
                return 0;
            }
#ifdef SS_LUAU_CLI
            const int cel = coverage::retain(T);
#endif
            pcall_rc = lua_pcall(T, 0, 0, 0);
#ifdef SS_LUAU_CLI
            coverage::finish(T, cel);
#endif
            if (pcall_rc != LUA_OK) {
                if (pcall_rc != LUA_ERRMEM) {
                    const char* msg = lua_tostring(T, -1);
                    write_err(args->err_msg, sizeof(args->err_msg), msg ? msg : "Luau sprite frame error");
                }
                lua_pushinteger(L, pcall_rc);
                return 1;
            }
        }

        uint8_t* dst_cel = args->out_frames_rgba + static_cast<size_t>(f) * cel_bytes;
        std::memset(dst_cel, 0, cel_bytes);
        alpha_over_rgba(dst_cel, vm->ctx.layers[0], cel_pixels);
        alpha_over_rgba(dst_cel, vm->ctx.layers[1], cel_pixels);
        alpha_over_rgba(dst_cel, vm->ctx.layers[2], cel_pixels);
    }

#ifdef SS_LUAU_CLI
    coverage::finish(T, root);
#endif
    lua_pushinteger(L, LUA_OK);
    return 1;
}

static const char* phase_to_name(int32_t phase) {
    switch (phase) {
        case SS_LUAU_PHASE_CAST:        return "cast";
        case SS_LUAU_PHASE_FLIGHT_TICK: return "flight_tick";
        case SS_LUAU_PHASE_IMPACT:      return "impact";
        case SS_LUAU_PHASE_STATUS_TICK: return "status_tick";
        case SS_LUAU_PHASE_DEATH:       return "death";
        default:                        return "impact";
    }
}

static void push_actor_table(lua_State* T, const SsLuauActorInfo& a, bool freeze = true) {
    lua_createtable(T, 0, 10);
    lua_pushinteger(T, a.entity_id);       lua_setfield(T, -2, "entity_id");
    lua_pushinteger(T, a.attack);          lua_setfield(T, -2, "attack");
    lua_pushinteger(T, a.hp);              lua_setfield(T, -2, "hp");
    lua_pushinteger(T, a.max_hp);          lua_setfield(T, -2, "max_hp");
    lua_pushboolean(T, a.is_hero != 0);    lua_setfield(T, -2, "is_hero");
    lua_pushboolean(T, a.is_friendly != 0);lua_setfield(T, -2, "is_friendly");
    lua_pushinteger(T, a.width_px);        lua_setfield(T, -2, "width_px");
    lua_pushinteger(T, a.height_px);       lua_setfield(T, -2, "height_px");
    lua_pushstring(T, a.card_id);          lua_setfield(T, -2, "card_id");
    lua_pushstring(T, a.hero_class);       lua_setfield(T, -2, "hero_class");
    if (freeze) lua_setreadonly(T, -1, 1);
}

#include "vfx_plan.inl"

static void push_event_and_fx_tables(lua_State* T, const SsLuauEventContext& e) {
    // evt table
    lua_createtable(T, 0, 11);
    lua_pushstring(T, phase_to_name(e.phase));  lua_setfield(T, -2, "phase");
    lua_pushinteger(T, e.phase);                lua_setfield(T, -2, "phase_id");
    lua_pushinteger(T, e.tick);                 lua_setfield(T, -2, "tick");
    lua_pushnumber(T, e.progress);              lua_setfield(T, -2, "progress");
    lua_pushnumber(T, static_cast<double>(e.seed)); lua_setfield(T, -2, "seed");
    lua_pushinteger(T, e.damage);               lua_setfield(T, -2, "damage");
    lua_pushinteger(T, e.target_index);         lua_setfield(T, -2, "target_index");
    lua_pushinteger(T, e.target_count);         lua_setfield(T, -2, "target_count");
    lua_pushstring(T, e.spell_card_id);         lua_setfield(T, -2, "spell_card_id");
    push_actor_table(T, e.source);              lua_setfield(T, -2, "source");
    push_actor_table(T, e.target);              lua_setfield(T, -2, "target");
    lua_setreadonly(T, -1, 1);

    // fx table
    lua_createtable(T, 0, 12);
    for (const luaL_Reg* fn = kFxMethods; fn->func != nullptr; ++fn) {
        lua_pushcfunction(T, fn->func, fn->name);
        lua_setfield(T, -2, fn->name);
    }
    lua_setreadonly(T, -1, 1);
}

static int l_run_vfx_event_protected(lua_State* L) {
    auto* args = static_cast<ProtectedRunArgs*>(lua_touserdata(L, 1));
    auto& ctx = args->vm->ctx;
    const char* phase_key = ctx.plan ? plan_hooks[ctx.plan->hook] : phase_to_name(args->evt_ctx->phase);

    lua_State* T = lua_newthread(L);
    luaL_sandboxthread(T);

    int load_rc = luau_load(T, "@vfx_choreography",
                            reinterpret_cast<const char*>(args->bytecode),
                            args->bytecode_len, 0);
    if (load_rc != 0) {
        args->load_failed = 1;
        const char* msg = lua_tostring(T, -1);
        write_err(args->err_msg, sizeof(args->err_msg), msg ? msg : "Failed to load Luau VFX bytecode");
        return 0;
    }

#ifdef SS_LUAU_CLI
    const int root = coverage::retain(T);
#endif
    int pcall_rc = lua_pcall(T, 0, 1, 0);
    if (pcall_rc != LUA_OK) {
        if (pcall_rc != LUA_ERRMEM) {
            const char* msg = lua_tostring(T, -1);
            write_err(args->err_msg, sizeof(args->err_msg), msg ? msg : "Luau VFX init error");
        }
        lua_pushinteger(L, pcall_rc);
        return 1;
    }

    bool found_handler = false;
    if (ctx.plan && !lua_istable(T, -1)) {
        write_err(args->err_msg, sizeof(args->err_msg), "Plan must return a table of named hooks");
        lua_pushinteger(L, LUA_ERRRUN);
        return 1;
    }
    if (lua_isfunction(T, -1)) {
        found_handler = true;
    } else if (lua_istable(T, -1)) {
        if (ctx.plan) {
            lua_pushnil(T);
            while (lua_next(T, -2)) {
                int i = 0;
                const char* key = lua_type(T, -2) == LUA_TSTRING ? lua_tostring(T, -2) : "";
                while (i < 4 && std::strcmp(plan_hooks[i], key)) ++i;
                if (i == 4 || static_cast<size_t>(lua_objlen(T, -2)) != std::strlen(key) || !lua_isfunction(T, -1)) {
                    write_err(args->err_msg, sizeof(args->err_msg), "Unknown plan hook or non-function export");
                    lua_pushinteger(L, LUA_ERRRUN);
                    return 1;
                }
                ctx.hooks |= 1u << i;
                lua_pop(T, 1);
            }
            if (!ctx.hooks) {
                write_err(args->err_msg, sizeof(args->err_msg), "Empty VFX plan");
                lua_pushinteger(L, LUA_ERRRUN);
                return 1;
            }
            if (!(ctx.hooks & (1u << ctx.plan->hook))) {
                lua_pushinteger(L, LUA_OK);
                return 1;
            }
        }
        else {
            bool known = false;
            for (int key=0; key<=5; ++key) {
                lua_rawgetfield(T,-1,key==5 ? "on_event" : phase_to_name(key));
                known |= lua_isfunction(T,-1);
                lua_pop(T,1);
            }
            if (!known) {
                write_err(args->err_msg,sizeof(args->err_msg),"No recognized v2 event hook");
                lua_pushinteger(L,LUA_ERRRUN);
                return 1;
            }
        }
        // First look for specific phase key (e.g. `{ cast = ..., impact = ... }`), then `on_event`
        lua_rawgetfield(T, -1, phase_key);
        if (lua_isfunction(T, -1)) {
            lua_remove(T, -2);
            found_handler = true;
        } else {
            lua_pop(T, 1);
            lua_rawgetfield(T, -1, "on_event");
            if (lua_isfunction(T, -1)) {
                lua_remove(T, -2);
                found_handler = true;
            } else {
                lua_pop(T, 2);
            }
        }
    } else {
        lua_pop(T, 1);
    }

    if (!found_handler) {
        lua_getglobal(T, phase_key);
        if (lua_isfunction(T, -1)) {
            found_handler = true;
        } else {
            lua_pop(T, 1);
            lua_getglobal(T, "on_event");
            if (lua_isfunction(T, -1)) {
                found_handler = true;
            } else {
                lua_pop(T, 1);
            }
        }
    }

    if (found_handler) {
#ifdef SS_LUAU_CLI
        if (!ctx.plan) coverage::sawEventHandler = true;
#endif
        if (ctx.plan) push_plan_tables(T, ctx);
        else push_event_and_fx_tables(T, *args->evt_ctx);
        pcall_rc = lua_pcall(T, 2, 0, 0);
        if (pcall_rc != LUA_OK) {
            if (pcall_rc != LUA_ERRMEM) {
                const char* msg = lua_tostring(T, -1);
                write_err(args->err_msg, sizeof(args->err_msg), msg ? msg : "Luau VFX handler error");
            }
            lua_pushinteger(L, pcall_rc);
            return 1;
        }
    }

#ifdef SS_LUAU_CLI
    coverage::finish(T, root);
#endif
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

static int32_t dispatch_protected_call(
    SsLuauVm* vm,
    lua_CFunction runner,
    const char* debug_name,
    ProtectedRunArgs* run_args,
    char* err_buf,
    size_t err_cap) {
    vm->alloc.oom_hit = false;

    lua_State* L = vm->L;
    int saved_top = lua_gettop(L);

    lua_Callbacks* cbs = lua_callbacks(L);
    cbs->userdata = vm;
    cbs->interrupt = ss_interrupt_cb;

    int32_t result = SS_LUAU_OK;

    lua_pushcfunction(L, runner, debug_name);
    lua_pushlightuserdata(L, run_args);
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
    } else if (run_args->load_failed) {
        write_err(err_buf, err_cap, run_args->err_msg[0] ? run_args->err_msg : "Failed to load Luau bytecode");
        result = SS_LUAU_ERR_LOAD;
    } else {
        int inner_rc = lua_tointeger(L, -1);
        if (inner_rc == LUA_ERRMEM) {
            write_err(err_buf, err_cap, "VM heap memory budget exceeded");
            result = SS_LUAU_ERR_MEMORY_LIMIT;
        } else if (inner_rc != LUA_OK) {
            write_err(err_buf, err_cap, run_args->err_msg[0] ? run_args->err_msg : "Luau runtime error");
            result = SS_LUAU_ERR_RUNTIME;
        }
    }

    lua_settop(L, saved_top);
    lua_gc(L, LUA_GCCOLLECT, 0);
    return result;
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

    vm->ctx = RunContext{};
    vm->ctx.width = width;
    vm->ctx.height = height;
    vm->ctx.ink_mask = ink_mask;
    vm->ctx.protected_mask = protected_mask;
    vm->ctx.tick = tick;
    vm->ctx.frame_count = 1;
    vm->ctx.seed = seed;
    vm->ctx.layers[0] = out_back_rgba;
    vm->ctx.layers[1] = out_front_rgba;
    vm->ctx.layers[2] = out_contour_rgba;
    vm->ctx.max_vm_insns = max_vm_insns;
    vm->ctx.max_pixel_ops = max_pixel_ops;
    vm->ctx.rng.seed(static_cast<uint64_t>(seed));

    ProtectedRunArgs run_args{};
    run_args.vm = vm;
    run_args.bytecode = bytecode;
    run_args.bytecode_len = bytecode_len;

    int32_t result = dispatch_protected_call(
        vm, l_run_status_protected, "run_status_protected", &run_args, err_buf, err_cap);

    if (result != SS_LUAU_OK) {
        clear_outputs(width, height, out_back_rgba, out_front_rgba, out_contour_rgba);
    }

    return result;
}

SS_LUAU_API int32_t ss_luau_run_sprite_program(
    SsLuauVm* vm,
    const uint8_t* bytecode,
    size_t bytecode_len,
    int32_t frame_width,
    int32_t frame_height,
    int32_t frame_count,
    uint32_t seed,
    uint8_t* out_frames_rgba,
    uint32_t max_vm_insns,
    uint32_t max_pixel_ops,
    char* err_buf,
    size_t err_cap) {
    write_err(err_buf, err_cap, "");
    if (!vm || !vm->L || !bytecode || bytecode_len == 0 || !out_frames_rgba ||
        frame_width <= 0 || frame_height <= 0 || frame_width > kMaxSpriteDim || frame_height > kMaxSpriteDim ||
        frame_count <= 0 || frame_count > kMaxSpriteFrames) {
        write_err(err_buf, err_cap, "Invalid argument to ss_luau_run_sprite_program");
        return SS_LUAU_ERR_INVALID_ARG;
    }

    const size_t cel_bytes = static_cast<size_t>(frame_width) * static_cast<size_t>(frame_height) * 4u;
    const size_t total_bytes = cel_bytes * static_cast<size_t>(frame_count);
    std::memset(out_frames_rgba, 0, total_bytes);

    std::vector<uint8_t> work_back(cel_bytes, 0u);
    std::vector<uint8_t> work_front(cel_bytes, 0u);
    std::vector<uint8_t> work_contour(cel_bytes, 0u);

    vm->ctx = RunContext{};
    vm->ctx.width = frame_width;
    vm->ctx.height = frame_height;
    vm->ctx.tick = 0;
    vm->ctx.frame_count = frame_count;
    vm->ctx.seed = seed;
    vm->ctx.layers[0] = work_back.data();
    vm->ctx.layers[1] = work_front.data();
    vm->ctx.layers[2] = work_contour.data();
    vm->ctx.max_vm_insns = max_vm_insns;
    vm->ctx.max_pixel_ops = max_pixel_ops;
    vm->ctx.rng.seed(static_cast<uint64_t>(seed));

    ProtectedRunArgs run_args{};
    run_args.vm = vm;
    run_args.bytecode = bytecode;
    run_args.bytecode_len = bytecode_len;
    run_args.out_frames_rgba = out_frames_rgba;

    int32_t result = dispatch_protected_call(
        vm, l_run_sprite_protected, "run_sprite_protected", &run_args, err_buf, err_cap);

    if (result != SS_LUAU_OK) {
        std::memset(out_frames_rgba, 0, total_bytes);
    }

    return result;
}

SS_LUAU_API int32_t ss_luau_run_vfx_event(
    SsLuauVm* vm,
    const uint8_t* bytecode,
    size_t bytecode_len,
    const SsLuauEventContext* evt_ctx,
    SsLuauVfxCmd* out_cmds,
    uint32_t max_cmds,
    uint32_t* out_cmd_count,
    uint32_t max_vm_insns,
    char* err_buf,
    size_t err_cap) {
    write_err(err_buf, err_cap, "");
    if (out_cmd_count) {
        *out_cmd_count = 0u;
    }
    if (!vm || !vm->L || !bytecode || bytecode_len == 0 || !evt_ctx || !out_cmds || max_cmds == 0 || !out_cmd_count) {
        write_err(err_buf, err_cap, "Invalid argument to ss_luau_run_vfx_event");
        return SS_LUAU_ERR_INVALID_ARG;
    }

    std::memset(out_cmds, 0, sizeof(SsLuauVfxCmd) * static_cast<size_t>(max_cmds));

    vm->ctx = RunContext{};
    vm->ctx.tick = evt_ctx->tick;
    vm->ctx.seed = evt_ctx->seed;
    vm->ctx.out_cmds = out_cmds;
    vm->ctx.max_cmds = max_cmds;
    vm->ctx.cmd_count = 0u;
    vm->ctx.max_vm_insns = max_vm_insns;
    vm->ctx.rng.seed(static_cast<uint64_t>(evt_ctx->seed) ^
                     (static_cast<uint64_t>(evt_ctx->phase) * 0x517CC1B727220A95ULL) ^
                     (static_cast<uint64_t>(evt_ctx->tick) * 0x9E3779B97F4A7C15ULL));

    ProtectedRunArgs run_args{};
    run_args.vm = vm;
    run_args.bytecode = bytecode;
    run_args.bytecode_len = bytecode_len;
    run_args.evt_ctx = evt_ctx;

    int32_t result = dispatch_protected_call(
        vm, l_run_vfx_event_protected, "run_vfx_event_protected", &run_args, err_buf, err_cap);

    if (result != SS_LUAU_OK) {
        std::memset(out_cmds, 0, sizeof(SsLuauVfxCmd) * static_cast<size_t>(max_cmds));
        *out_cmd_count = 0u;
        return result;
    }

    if (vm->ctx.overflow) {
        std::memset(out_cmds, 0, sizeof(SsLuauVfxCmd) * static_cast<size_t>(max_cmds));
        write_err(err_buf, err_cap, "VFX command budget exceeded");
        return SS_LUAU_ERR_RUNTIME;
    }
    *out_cmd_count = vm->ctx.cmd_count;
    return SS_LUAU_OK;
}

} // extern "C"

extern "C" SS_LUAU_API int32_t ss_luau_run_vfx_plan(
    SsLuauVm* vm,const uint8_t* code,size_t len,const SsPlanInput* input,
    const SsPlanActor* targets,SsPlanTrack* tracks,uint32_t capacity,
    uint32_t* count,uint32_t* hooks,uint32_t budget,char* err,size_t err_cap) {
    return ss_luau_run_anchored_plan(vm,code,len,input,targets,nullptr,0,tracks,capacity,count,hooks,budget,err,err_cap);
}

extern "C" SS_LUAU_API int32_t ss_luau_run_anchored_plan(
    SsLuauVm* vm,const uint8_t* code,size_t len,const SsPlanInput* input,
    const SsPlanActor* targets,const SsPlanAnchors* anchors,uint32_t anchor_count,
    SsPlanTrack* tracks,uint32_t capacity,uint32_t* count,uint32_t* hooks,uint32_t budget,
    char* err,size_t err_cap) {
    write_err(err,err_cap,"");
    if (count) *count=0;
    if (hooks) *hooks=0;
    if (!vm || !vm->L || !code || !len || !input || !tracks || !count || !hooks ||
        !capacity || capacity>128 || input->target_count<0 || input->target_count>32 ||
        (anchors ? anchor_count!=static_cast<uint32_t>(input->target_count+1) : anchor_count!=0) ||
        (input->target_count && !targets) || input->hook<0 || input->hook>=4) {
        write_err(err,err_cap,"Invalid plan input");
        return SS_LUAU_ERR_INVALID_ARG;
    }
    vm->ctx=RunContext{};
    auto& ctx=vm->ctx;
    ctx.plan=input;
    ctx.targets=targets;
    ctx.anchors=anchors;
    ctx.tracks=tracks;
    ctx.seed=input->seed;
    ctx.rng.seed(input->seed ^ (input->hook * 0x517CC1B727220A95ULL));
    ctx.max_cmds=capacity;
    ctx.max_vm_insns=budget;
    ProtectedRunArgs args{};
    args.vm=vm;
    args.bytecode=code;
    args.bytecode_len=len;
    int result=dispatch_protected_call(vm,l_run_vfx_event_protected,"run_vfx_plan",&args,err,err_cap);
    if (ctx.overflow) {
        write_err(err,err_cap,"Plan track budget exceeded");
        result=SS_LUAU_ERR_RUNTIME;
    }
    if (result==SS_LUAU_OK) {
        *count=ctx.cmd_count;
        *hooks=ctx.hooks;
    } else std::memset(tracks,0,capacity*sizeof(SsPlanTrack));
    ctx.plan=nullptr;
    ctx.targets=nullptr;
    ctx.anchors=nullptr;
    ctx.card_anchors=nullptr;
    ctx.tracks=nullptr;
    return result;
}

extern "C" SS_LUAU_API int32_t ss_luau_run_card_anchored_plan(
    SsLuauVm* vm,const uint8_t* code,size_t len,const SsPlanInput* input,
    const SsPlanActor* targets,const SsPlanCardAnchors* card_anchors,uint32_t anchor_count,
    SsPlanTrack* tracks,uint32_t capacity,uint32_t* count,uint32_t* hooks,uint32_t budget,
    char* err,size_t err_cap) {
    write_err(err,err_cap,"");
    if (count) *count=0;
    if (hooks) *hooks=0;
    if (!vm || !vm->L || !code || !len || !input || !tracks || !count || !hooks ||
        !capacity || capacity>128 || input->target_count<0 || input->target_count>32 ||
        (card_anchors ? anchor_count!=static_cast<uint32_t>(input->target_count+1) : anchor_count!=0) ||
        (input->target_count && !targets) || input->hook<0 || input->hook>=4) {
        write_err(err,err_cap,"Invalid plan input");
        return SS_LUAU_ERR_INVALID_ARG;
    }
    vm->ctx=RunContext{};
    auto& ctx=vm->ctx;
    ctx.plan=input;
    ctx.targets=targets;
    ctx.card_anchors=card_anchors;
    ctx.tracks=tracks;
    ctx.seed=input->seed;
    ctx.rng.seed(input->seed ^ (input->hook * 0x517CC1B727220A95ULL));
    ctx.max_cmds=capacity;
    ctx.max_vm_insns=budget;
    ProtectedRunArgs args{};
    args.vm=vm;
    args.bytecode=code;
    args.bytecode_len=len;
    int result=dispatch_protected_call(vm,l_run_vfx_event_protected,"run_vfx_card_plan",&args,err,err_cap);
    if (ctx.overflow) {
        write_err(err,err_cap,"Plan track budget exceeded");
        result=SS_LUAU_ERR_RUNTIME;
    }
    if (result==SS_LUAU_OK) {
        *count=ctx.cmd_count;
        *hooks=ctx.hooks;
    } else std::memset(tracks,0,capacity*sizeof(SsPlanTrack));
    ctx.plan=nullptr;
    ctx.targets=nullptr;
    ctx.anchors=nullptr;
    ctx.card_anchors=nullptr;
    ctx.tracks=nullptr;
    return result;
}

#ifdef SS_LUAU_CLI
namespace {
struct PreviewProbe : ProtectedRunArgs {
    PreviewInputs* inputs;
    unsigned seat;
};

static int run_inputs(lua_State* L) {
    auto* args = static_cast<PreviewProbe*>(static_cast<ProtectedRunArgs*>(lua_touserdata(L, 1)));
    auto& inputs = *args->inputs;
    auto* T = lua_newthread(L);
    luaL_sandboxthread(T);
    if (luau_load(T, "@preview", reinterpret_cast<const char*>(args->bytecode), args->bytecode_len, 0))
        luaL_error(L, "Could not load preview program");
    const int root = coverage::retain(T);
    if (lua_pcall(T, 0, 1, 0) != LUA_OK) luaL_error(L, "%s", lua_isstring(T, -1) ? lua_tostring(T, -1) : "Preview program failed");
    if (!lua_isfunction(T, -1)) luaL_error(L, "Return a function(ctx) for the preview");
    lua_createtable(T, 0, 4);
    lua_pushstring(T, args->seat ? "opponent" : "friend");
    lua_setfield(T, -2, "pov");
    lua_pushstring(T, inputs.kind);
    lua_setfield(T, -2, "action");
    lua_pushboolean(T, inputs.targeted);
    lua_setfield(T, -2, "targeted");
    lua_pushinteger(T, inputs.recipients);
    lua_setfield(T, -2, "recipients");
    lua_setreadonly(T, -1, 1);
    if (lua_pcall(T, 1, 1, 0) != LUA_OK) luaL_error(L, "%s", lua_isstring(T, -1) ? lua_tostring(T, -1) : "Preview program failed");
    coverage::finish(T, root);
    if (!lua_istable(T, -1)) luaL_error(L, "Expected a list of preview inputs");
    const int size = lua_objlen(T, -1);
    if (!size || size > 24) luaL_error(L, "Expected 1 to 24 preview inputs");
    // lua_objlen alone can truncate a sparse array before its last opcode.
    int entries = 0;
    lua_pushnil(T);
    while (lua_next(T, -2)) {
        if (lua_type(T, -2) != LUA_TNUMBER || ++entries > size)
            luaL_error(L, "Expected a dense list of preview inputs");
        lua_pop(T, 1);
    }
    auto& json = inputs.seats[args->seat];
    json = "[";
    bool selected = false, focused = false, done = false;
    int wait = 0;
    for (int i = 1; i <= size; ++i) {
        if (done) luaL_error(L, "The final submit must end the preview inputs");
        lua_rawgeti(T, -1, i);
        if (i > 1) json += ',';
        if (lua_type(T, -1) == LUA_TNUMBER) {
            const double ms = lua_tonumber(T, -1);
            if (!(ms >= 1 && ms <= 3000 && std::floor(ms) == ms) || (wait += int(ms)) > 5000)
                luaL_error(L, "Use integer waits of 1 to 3000 ms, up to 5000 ms total");
            json += std::to_string(int(ms));
        } else {
            size_t n = 0;
            const char* op = lua_tolstring(T, -1, &n);
            if (!op || !n || n > 6 || std::strlen(op) != n) luaL_error(L, "Invalid preview input");
            if (!std::strcmp(op, selected ? "target" : "source")) focused = true;
            else if (!std::strcmp(op, "submit") && focused) {
                done = selected || !inputs.targeted;
                selected = true;
                focused = false;
            } else if (!std::strcmp(op, "cancel") && selected) selected = focused = false;
            else luaL_error(L, "Focus source then submit. For an aimed action also focus target then submit.");
            json += '"';
            json += op;
            json += '"';
        }
        lua_pop(T, 1);
    }
    if (!done) luaL_error(L, "The preview did not submit its action");
    json += ']';
    lua_pushinteger(L, LUA_OK);
    return 1;
}
} // namespace

int preview_inputs(SsLuauVm* vm, const uint8_t* code, size_t length,
                   PreviewInputs& inputs, char* err, size_t capacity) {
    if (!vm) return SS_LUAU_ERR_MEMORY_LIMIT;
    for (unsigned seat = 0; seat < 2; ++seat) {
        vm->ctx = RunContext{};
        vm->ctx.max_vm_insns = 50000;
        PreviewProbe probe{};
        probe.vm = vm;
        probe.bytecode = code;
        probe.bytecode_len = length;
        probe.inputs = &inputs;
        probe.seat = seat;
        int rc = dispatch_protected_call(vm, run_inputs, "preview_inputs", &probe, err, capacity);
        if (rc != SS_LUAU_OK) return rc;
    }
    return SS_LUAU_OK;
}
#endif

#include "board_layout.inl"
#include "card_layout.inl"
