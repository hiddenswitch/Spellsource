// test_luau_vm.cpp — Unit tests for libspellsource_luau sandbox, determinism, and pixel-art kernel
#include "spellsource_luau.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

#define CHECK(cond, msg)                                                      \
    do {                                                                      \
        if (!(cond)) {                                                        \
            std::fprintf(stderr, "FAIL [%s:%d]: %s\n", __FILE__, __LINE__, msg); \
            return 1;                                                         \
        }                                                                     \
    } while (0)

static int count_non_zero_alpha(const std::vector<uint8_t>& rgba) {
    int count = 0;
    for (size_t i = 3; i < rgba.size(); i += 4) {
        if (rgba[i] > 0) count++;
    }
    return count;
}

static const char* kStatusWebLuau = R"LUAU(
-- status_web.luau: draws back guy-lines + front silk cuffs + segmented contour + Bayer dither
return function()
    local w = canvas.width()
    local h = canvas.height()

    -- 1. Segmented exterior contour on ring 1
    canvas.outline("contour", 1, 183, 199, 223, 165, 3, 2, tick % 5)

    -- 2. Tensioned bowed silk guy-line behind limbs with front cuffs
    local jitter = rng.int(-1, 1)
    canvas.bow("back", 4, 8 + jitter, w - 5, 10 - jitter, 2,
               130, 126, 170, 110,
               true, 3, 183, 199, 223, 175)

    -- 3. Second rear cross-guy
    canvas.bow("back", 6, 4, w - 6, h - 10, 1,
               130, 126, 170, 96,
               true, 2, 183, 199, 223, 165)

    -- 4. Attempt to stamp an opaque knot directly across protected eye/weapon cells (must be blocked!)
    -- and an off-center knot on an unprotected flank cell (must succeed!)
    canvas.rect("front", 10, 16, 6, 4, 228, 242, 237, 255, true)
    canvas.pset("front", 5, 6, 228, 242, 237, 235)

    -- 5. Subtle Bayer 4x4 dither glaze on lower body ink
    canvas.dither("front", 4, 4, w - 8, 8, 183, 199, 223, 72, 0.35, 4, true)
end
)LUAU";

static int test_status_web_and_protection() {
    std::printf("[TEST] status_web.luau + protected_mask + determinism...\n");

    CHECK(ss_luau_abi_version() == 1u, "ABI version must be 1");

    uint8_t* bc = nullptr;
    size_t bc_len = 0;
    char err[256] = {};
    int32_t rc = ss_luau_compile(kStatusWebLuau, std::strlen(kStatusWebLuau), &bc, &bc_len, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK && bc != nullptr && bc_len > 0, err);

    const int32_t W = 28;
    const int32_t H = 28;
    std::vector<uint8_t> ink(W * H, 0);
    std::vector<uint8_t> prot(W * H, 0);

    // Build a miniature creature silhouette (body + weapon protrusion)
    for (int y = 4; y < 22; ++y) {
        for (int x = 6; x < 22; ++x) {
            ink[y * W + x] = 1;
        }
    }
    // Protected eye/weapon region covering x=[10..15], y=[16..19]
    for (int y = 16; y < 20; ++y) {
        for (int x = 10; x < 16; ++x) {
            prot[y * W + x] = 1;
        }
    }

    SsLuauVm* vm = ss_luau_vm_create(2u * 1024u * 1024u);
    CHECK(vm != nullptr, "ss_luau_vm_create failed");

    std::vector<uint8_t> back1(W * H * 4, 0), front1(W * H * 4, 0), contour1(W * H * 4, 0);
    std::vector<uint8_t> back2(W * H * 4, 0), front2(W * H * 4, 0), contour2(W * H * 4, 0);

    rc = ss_luau_run_status_program(vm, bc, bc_len, W, H, ink.data(), prot.data(),
                                    3, 1963u, back1.data(), front1.data(), contour1.data(),
                                    50000u, 250000u, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK, err);

    int back_px = count_non_zero_alpha(back1);
    int front_px = count_non_zero_alpha(front1);
    int contour_px = count_non_zero_alpha(contour1);
    std::printf("  rendered pixels: back=%d front=%d contour=%d\n", back_px, front_px, contour_px);
    CHECK(back_px > 0, "back layer must have drawn silk guy-lines");
    CHECK(front_px > 0, "front layer must have drawn silk cuffs/knot");
    CHECK(contour_px > 0, "contour layer must have drawn segmented outline");

    // Verify ZERO opaque pixels (alpha >= 224) on any protected cell across all 3 layers
    for (int y = 0; y < H; ++y) {
        for (int x = 0; x < W; ++x) {
            if (prot[y * W + x] != 0) {
                size_t a_idx = static_cast<size_t>((y * W + x) * 4 + 3);
                CHECK(back1[a_idx] < 224u, "opaque pixel leaked onto protected back cell");
                CHECK(front1[a_idx] < 224u, "opaque pixel leaked onto protected front cell");
                CHECK(contour1[a_idx] < 224u, "opaque pixel leaked onto protected contour cell");
            }
        }
    }

    // Verify unprotected knot at (5, 6) was drawn with alpha=235
    CHECK(front1[(6 * W + 5) * 4 + 3] == 235u, "unprotected flank knot must be drawn");

    // Verify byte-for-byte determinism across repeated runs with identical seed & tick
    rc = ss_luau_run_status_program(vm, bc, bc_len, W, H, ink.data(), prot.data(),
                                    3, 1963u, back2.data(), front2.data(), contour2.data(),
                                    50000u, 250000u, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK, err);
    CHECK(back1 == back2, "back buffer must be deterministic across repeated runs");
    CHECK(front1 == front2, "front buffer must be deterministic across repeated runs");
    CHECK(contour1 == contour2, "contour buffer must be deterministic across repeated runs");

    ss_luau_vm_destroy(vm);
    ss_luau_free_buffer(bc);
    std::printf("  PASS\n");
    return 0;
}

