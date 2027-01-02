// spellsource_luau.h — Embedded sandboxed Luau VM, 50 PPU procedural pixel-art kernel & VFX/Feel choreography C ABI (v2)
#pragma once

#include <stddef.h>
#include <stdint.h>

#if defined(_WIN32)
#  if defined(SS_LUAU_BUILD_SHARED)
#    define SS_LUAU_API __declspec(dllexport)
#  else
#    define SS_LUAU_API
#  endif
#elif defined(__GNUC__) || defined(__clang__)
#  define SS_LUAU_API __attribute__((visibility("default")))
#else
#  define SS_LUAU_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

#define SS_LUAU_ABI_VERSION 2u

typedef struct SsLuauVm SsLuauVm;

typedef enum SsLuauStatus {
    SS_LUAU_OK               = 0,
    SS_LUAU_ERR_INVALID_ARG  = 1,
    SS_LUAU_ERR_COMPILE      = 2,
    SS_LUAU_ERR_LOAD         = 3,
    SS_LUAU_ERR_RUNTIME      = 4,
    SS_LUAU_ERR_INSN_LIMIT   = 5,
    SS_LUAU_ERR_PIXEL_LIMIT  = 6,
    SS_LUAU_ERR_MEMORY_LIMIT = 7,
    SS_LUAU_ERR_UNSUPPORTED  = 8
} SsLuauStatus;

typedef enum SsLuauVfxPhase {
    SS_LUAU_PHASE_CAST        = 0,
    SS_LUAU_PHASE_FLIGHT_TICK = 1,
    SS_LUAU_PHASE_IMPACT      = 2,
    SS_LUAU_PHASE_STATUS_TICK = 3,
    SS_LUAU_PHASE_DEATH       = 4
} SsLuauVfxPhase;

typedef enum SsLuauTargetSlot {
    SS_LUAU_SLOT_SOURCE            = 0,
    SS_LUAU_SLOT_TARGET            = 1,
    SS_LUAU_SLOT_BOARD             = 2,
    SS_LUAU_SLOT_MISSILE           = 3,
    SS_LUAU_SLOT_SOURCE_BASE_CARD  = 4,
    SS_LUAU_SLOT_TARGET_BASE_CARD  = 5,
    SS_LUAU_SLOT_SOURCE_ATTACK     = 6,
    SS_LUAU_SLOT_TARGET_ATTACK     = 7,
    SS_LUAU_SLOT_SOURCE_HEALTH     = 8,
    SS_LUAU_SLOT_TARGET_HEALTH     = 9,
    SS_LUAU_SLOT_SOURCE_ICON_TRAY  = 10,
    SS_LUAU_SLOT_TARGET_ICON_TRAY  = 11
} SsLuauTargetSlot;

typedef enum SsLuauEase {
    SS_LUAU_EASE_LINEAR      = 0,
    SS_LUAU_EASE_IN_QUAD     = 1,
    SS_LUAU_EASE_OUT_QUAD    = 2,
    SS_LUAU_EASE_IN_OUT_QUAD = 3,
    SS_LUAU_EASE_OUT_BACK    = 4,
    SS_LUAU_EASE_OUT_ELASTIC = 5,
    SS_LUAU_EASE_OUT_BOUNCE  = 6
} SsLuauEase;

typedef enum SsLuauCmdType {
    SS_LUAU_CMD_PLAY_ANIM       = 1,
    SS_LUAU_CMD_PLAY_CLIP       = 2,
    SS_LUAU_CMD_PUNCH_SCALE     = 3,
    SS_LUAU_CMD_SHAKE_PX        = 4,
    SS_LUAU_CMD_MOVE_ARC_PX     = 5,
    SS_LUAU_CMD_FLASH_COLOR     = 6,
    SS_LUAU_CMD_SET_OUTLINE     = 7,
    SS_LUAU_CMD_SHOCKWAVE       = 8,
    SS_LUAU_CMD_BURST_PARTICLES = 9,
    SS_LUAU_CMD_APPLY_STATUS    = 10,
    SS_LUAU_CMD_CAMERA_SHAKE_PX = 11
} SsLuauCmdType;

// Fixed-size 32/64-bit invariant blittable actor descriptor (160 bytes).
typedef struct SsLuauActorInfo {
    int32_t entity_id;
    int32_t attack;
    int32_t hp;
    int32_t max_hp;
    int32_t is_hero;
    int32_t is_friendly;
    int32_t width_px;
    int32_t height_px;
    char    card_id[64];
    char    hero_class[64];
} SsLuauActorInfo;

