// test_luau_vm.cpp — Unit tests for libspellsource_luau ABI v2: status overlays, procedural 50-PPU sprites, and VFX/Feel choreography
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
    std::printf("[TEST] status_web.luau + protected_mask + determinism (ABI v2)...\n");

    CHECK(ss_luau_abi_version() == 2u, "ABI version must be 2");

    uint8_t* bc = nullptr;
    size_t bc_len = 0;
    char err[256] = {};
    int32_t rc = ss_luau_compile(kStatusWebLuau, std::strlen(kStatusWebLuau), &bc, &bc_len, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK && bc != nullptr && bc_len > 0, err);

    const int32_t W = 28;
    const int32_t H = 28;
    std::vector<uint8_t> ink(W * H, 0);
    std::vector<uint8_t> prot(W * H, 0);

    for (int y = 4; y < 22; ++y) {
        for (int x = 6; x < 22; ++x) {
            ink[y * W + x] = 1;
        }
    }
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

    CHECK(front1[(6 * W + 5) * 4 + 3] == 235u, "unprotected flank knot must be drawn");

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

static int test_procedural_sprite_strip() {
    std::printf("[TEST] ss_luau_run_sprite_program (4-frame 16x16 pixel-art boot + outline_layer)...\n");
    const char* src = R"LUAU(
return function(frame_idx, total_frames)
    local t = frame_idx / math.max(1, total_frames - 1)
    local bounce = math.floor(ease.eval("out_quad", t) * 2 + 0.5)
    -- Draw boot sole + leather body on front layer
    canvas.ellipse("front", 8, 6 + bounce, 4, 2, 138, 72, 42, 255, true)
    canvas.circle("front", 7, 9 + bounce, 2, 196, 114, 68, 255, true)
    -- Specular lace pixel
    canvas.pset("front", 8, 9 + bounce, 250, 232, 196, 255)
    -- Palette swap test + pget check
    local r, g, b, a = canvas.pget("front", 8, 9 + bounce)
    assert(a == 255 and r == 250)
    -- Generate 1-px dark pixel-art contour around front silhouette
    canvas.outline_layer("front", "contour", 28, 20, 36, 255, 4)
    -- Subtle rear motion ring
    canvas.ring("back", 8, 7 + bounce, 5, 6, 255, 220, 140, 96)
end
)LUAU";

    uint8_t* bc = nullptr;
    size_t bc_len = 0;
    char err[256] = {};
    int32_t rc = ss_luau_compile(src, std::strlen(src), &bc, &bc_len, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK && bc != nullptr, err);

    SsLuauVm* vm = ss_luau_vm_create(2u * 1024u * 1024u);
    CHECK(vm != nullptr, "vm create failed");

    const int32_t W = 16, H = 16, N = 4;
    std::vector<uint8_t> frames1(W * H * N * 4, 0);
    std::vector<uint8_t> frames2(W * H * N * 4, 0);

    rc = ss_luau_run_sprite_program(vm, bc, bc_len, W, H, N, 777u, frames1.data(), 80000u, 250000u, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK, err);

    // Every cel must have non-zero drawn pixels and cel 0 != cel 3 due to bounce offset
    for (int f = 0; f < N; ++f) {
        int non_zero = 0;
        bool saw_contour = false;
        const uint8_t* cel = frames1.data() + f * (W * H * 4);
        for (int i = 0; i < W * H; ++i) {
            if (cel[i * 4 + 3] > 0) non_zero++;
            if (cel[i * 4 + 0] == 28 && cel[i * 4 + 1] == 20 && cel[i * 4 + 2] == 36 && cel[i * 4 + 3] == 255) {
                saw_contour = true;
            }
        }
        CHECK(non_zero > 20, "each sprite cel must contain drawn pixels");
        CHECK(saw_contour, "each sprite cel must contain 1-px outline_layer contour");
    }

    bool cel0_differs_cel3 = std::memcmp(frames1.data(), frames1.data() + 3 * (W * H * 4), W * H * 4) != 0;
    CHECK(cel0_differs_cel3, "animated cels must advance across frame_idx");

    rc = ss_luau_run_sprite_program(vm, bc, bc_len, W, H, N, 777u, frames2.data(), 80000u, 250000u, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK && frames1 == frames2, "procedural sprite strip must be byte-for-byte deterministic");

    ss_luau_vm_destroy(vm);
    ss_luau_free_buffer(bc);
    std::printf("  PASS\n");
    return 0;
}