static int test_instruction_budget() {
    std::printf("[TEST] instruction-budget termination on 'while true do end'...\n");
    const char* src = "while true do end";
    uint8_t* bc = nullptr;
    size_t bc_len = 0;
    char err[256] = {};
    int32_t rc = ss_luau_compile(src, std::strlen(src), &bc, &bc_len, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK, err);

    SsLuauVm* vm = ss_luau_vm_create(1024u * 1024u);
    CHECK(vm != nullptr, "vm create failed");

    std::vector<uint8_t> buf(16 * 16 * 4, 0);
    rc = ss_luau_run_status_program(vm, bc, bc_len, 16, 16, nullptr, nullptr,
                                    0, 42u, buf.data(), nullptr, nullptr,
                                    5000u, 50000u, err, sizeof(err));
    std::printf("  rc=%d err='%s'\n", rc, err);
    CHECK(rc == SS_LUAU_ERR_INSN_LIMIT, "expected SS_LUAU_ERR_INSN_LIMIT");

    ss_luau_vm_destroy(vm);
    ss_luau_free_buffer(bc);
    std::printf("  PASS\n");
    return 0;
}

static int test_memory_budget() {
    std::printf("[TEST] memory-budget rejection on unbounded table allocation...\n");
    const char* src = R"LUAU(
local t = {}
for i = 1, 1000000 do
    t[i] = string.rep("x", 256)
end
)LUAU";
    uint8_t* bc = nullptr;
    size_t bc_len = 0;
    char err[256] = {};
    int32_t rc = ss_luau_compile(src, std::strlen(src), &bc, &bc_len, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK, err);

    // 1 MiB heap cap (script attempts to allocate ~256 MiB of strings + table entries)
    SsLuauVm* vm = ss_luau_vm_create(1024u * 1024u);
    CHECK(vm != nullptr, "vm create failed");

    std::vector<uint8_t> buf(16 * 16 * 4, 0);
    rc = ss_luau_run_status_program(vm, bc, bc_len, 16, 16, nullptr, nullptr,
                                    0, 42u, buf.data(), nullptr, nullptr,
                                    500000u, 50000u, err, sizeof(err));
    std::printf("  rc=%d err='%s'\n", rc, err);
    CHECK(rc == SS_LUAU_ERR_MEMORY_LIMIT, "expected SS_LUAU_ERR_MEMORY_LIMIT");

    ss_luau_vm_destroy(vm);
    ss_luau_free_buffer(bc);
    std::printf("  PASS\n");
    return 0;
}

static int test_pixel_op_budget() {
    std::printf("[TEST] pixel-op budget enforcement...\n");
    const char* src = "canvas.rect('front', 0, 0, 64, 64, 255, 0, 0, 255, true)";
    uint8_t* bc = nullptr;
    size_t bc_len = 0;
    char err[256] = {};
    int32_t rc = ss_luau_compile(src, std::strlen(src), &bc, &bc_len, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK, err);

    SsLuauVm* vm = ss_luau_vm_create(1024u * 1024u);
    CHECK(vm != nullptr, "vm create failed");

    std::vector<uint8_t> buf(64 * 64 * 4, 0);
    rc = ss_luau_run_status_program(vm, bc, bc_len, 64, 64, nullptr, nullptr,
                                    0, 42u, nullptr, buf.data(), nullptr,
                                    50000u, 500u, err, sizeof(err));
    std::printf("  rc=%d err='%s'\n", rc, err);
    CHECK(rc == SS_LUAU_ERR_PIXEL_LIMIT, "expected SS_LUAU_ERR_PIXEL_LIMIT");
    CHECK(count_non_zero_alpha(buf) == 0, "output buffer must be rolled back to zero on budget failure");

    ss_luau_vm_destroy(vm);
    ss_luau_free_buffer(bc);
    std::printf("  PASS\n");
    return 0;
}

int main() {
    if (test_status_web_and_protection() != 0) return 1;
    if (test_instruction_budget() != 0) return 1;
    if (test_memory_budget() != 0) return 1;
    if (test_pixel_op_budget() != 0) return 1;
    std::printf("ALL LIBSPELLSOURCE_LUAU TESTS PASSED!\n");
    return 0;
}