// Optional plan API. All times are 12 Hz cel indices, never display frames.
// Points are camera-plane art pixels relative to source, +Y up. Slot 0 = source.
typedef struct SsPlanActor {
    SsLuauActorInfo actor;
    float x, y;
} SsPlanActor;

typedef struct SsPlanInput {
    int32_t hook, release_tick, target_count;
    uint32_t seed;
    float speed, bend, lift;
    int32_t value;
    SsLuauActorInfo source;
    char spell_card_id[64];
} SsPlanInput;

typedef enum SsTrackKind {
    SS_TAG = 1, SS_CLIP, SS_FLIGHT, SS_CONTACT, SS_BURST, SS_CUE, SS_OFFSET, SS_STRAND, SS_CONCEAL
} SsTrackKind;

typedef struct SsPlanTrack {
    int32_t kind, at, duration, slot, count, from_slot;
    float x, y, c1x, c1y, c2x, c2y, end_x, end_y;
    char name[48];
    char wake[48];
} SsPlanTrack;

// hook 0..3 = plan_cast, plan_launch, plan_reaction, plan_status.
// One atomic buffer per hook. out_hooks reports every exported entrypoint.
SS_LUAU_API int32_t ss_luau_run_vfx_plan(
    SsLuauVm* vm, const uint8_t* bytecode, size_t len, const SsPlanInput* input,
    const SsPlanActor* targets, SsPlanTrack* tracks, uint32_t capacity,
    uint32_t* count, uint32_t* out_hooks, uint32_t budget, char* err, size_t err_cap);

// Optional Unity attachment offsets, in camera pixels from each actor's origin.
// The old entry point retains its layout and uses synthetic anchors for offline probes.
typedef struct SsPlanAnchors {
    float center_x, center_y, feet_x, feet_y, crown_x, crown_y, hand_x, hand_y;
    float hand_zone_x, hand_zone_y, other_hand_x, other_hand_y;
    float grave_x, grave_y, hero_x, hero_y, lun_x, lun_y, drop_x, drop_y;
    float destination_x, destination_y, opposing_hero_x, opposing_hero_y;
} SsPlanAnchors;
SS_LUAU_API int32_t ss_luau_run_anchored_plan(
    SsLuauVm* vm, const uint8_t* bytecode, size_t len, const SsPlanInput* input,
    const SsPlanActor* targets, const SsPlanAnchors* anchors, uint32_t anchor_count,
    SsPlanTrack* tracks, uint32_t capacity, uint32_t* count, uint32_t* out_hooks,
    uint32_t budget, char* err, size_t err_cap);

// Extended actor + card/badge attachment offsets (136 bytes) adding minion base_card,
// attack_badge, health_badge, icon_tray, and mana_badge sockets to API 3 plans.
typedef struct SsPlanCardAnchors {
    SsPlanAnchors base;
    float base_card_x, base_card_y;
    float attack_badge_x, attack_badge_y;
    float health_badge_x, health_badge_y;
    float icon_tray_x, icon_tray_y;
    float mana_badge_x, mana_badge_y;
} SsPlanCardAnchors;
SS_LUAU_API int32_t ss_luau_run_card_anchored_plan(
    SsLuauVm* vm, const uint8_t* bytecode, size_t len, const SsPlanInput* input,
    const SsPlanActor* targets, const SsPlanCardAnchors* card_anchors, uint32_t anchor_count,
    SsPlanTrack* tracks, uint32_t capacity, uint32_t* count, uint32_t* out_hooks,
    uint32_t budget, char* err, size_t err_cap);

// Fixed-size 32/64-bit invariant blittable event descriptor (416 bytes).
typedef struct SsLuauEventContext {
    int32_t  phase;
    int32_t  tick;
    float    progress;
    uint32_t seed;
    int32_t  damage;
    int32_t  target_index;
    int32_t  target_count;
    int32_t  reserved;
    char     spell_card_id[64];
    SsLuauActorInfo source;
    SsLuauActorInfo target;
} SsLuauEventContext;

// Fixed-size 32/64-bit invariant blittable output command (88 bytes).
typedef struct SsLuauVfxCmd {
    int32_t  cmd_type;
    int32_t  target_slot;
    int32_t  delay_ms;
    uint32_t rgba;
    int32_t  i0;
    int32_t  i1;
    float    f0;
    float    f1;
    float    f2;
    float    f3;
    char     str_arg[48];
} SsLuauVfxCmd;

// Returns SS_LUAU_ABI_VERSION (2).
SS_LUAU_API uint32_t ss_luau_abi_version(void);

// Creates a sandboxed Luau VM instance enforcing max_heap_bytes (0 => default 2 MiB).
SS_LUAU_API SsLuauVm* ss_luau_vm_create(size_t max_heap_bytes);