static int test_vfx_event_choreography() {
    std::printf("[TEST] ss_luau_run_vfx_event (hero-specific impact animation + Feel/DOTween/outline/status)...\n");
    const char* src = R"LUAU(
return {
    cast = function(evt, fx)
        fx.play_anim("source", "Cast", false)
        fx.punch_scale("source", -0.12, 0.16, 0.22, 6, 0.5)
    end,
    impact = function(evt, fx)
        if evt.target.is_hero and evt.target.card_id == "hero_president_bush" then
            fx.play_anim("target", "DodgeShoe", false)
            fx.move_arc_px("target", 6, 0, 4, 0.28, "out_back", true)
            fx.set_outline("target", "#FFD84DFF", 0.45, 8.0)
            fx.play_clip("target", "luau_shoe_bounce", 12, 1.0, 0, 14)
        else
            fx.play_anim("target", "Hit", false)
            fx.flash_color("target", "#FF5252FF", 0.18, 0.85)
            fx.shake_px("target", 3, 1, 0.24, 24)
            fx.shockwave("target", 1.25, 0.35, "#FFE082FF")
            fx.apply_status("target", "status_web", 0.8, "#E4F2EDDC", 50)
            fx.camera_shake_px(2, 0.20, 24)
        end
    end,
}
)LUAU";

    uint8_t* bc = nullptr;
    size_t bc_len = 0;
    char err[256] = {};
    int32_t rc = ss_luau_compile(src, std::strlen(src), &bc, &bc_len, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK && bc != nullptr, err);

    SsLuauVm* vm = ss_luau_vm_create(2u * 1024u * 1024u);
    CHECK(vm != nullptr, "vm create failed");

    // Case A: Impact on specific hero `hero_president_bush` -> emits DodgeShoe anim + move_arc_px + set_outline + play_clip
    SsLuauEventContext evt{};
    evt.phase = SS_LUAU_PHASE_IMPACT;
    evt.seed = 2166u;
    evt.damage = 2;
    std::snprintf(evt.spell_card_id, sizeof(evt.spell_card_id), "spell_qt_throw_shoes");
    evt.target.entity_id = 99;
    evt.target.is_hero = 1;
    std::snprintf(evt.target.card_id, sizeof(evt.target.card_id), "hero_president_bush");

    SsLuauVfxCmd cmds[16] = {};
    uint32_t count = 0;
    rc = ss_luau_run_vfx_event(vm, bc, bc_len, &evt, cmds, 16u, &count, 50000u, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK, err);
    CHECK(count == 4u, "expected 4 commands for specific hero DodgeShoe branch");
    CHECK(cmds[0].cmd_type == SS_LUAU_CMD_PLAY_ANIM && std::strcmp(cmds[0].str_arg, "DodgeShoe") == 0, "cmd 0 must play DodgeShoe");
    CHECK(cmds[1].cmd_type == SS_LUAU_CMD_MOVE_ARC_PX && cmds[1].i0 == SS_LUAU_EASE_OUT_BACK && cmds[1].i1 == 1, "cmd 1 must move_arc_px");
    CHECK(cmds[2].cmd_type == SS_LUAU_CMD_SET_OUTLINE && cmds[2].rgba == 0xFFD84DFFu, "cmd 2 must set gold outline");
    CHECK(cmds[3].cmd_type == SS_LUAU_CMD_PLAY_CLIP && std::strcmp(cmds[3].str_arg, "luau_shoe_bounce") == 0, "cmd 3 must play procedural clip");

    // Case B: Impact on regular minion `minion_tank_demon` -> emits Hit anim + flash + shake_px + shockwave + apply_status + camera_shake_px
    evt.target.is_hero = 0;
    std::snprintf(evt.target.card_id, sizeof(evt.target.card_id), "minion_tank_demon");
    rc = ss_luau_run_vfx_event(vm, bc, bc_len, &evt, cmds, 16u, &count, 50000u, err, sizeof(err));
    CHECK(rc == SS_LUAU_OK, err);
    CHECK(count == 6u, "expected 6 commands for regular target branch");
    CHECK(cmds[0].cmd_type == SS_LUAU_CMD_PLAY_ANIM && std::strcmp(cmds[0].str_arg, "Hit") == 0, "fallback anim must be Hit");
    CHECK(cmds[4].cmd_type == SS_LUAU_CMD_APPLY_STATUS && cmds[4].delay_ms == 50, "cmd 4 must apply delayed status_web");
    CHECK(cmds[5].cmd_type == SS_LUAU_CMD_CAMERA_SHAKE_PX && cmds[5].target_slot == SS_LUAU_SLOT_BOARD, "cmd 5 must shake board");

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