// Destroys a VM created by ss_luau_vm_create. Safe to pass NULL.
SS_LUAU_API void ss_luau_vm_destroy(SsLuauVm* vm);

// Compiles Luau source text into portable Luau bytecode (available when built with SS_LUAU_ENABLE_COMPILER).
// On SS_LUAU_OK, *out_bytecode is heap-allocated and must be freed via ss_luau_free_buffer().
SS_LUAU_API int32_t ss_luau_compile(
    const char* source,
    size_t len,
    uint8_t** out_bytecode,
    size_t* out_len,
    char* err_buf,
    size_t err_cap);

// Layout v1. Lengths count floats. See spellsource-authoring-sandbox/battlefield/CONTRACT.md.
// Input: physical viewport dimensions, native art dimensions, two board counts,
// then 17 source-image rects [center x, center y, width, height, scale].
// Output: viewport rects then two banks of 12 slots. Pass null code for defaults.
#define SS_BOARD_INPUT_FLOATS 91u
// Grid-aware clients append the actual physical pixels per source texel.
// The original 91-float form keeps its centered cover projection.
#define SS_BOARD_GRID_INPUT_FLOATS (SS_BOARD_INPUT_FLOATS + 1u)
// After the original 41 rectangles: hero and power (friendly, then enemy),
// friendly and enemy lane, then two banks of 12 per-slot overrides.
// -1 hides a backing, 0 inherits, 1 shows.
#define SS_BOARD_RECTS_FLOATS 205u
#define SS_BOARD_OUTPUT_FLOATS (SS_BOARD_RECTS_FLOATS + 6u + 24u)
SS_LUAU_API int32_t ss_luau_run_board_layout(
    SsLuauVm* vm, const uint8_t* code, size_t code_len,
    const float* input, size_t input_len, float* output, size_t output_len,
    char* err, size_t err_cap);

// Sandboxed computable card & battlefield-minion layout input (244 bytes across 32/64-bit targets).
// Surface: 0 = hand (Small Card), 1 = large (Inspector), 2 = battlefield (Minion/Champion).
typedef struct SsCardLayoutInput {
    int32_t  surface;
    int32_t  card_width;
    int32_t  card_height;
    int32_t  art_width_px;
    int32_t  art_height_px;
    int32_t  mana_cost;
    int32_t  base_mana_cost;
    int32_t  attack;
    int32_t  base_attack;
    int32_t  hp;
    int32_t  base_hp;
    int32_t  max_hp;
    int32_t  armor;
    int32_t  has_art;
    int32_t  has_description;
    int32_t  description_len;
    int32_t  active_icon_count;
    int32_t  is_opposing;
    int32_t  wide_desktop;
    int32_t  is_damaged;
    uint32_t seed;
    char     card_id[64];
    char     card_type[24];
    char     rarity[24];
    char     hero_class[48];
} SsCardLayoutInput;

// Evaluates a compiled card layout Luau program (`return function(ctx) ... end` or `{ plan_card_layout = ... }`)
// and writes a bounded CardLayoutSpec JSON overlay into `out_json` (`*out_json_len` excludes NUL terminator).
SS_LUAU_API int32_t ss_luau_run_card_layout(
    SsLuauVm* vm,
    const uint8_t* bytecode,
    size_t bytecode_len,
    const SsCardLayoutInput* input,
    char* out_json,
    size_t out_cap,
    size_t* out_json_len,
    uint32_t max_vm_insns,
    char* err_buf,
    size_t err_cap);
// Frees a buffer allocated by ss_luau_compile. Safe to pass NULL.
SS_LUAU_API void ss_luau_free_buffer(void* ptr);

// Executes a compiled status-effect Luau program against integer-grid pixel masks and outputs
// straight RGBA8 buffers (each width * height * 4 bytes, or NULL to ignore that layer).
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
    size_t err_cap);

// Executes a procedural 2D pixel-art sprite/cel-strip generator (`draw_sprite(frame_idx, frame_count)`
// or global `draw_sprite`). For each cel 0..frame_count-1, provides `back`, `front`, and `contour`
// working layers, flattens them (`back` -> `front` -> `contour` alpha-over), and writes sequential
// RGBA8 cels into `out_frames_rgba` (`frame_count * frame_width * frame_height * 4` bytes).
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
    size_t err_cap);

// Executes a VFX/Feel choreography hook (`on_event(evt, fx)` or returned table `{ on_event = ... }`)
// for Cast / FlightTick / Impact / StatusTick / Death and populates `out_cmds` up to `max_cmds`.
// Writes the number of emitted commands to `*out_cmd_count`.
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
    size_t err_cap);

#ifdef __cplusplus
}
#endif