static int test_plan() {
    const char* src=R"(
return {
    plan_cast=function(ctx,p) p:tag(ctx.source,"Cast",0) end,
    plan_launch=function(ctx,p)
        assert(ctx.fps==12 and ctx.ppu==50)
        local a=ctx.source.cast
        for i,actor in ipairs(ctx.targets) do
            local b=actor.torso
            local flight=p:flight("Missile",a,{x=20,y=30},{x=b.x-20,y=30},b,ctx.release_tick+i-1,6)
            local hit=p:contact(actor,flight)
            p:cue("Hit",b,hit)
        end
    end,
    plan_status=function(ctx,p) p:clip("Glimmer",ctx.targets[1].torso,0) end,
}
)";
    SsLuauVm* vm=ss_luau_vm_create(2u*1024*1024);
    char err[512]{};
    uint8_t* bc=nullptr;
    size_t len=0;
    CHECK(ss_luau_compile(src,std::strlen(src),&bc,&len,err,sizeof(err))==0,"compile plan");
    SsPlanInput in{};
    in.release_tick=1;
    SsPlanActor actors[2]{};
    actors[0].x=150;
    actors[1].x=-90;
    SsPlanTrack buf[8]{};
    uint32_t count=0,mask=0;
    auto run=[&](int capacity) {
        return ss_luau_run_vfx_plan(vm,bc,len,&in,actors,buf,capacity,&count,&mask,50000,err,sizeof(err));
    };
    CHECK(run(8)==0 && mask==11 && count==1 && buf[0].kind==SS_TAG,"cast without targets");
    in.hook=1;
    in.target_count=2;
    CHECK(run(8)==0 && count==6 && buf[0].end_x==150 && buf[3].end_x==-90,"volley endpoints");
    CHECK(buf[1].kind==SS_CONTACT && buf[1].at==7 && buf[4].slot==2 && buf[4].at==8,"contact order");
    CHECK(run(5)!=0 && count==0 && buf[0].kind==0,"reject overflow atomically");
    in.hook=2;
    CHECK(run(8)==0 && count==0 && mask==11,"absent reaction");
    in.hook=3;
    CHECK(run(8)==0 && count==1 && buf[0].kind==SS_CLIP,"status");
    ss_luau_free_buffer(bc);
    const char* strand=R"(
return {plan_launch=function(ctx,p)
    local t=ctx.targets[2]
    local at=p:strand("#aafEED",ctx.source.hand,t.feet,2,4,3,2,8)
    p:contact(t,at)
    p:clip("Smoke",t.crown,at)
    p:conceal(t,at,4)
    p:clip("Parcel",t.destination,at+4)
    p:clip("Reward",ctx.source.opposing_hero,at+5)
end}
)";
    CHECK(ss_luau_compile(strand,std::strlen(strand),&bc,&len,err,sizeof(err))==0,"compile strand");
    in.hook=1;
    SsPlanAnchors marks[3]{};
    marks[0].hand_x=11;
    marks[0].opposing_hero_y=55;
    marks[2].feet_y=-7;
    marks[2].crown_x=4;
    marks[2].destination_y=67;
    auto measured=[&](unsigned n) {
        return ss_luau_run_anchored_plan(vm,bc,len,&in,actors,marks,n,buf,8,&count,&mask,50000,err,sizeof(err));
    };
    CHECK(measured(2)!=0 && count==0,"one anchor set per slot required");
    CHECK(measured(3)==0 && count==6 && buf[0].kind==SS_STRAND && buf[0].x==11,"measured origin");
    CHECK(buf[0].end_y==-7 && buf[0].end_x==-90 && buf[0].slot==2 && buf[0].duration==9,"feet of second actor");
    CHECK(buf[1].at==6 && buf[2].x==-86,"strand contact and crown");
    CHECK(buf[3].kind==SS_CONCEAL && buf[4].y==67,"conceal and handoff");
    CHECK(buf[5].y==55,"opposing hero receives the second reward");
    CHECK(run(8)==0 && count==6 && buf[0].x==0,"legacy caller does not retain anchor pointers");
    ss_luau_free_buffer(bc);

    // Verify new card/badge plan sockets: base_card, attack_badge, health_badge, icon_tray, mana_badge
    const char* badge_plan=R"(
return {plan_launch=function(ctx,p)
    local t=ctx.targets[1]
    local f=p:flight("Bolt",ctx.source.mana_badge,ctx.source.attack_badge,t.health_badge,t.attack_badge,0,6)
    p:contact(t,f)
    p:clip("TraySpark",t.icon_tray,f.arrival)
    p:clip("PedestalGlow",t.base_card,f.arrival+1)
end}
)";
    CHECK(ss_luau_compile(badge_plan,std::strlen(badge_plan),&bc,&len,err,sizeof(err))==0,"compile badge plan");
    in.hook=1;
    in.target_count=1;
    SsPlanCardAnchors cmarks[2]{};
    cmarks[0].mana_badge_x=-18;
    cmarks[0].mana_badge_y=28;
    cmarks[0].attack_badge_x=-14;
    cmarks[0].attack_badge_y=-22;
    cmarks[1].attack_badge_x=-11;
    cmarks[1].attack_badge_y=-19;
    cmarks[1].health_badge_x=13;
    cmarks[1].health_badge_y=-20;
    cmarks[1].icon_tray_x=2;
    cmarks[1].icon_tray_y=-31;
    cmarks[1].base_card_x=-1;
    cmarks[1].base_card_y=-12;
    CHECK(ss_luau_run_card_anchored_plan(vm,bc,len,&in,actors,cmarks,2,buf,8,&count,&mask,50000,err,sizeof(err))==0,"card anchored plan");
    CHECK(count==4 && buf[0].x==-18 && buf[0].y==28,"source mana_badge origin");
    CHECK(buf[0].end_x==139 && buf[0].end_y==-19,"target attack_badge endpoint (150 + -11, 0 + -19)");
    CHECK(buf[2].x==152 && buf[2].y==-31,"target icon_tray clip");
    CHECK(buf[3].x==149 && buf[3].y==-12,"target base_card clip");
    ss_luau_vm_destroy(vm);
    ss_luau_free_buffer(bc);
    return 0;
}

static int test_board_layout() {
    auto* vm = ss_luau_vm_create(0);
    CHECK(vm, "board VM");
    char err[512]{};
    float in[SS_BOARD_INPUT_FLOATS] = {1024, 768, 512, 288, 1, 7};
    float out[SS_BOARD_OUTPUT_FLOATS]{};
    for (unsigned i = 6; i < SS_BOARD_INPUT_FLOATS; i += 5) {
        in[i] = .5f;
        in[i+1] = .25f;
        in[i+2] = .5f;
        in[i+3] = .125f;
        in[i+4] = 1;
    }
    auto run = [&](const char* src) {
        uint8_t* code = nullptr;
        size_t length = 0;
        int status = src ? ss_luau_compile(src, std::strlen(src), &code, &length, err, sizeof(err)) : SS_LUAU_OK;
        if (status == SS_LUAU_OK)
            status = ss_luau_run_board_layout(vm, code, length, in, SS_BOARD_INPUT_FLOATS,
                                               out, SS_BOARD_OUTPUT_FLOATS, err, sizeof(err));
        ss_luau_free_buffer(code);
        return status;
    };
    constexpr int friendly = 17*5, enemy = friendly + 12*5;
    CHECK(run(nullptr) == SS_LUAU_OK, err);
    CHECK(out[205] == 0 && out[208] == 0, "default tile visibility inherits the board");
    CHECK(run("return {layout=function(c) return {friendly_hero={showTile=false}, friendly_hero_power={showTile=true}, enemy_hero_power={showTile=c.aspect<1}} end}") == SS_LUAU_OK, err);
    CHECK(out[205] == -1 && out[206] == 1 && out[207] == 0 && out[208] == -1, "independent platform layers");
    CHECK(run("return {layout=function() return {enemy_deck={showTile=false}} end}") != SS_LUAU_OK, "tile outside a champion mount");
    CHECK(run("return {layout=function() return {enemy_hero={showTile=1}} end}") != SS_LUAU_OK, "non-boolean tile");
    CHECK(run("return {layout=function() return {friendly_minion_lane={showTile=false}} end,slot=function(_,s,i) if i==1 then return {showTile=s=='friendly'} end end}") == SS_LUAU_OK, err);
    CHECK(out[209] == -1 && out[210] == 0 && out[211] == 1 && out[223] == -1 && out[224] == 0, "lane and slot visibility");
    CHECK(run("return {slot=function() return {showTile=5} end}") != SS_LUAU_OK, "non-boolean slot tile");
    CHECK(run(nullptr) == SS_LUAU_OK && out[205] == 0 && out[209] == 0 && out[223] == 0, "tile flags reset");
    CHECK(out[2] > .66f && out[2] < .67f && out[3] == .125f, "project centered cover");
    CHECK(out[friendly] == .5f && !out[friendly+5] && out[enemy] < out[enemy+30], "order and empty slots");
    in[0] = 390; in[1] = 844; in[4] = 12; in[5] = 0;
    CHECK(run(nullptr) == SS_LUAU_OK && out[2] == .5f && out[enemy-5] > .5f && !out[enemy], "reflow cropped axis");
    CHECK(run(R"(
      return {
        layout = function(c)
          assert(c.width == 390 and c.aspect < 1 and c.friendlyCount == 12 and c.enemyCount == 0)
          return {friendly_minion_lane={y=.625}, end_turn={scale=1.5}}
        end,
        slot = function(c, side, i, count, r)
          assert(side == 'friendly' and count == 12 and c.regions.friendly_minion_lane.y == r.y)
          return {y=r.y-i/64}
        end,
      })") == SS_LUAU_OK, err);
    CHECK(out[84] == 1.5f && out[friendly+1] == .609375f && out[enemy-4] == .4375f, "patch order");
    CHECK(run("return {layout=function(c) c.regions.end_turn.x=0 end}") != SS_LUAU_OK, "immutable context");
    CHECK(run("return {slot=function() return {width=0/0} end}") != SS_LUAU_OK, "nonfinite rectangle");
    CHECK(run("return {layout=function() return {friedly_hero={x=.2}} end}") != SS_LUAU_OK, "unknown key");
    CHECK(run("return {slot=function() while true do end end}") == SS_LUAU_ERR_INSN_LIMIT, "bounded callback");
    CHECK(out[84] == 1.5f, "failed resolution must leave caller output intact");
    in[4] = 13;
    CHECK(run(nullptr) == SS_LUAU_ERR_INVALID_ARG, "unsupported count");
    in[4] = 0;
    CHECK(run(nullptr) == SS_LUAU_OK && !out[friendly] && out[84] == 1, "fresh board after error");
    ss_luau_vm_destroy(vm);
    return 0;
}

static int test_card_layout_and_badge_slots() {
    SsLuauVm* vm = ss_luau_vm_create(0);
    CHECK(vm != nullptr, "vm create for card layout");
    char err[512]{};
    uint8_t* bc = nullptr;
    size_t len = 0;

    const char* layout_src = R"(
return function(ctx)
    local tray_dock = ctx.icon_count >= 3 and "middle_band" or "footer"
    local dy = ctx.snap_px(ctx.is_buffed_attack and 4.2 or 0)
    return {
        preset = ctx.is_hand and "middle_tray" or "default",
        elements = {
            iconTray = { dock = tray_dock, offsetPx = { 0, dy } },
            attackIcon = { sprite = ctx.is_buffed_attack and "custom_fiery_sword" or "stat_sword_w1" },
            baseCard = { visible = not ctx.is_opposing, color = "#FFD84DFF" }
        },
        trayIcons = {
            { id = "ember_brand", sprite = "icon_ember_brand", order = 1 }
        }
    }
end
)";
    CHECK(ss_luau_compile(layout_src, std::strlen(layout_src), &bc, &len, err, sizeof(err)) == SS_LUAU_OK, "compile card layout");

    SsCardLayoutInput in{};
    in.surface = 0;
    in.card_width = 124;
    in.card_height = 190;
    in.attack = 6;
    in.base_attack = 4;
    in.hp = 5;
    in.base_hp = 5;
    in.max_hp = 5;
    in.active_icon_count = 4;
    in.seed = 2166;
    std::snprintf(in.card_id, sizeof(in.card_id), "minion_ember_guard");
    std::snprintf(in.card_type, sizeof(in.card_type), "MINION");
    std::snprintf(in.rarity, sizeof(in.rarity), "EPIC");

    char out_json[4096]{};
    size_t out_len = 0;
    CHECK(ss_luau_run_card_layout(vm, bc, len, &in, out_json, sizeof(out_json), &out_len, 50000u, err, sizeof(err)) == SS_LUAU_OK, "run card layout");
    CHECK(out_len > 20 && std::strstr(out_json, "\"middle_band\"") != nullptr, "computed middle_band dock");
    CHECK(std::strstr(out_json, "\"custom_fiery_sword\"") != nullptr, "computed attackIcon sprite");
    CHECK(std::strstr(out_json, "\"ember_brand\"") != nullptr, "computed custom trayIcons");
    ss_luau_free_buffer(bc);

    // Also test ABI v2 fx.* badge/card target slots
    const char* fx_src = R"(
return {
    impact = function(evt, fx)
        fx.punch_scale("target_attack", 0.35, 0.35, 0.25)
        fx.flash_color("target_health", "#88FF98", 0.30)
        fx.play_clip("target_icon_tray", "tray_glint", 12)
        fx.flash_color("target_base_card", "#FFD84D", 0.25)
    end
}
)";
    CHECK(ss_luau_compile(fx_src, std::strlen(fx_src), &bc, &len, err, sizeof(err)) == SS_LUAU_OK, "compile badge fx");
    SsLuauEventContext evt{};
    evt.phase = SS_LUAU_PHASE_IMPACT;
    evt.target_count = 1;
    SsLuauVfxCmd cmds[16]{};
    uint32_t cmd_count = 0;
    CHECK(ss_luau_run_vfx_event(vm, bc, len, &evt, cmds, 16, &cmd_count, 50000u, err, sizeof(err)) == SS_LUAU_OK, "run badge fx");
    CHECK(cmd_count == 4, "4 badge fx commands");
    CHECK(cmds[0].target_slot == SS_LUAU_SLOT_TARGET_ATTACK, "target_attack slot");
    CHECK(cmds[1].target_slot == SS_LUAU_SLOT_TARGET_HEALTH, "target_health slot");
    CHECK(cmds[2].target_slot == SS_LUAU_SLOT_TARGET_ICON_TRAY, "target_icon_tray slot");
    CHECK(cmds[3].target_slot == SS_LUAU_SLOT_TARGET_BASE_CARD, "target_base_card slot");
    ss_luau_free_buffer(bc);

    // Test board_layout v1 (91-in / 235-out) default resolver
    float bin[SS_BOARD_GRID_INPUT_FLOATS]{};
    float bout[SS_BOARD_OUTPUT_FLOATS]{};
    bin[0] = 1920; bin[1] = 1080; bin[2] = 1920; bin[3] = 1088; bin[4] = 3; bin[5] = 2;
    for (int i = 0; i < 17; ++i) {
        bin[6 + i*5 + 0] = 0.5f;
        bin[6 + i*5 + 1] = 0.5f;
        bin[6 + i*5 + 2] = 0.4f;
        bin[6 + i*5 + 3] = 0.15f;
        bin[6 + i*5 + 4] = 1.0f;
    }
    CHECK(ss_luau_run_board_layout(vm, nullptr, 0, bin, SS_BOARD_INPUT_FLOATS, bout, SS_BOARD_OUTPUT_FLOATS, err, sizeof(err)) == SS_LUAU_OK, "run board layout default");
    CHECK(bout[17*5 + 4] == 1.0f && bout[(17+3)*5 + 4] == 0.0f, "3 friendly slots populated");
    bin[0]=1536; bin[1]=864; bin[2]=960; bin[3]=600; bin[6]=.6f;
    bin[SS_BOARD_INPUT_FLOATS]=2;
    CHECK(ss_luau_run_board_layout(vm, nullptr, 0, bin, SS_BOARD_GRID_INPUT_FLOATS, bout, SS_BOARD_OUTPUT_FLOATS, err, sizeof(err)) == SS_LUAU_OK, "board grid");
    CHECK(std::abs(bout[0] - .625f)<.0001f, "project a guide through the same 2x crop as Unity");
    bin[SS_BOARD_INPUT_FLOATS]=0;
    CHECK(ss_luau_run_board_layout(vm, nullptr, 0, bin, SS_BOARD_GRID_INPUT_FLOATS, bout, SS_BOARD_OUTPUT_FLOATS, err, sizeof(err)) == SS_LUAU_ERR_INVALID_ARG, "reject invalid pitch");

    ss_luau_vm_destroy(vm);
    return 0;
}

int main() {
    if (test_board_layout() != 0) return 1;
    if (test_plan()!=0) return 1;
    if (test_card_layout_and_badge_slots()!=0) return 1;
    if (test_status_web_and_protection() != 0) return 1;
    if (test_procedural_sprite_strip() != 0) return 1;
    if (test_vfx_event_choreography() != 0) return 1;
    if (test_instruction_budget() != 0) return 1;
    if (test_memory_budget() != 0) return 1;
    if (test_pixel_op_budget() != 0) return 1;
    std::printf("ALL LIBSPELLSOURCE_LUAU ABI V2 TESTS PASSED!\n");
    return 0;
}
