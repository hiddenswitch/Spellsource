// ss_luau_cli.cpp — Authoring-time Luau bytecode compiler & sandboxed validator for build_spell_vfx
#include "spellsource_luau.h"
#include "cli_coverage.h"
#include "cli_preview.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <set>
#include <sstream>
#include <string>
#include <vector>

namespace {

static std::string base64_encode(const uint8_t* data, size_t len) {
    static constexpr char kTable[] =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((len + 2u) / 3u) * 4u);
    for (size_t i = 0; i < len; i += 3u) {
        uint32_t b0 = data[i];
        uint32_t b1 = (i + 1u < len) ? data[i + 1u] : 0u;
        uint32_t b2 = (i + 2u < len) ? data[i + 2u] : 0u;
        uint32_t triple = (b0 << 16u) | (b1 << 8u) | b2;
        out.push_back(kTable[(triple >> 18u) & 0x3Fu]);
        out.push_back(kTable[(triple >> 12u) & 0x3Fu]);
        out.push_back((i + 1u < len) ? kTable[(triple >> 6u) & 0x3Fu] : '=');
        out.push_back((i + 2u < len) ? kTable[triple & 0x3Fu] : '=');
    }
    return out;
}

static std::string json_escape(const char* s) {
    if (!s) return "";
    std::string out;
    for (const unsigned char* p = reinterpret_cast<const unsigned char*>(s); *p; ++p) {
        unsigned char c = *p;
        switch (c) {
            case '"':  out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n";  break;
            case '\r': out += "\\r";  break;
            case '\t': out += "\\t";  break;
            default:
                if (c < 0x20u) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned>(c));
                    out += buf;
                } else {
                    out.push_back(static_cast<char>(c));
                }
                break;
        }
    }
    return out;
}

static bool read_source(const std::string& path_or_dash, std::string* out) {
    std::ostringstream ss;
    if (path_or_dash == "-") {
        ss << std::cin.rdbuf();
    } else {
        std::ifstream ifs(path_or_dash, std::ios::binary);
        if (!ifs) return false;
        ss << ifs.rdbuf();
    }
    *out = ss.str();
    return true;
}

} // namespace

#include "cli_board.h"
#include "cli_card_layout.h"

int main(int argc, char** argv) {
    if (argc < 3) {
        std::fprintf(stderr,
            "Usage:\n"
            "  ss_luau_cli compile <file|-> [--validate-vfx|--validate-plan|--validate-status] [seed] [extra-target-card-id] [spell-card-id]\n"
            "  ss_luau_cli board <file|-> <art-width-height> <rectangles> <viewport-counts>...\n"
            "  ss_luau_cli card-layout <file|-> [seed]\n"
            "  ss_luau_cli preview <file|-> <action> <aimed|direct> <recipient-count>\n"
            "  ss_luau_cli render-sprite <file|-> <width> <height> <frames> [seed]\n");
        return 1;
    }

    const std::string mode = argv[1];
    const std::string input = argv[2];
    std::string src;
    if (!read_source(input, &src)) {
        std::printf("{\"ok\":false,\"error\":\"Failed to read Luau source file\"}\n");
        return 1;
    }

    if (mode == "board" && src.empty()) return check_board(argc, argv, src, nullptr, 0);
    uint8_t* bc = nullptr;
    size_t bc_len = 0;
    char err[512] = {};
    int32_t rc = ss_luau_compile(src.data(), src.size(), &bc, &bc_len, err, sizeof(err));
    if (rc != SS_LUAU_OK || !bc || bc_len == 0) {
        ss_luau_free_buffer(bc);
        std::printf("{\"ok\":false,\"status\":%d,\"error\":\"%s\"}\n",
                    rc, json_escape(err[0] ? err : "Luau compilation failed").c_str());
        return 2;
    }

    if (mode == "board") {
        const auto result = check_board(argc, argv, src, bc, bc_len);
        ss_luau_free_buffer(bc);
        return result;
    }

    if (mode == "card-layout") {
        const auto result = check_card_layout(argc, argv, src, bc, bc_len);
        ss_luau_free_buffer(bc);
        return result;
    }
    if (mode == "preview" && argc == 6) {
        PreviewInputs inputs{argv[3], !std::strcmp(argv[4], "aimed"), unsigned(std::atoi(argv[5])), {}};
        auto probe = [&](const uint8_t* program, size_t length) {
            auto* vm = ss_luau_vm_create(0);
            int status = preview_inputs(vm, program, length, inputs, err, sizeof(err));
            ss_luau_vm_destroy(vm);
            return status;
        };
        rc = probe(bc, bc_len);
        ss_luau_free_buffer(bc);
        if (rc != SS_LUAU_OK) {
            std::printf("{\"ok\":false,\"error\":\"%s\"}\n", json_escape(err).c_str());
            return 2;
        }
        const auto validated = inputs;
        const auto report = coverage::measure(src, probe);
        std::printf("{\"ok\":true,\"friend\":%s,\"opponent\":%s,\"coverage\":%s}\n",
                    validated.seats[0].c_str(), validated.seats[1].c_str(), report.c_str());
        return 0;
    }

    if (mode == "compile") {
        bool validate_vfx = (argc >= 4 && std::strcmp(argv[3], "--validate-vfx") == 0);
        bool plan = argc>=4 && std::strcmp(argv[3], "--validate-plan")==0;
        const bool status = argc >= 4 && std::strcmp(argv[3], "--validate-status") == 0;
        uint32_t hooks=0;
        // Report only resources exercised during the probes. The player resolves
        // the actual targets and conditional branches again for every live cast.
        std::set<std::string> bindings;
        auto probe = [&](const uint8_t* program, size_t length) -> int {
            const uint32_t seed = argc >= 5 ? static_cast<uint32_t>(std::strtoul(argv[4], nullptr, 10)) : 2166u;
            SsLuauVm* vm = ss_luau_vm_create(2u * 1024u * 1024u);
            if (!vm) return -1;
            if (status) {
                // ActorStatusCompositor draws once at tick zero. Exercise tiny and
                // large synthetic masks, including transparent and protected pixels.
                int run = SS_LUAU_OK;
                for (int w : {15, 54}) {
                    const int h = w == 15 ? 15 : 75;
                    const int pixels = w * h;
                    std::vector<uint8_t> ink(pixels), face(pixels), layers(pixels * 12);
                    for (int y = 2; y < h - 2; ++y) {
                        for (int x = 2; x < w - 2; ++x) {
                            ink[y*w+x] = 1;
                            if (y > h/2 && y < 4*h/5 && x > w/3 && x < 2*w/3) face[y*w+x] = 1;
                        }
                    }
                    run = ss_luau_run_status_program(vm, program, length, w, h, ink.data(),
                        face.data(), 0, seed, layers.data(), layers.data() + pixels * 4,
                        layers.data() + pixels * 8, 50000u, 250000u, err, sizeof(err));
                    if (run != SS_LUAU_OK) break;
                }
                ss_luau_vm_destroy(vm);
                return run;
            }
            coverage::sawEventHandler = false;
            // Probe each hook with both hero and minion snapshots before accepting the script.
            SsLuauEventContext evt{};
            evt.phase = SS_LUAU_PHASE_IMPACT;
            evt.tick = 0;
            evt.progress = 1.0f;
            evt.seed = seed;
            evt.damage = 3;
            evt.target_index = 0;
            evt.target_count = 1;
            std::snprintf(evt.spell_card_id, sizeof(evt.spell_card_id), "%s",
                argc >= 7 && argv[6][0] ? argv[6] : "spell_probe");
            evt.source.entity_id = 1;
            evt.source.is_hero = 1;
            evt.source.is_friendly = 1;
            evt.source.hp = 30;
            evt.source.max_hp = 30;
            evt.source.width_px = 32;
            evt.source.height_px = 36;
            std::snprintf(evt.source.card_id, sizeof(evt.source.card_id), "hero_probe_caster");
            evt.target.entity_id = 2;
            evt.target.is_hero = 1;
            evt.target.is_friendly = 0;
            evt.target.hp = 27;
            evt.target.max_hp = 30;
            evt.target.width_px = 32;
            evt.target.height_px = 36;
            std::snprintf(evt.target.card_id, sizeof(evt.target.card_id), "hero_probe_target");

            SsLuauVfxCmd cmds[32] = {};
            uint32_t cmd_count = 0;
            int32_t run_rc = SS_LUAU_OK;
            // Test both branches, including a three-target lane. Launch is independent of cast.
            const int scenarios = argc >= 6 && argv[5][0] ? 4 : 2;
            for (int scenario=0; scenario<scenarios && run_rc==SS_LUAU_OK; ++scenario) {
                const bool hero = scenario % 2 == 0;
                evt.target.is_hero = hero;
                evt.target.width_px = 32;
                evt.target.height_px = 36;
                if (!hero) {
                    evt.target.width_px=evt.target.height_px=15;
                    std::snprintf(evt.target.card_id,sizeof(evt.target.card_id),"minion_eye");
                }
                if (scenario >= 2) std::snprintf(evt.target.card_id, sizeof(evt.target.card_id), "%s", argv[5]);
                if (plan) {
                    SsPlanActor targets[3]={{evt.target,150,0},{evt.target,90,-20},{evt.target,-120,30}};
                    targets[1].actor.entity_id = 3;
                    targets[2].actor.entity_id = 4;
                    SsPlanTrack tracks[128]{};
                    SsPlanInput input{};
                    input.source=evt.source;
                    input.seed=evt.seed;
                    input.speed=6;
                    input.lift=.25f;
                    input.bend=.33f;
                    input.value=3;
                    std::snprintf(input.spell_card_id,sizeof(input.spell_card_id),"%s",evt.spell_card_id);
                    for (input.hook=0;input.hook<4 && run_rc==SS_LUAU_OK;++input.hook) {
                        input.target_count=input.hook==0 ? 0 : input.hook==1 && !hero ? 3 : 1;
                        input.release_tick=hero ? 1 : 0;
                        input.seed = evt.seed + (input.hook == 2 ? 1 : 0);
                        run_rc=ss_luau_run_vfx_plan(vm,program,length,&input,targets,tracks,128,&cmd_count,&hooks,50000u,err,sizeof(err));
                        for (uint32_t i = 0; i < cmd_count; ++i) {
                            const auto& t = tracks[i];
                            const auto prefix = std::to_string(input.hook) + "/";
                            if (t.kind == SS_CUE || (t.kind == SS_FLIGHT && !std::strcmp(t.name, "Missile")))
                                bindings.insert(prefix + "branch/" + t.name);
                            else if (t.kind == SS_FLIGHT || t.kind == SS_CLIP)
                                bindings.insert(prefix + "clip/" + t.name);
                            if (t.kind == SS_BURST) bindings.insert(prefix + "emitter/" + t.name);
                            if (t.wake[0]) bindings.insert(prefix + "emitter/" + t.wake);
                        }
                    }
                } else {
                    for (int phase=0;phase<5 && run_rc==SS_LUAU_OK;++phase) {
                        evt.phase=phase;
                        const int steps=phase==SS_LUAU_PHASE_FLIGHT_TICK ? 6 : 1;
                        for (evt.tick=0;evt.tick<steps && run_rc==SS_LUAU_OK;++evt.tick) {
                            evt.progress=phase==SS_LUAU_PHASE_IMPACT ? 1.f : evt.tick/6.f;
                            run_rc=ss_luau_run_vfx_event(vm,program,length,&evt,cmds,32u,&cmd_count,50000u,err,sizeof(err));
                            for (uint32_t i = 0; i < cmd_count; ++i) {
                                const auto& cmd = cmds[i];
                                if (cmd.cmd_type == SS_LUAU_CMD_PLAY_CLIP)
                                    bindings.insert(std::to_string(phase) + "/clip/" + cmd.str_arg);
                            }
                        }
                    }
                }
            }
            ss_luau_vm_destroy(vm);
            if (validate_vfx && run_rc == SS_LUAU_OK && !coverage::sawEventHandler) {
                std::snprintf(err, sizeof(err), "No recognized v2 event hook");
                return -1;
            }
            return run_rc;
        };
        std::string report = "null";
        if (validate_vfx || plan || status) {
            int run_rc = probe(bc, bc_len);
            if (run_rc != SS_LUAU_OK) {
                ss_luau_free_buffer(bc);
                std::printf("{\"ok\":false,\"status\":%d,\"error\":\"%s\"}\n",
                            run_rc, json_escape(err[0] ? err : "Luau VFX runtime validation failed").c_str());
                return 3;
            }
            const auto validatedHooks = hooks;
            const auto validatedBindings = bindings;
            report = coverage::measure(src, probe);
            hooks = validatedHooks;
            bindings = validatedBindings;
        }

        std::string b64 = base64_encode(bc, bc_len);
        ss_luau_free_buffer(bc);
        std::string manifest;
        for (const auto& name : bindings) {
            if (!manifest.empty()) manifest.push_back(',');
            manifest.push_back('"');
            manifest += json_escape(name.c_str());
            manifest.push_back('"');
        }
        std::printf("{\"ok\":true,\"abiVersion\":%u,\"planHooks\":%u,\"bindings\":[%s],\"coverage\":%s,\"bytecodeLen\":%zu,\"bytecodeB64\":\"%s\",\"statusValidated\":%s}\n",
                    ss_luau_abi_version(), hooks, manifest.c_str(), report.c_str(), bc_len, b64.c_str(), status ? "true" : "false");
        return 0;
    }

    if (mode == "render-sprite") {
        if (argc < 6) {
            ss_luau_free_buffer(bc);
            std::printf("{\"ok\":false,\"error\":\"render-sprite requires <width> <height> <frames> [seed]\"}\n");
            return 1;
        }
        int32_t w = std::atoi(argv[3]);
        int32_t h = std::atoi(argv[4]);
        int32_t n = std::atoi(argv[5]);
        uint32_t seed = (argc >= 7) ? static_cast<uint32_t>(std::strtoul(argv[6], nullptr, 10)) : 2166u;

        SsLuauVm* vm = ss_luau_vm_create(2u * 1024u * 1024u);
        if (!vm) {
            ss_luau_free_buffer(bc);
            std::printf("{\"ok\":false,\"error\":\"Failed to create sandboxed Luau VM\"}\n");
            return 3;
        }
        if (w <= 0 || h <= 0 || w > 512 || h > 512 || n <= 0 || n > 64) {
            ss_luau_vm_destroy(vm);
            ss_luau_free_buffer(bc);
            std::printf("{\"ok\":false,\"error\":\"Sprite dimensions out of allowed bounds (1..512 px, 1..64 frames)\"}\n");
            return 1;
        }
        std::vector<uint8_t> rgba(static_cast<size_t>(w) * static_cast<size_t>(h) * static_cast<size_t>(n) * 4u, 0u);
        int32_t run_rc = ss_luau_run_sprite_program(
            vm, bc, bc_len, w, h, n, seed, rgba.data(), 150000u, 500000u, err, sizeof(err));
        ss_luau_vm_destroy(vm);
        if (run_rc != SS_LUAU_OK) {
            ss_luau_free_buffer(bc);
            std::printf("{\"ok\":false,\"status\":%d,\"error\":\"%s\"}\n",
                        run_rc, json_escape(err[0] ? err : "Luau sprite runtime error").c_str());
            return 3;
        }
        auto report = coverage::measure(src, [&](const uint8_t* program, size_t length) -> int {
            SsLuauVm* measured = ss_luau_vm_create(2u * 1024u * 1024u);
            if (!measured) return -1;
            std::vector<uint8_t> scratch(rgba.size());
            int result = ss_luau_run_sprite_program(measured, program, length, w, h, n, seed,
                scratch.data(), 150000u, 500000u, err, sizeof(err));
            ss_luau_vm_destroy(measured);
            return result;
        });
        std::string bc_b64 = base64_encode(bc, bc_len);
        std::string rgba_b64 = base64_encode(rgba.data(), rgba.size());
        ss_luau_free_buffer(bc);
        std::printf("{\"ok\":true,\"abiVersion\":%u,\"width\":%d,\"height\":%d,\"frameCount\":%d,\"coverage\":%s,\"bytecodeB64\":\"%s\",\"rgbaB64\":\"%s\"}\n",
                    ss_luau_abi_version(), w, h, n, report.c_str(), bc_b64.c_str(), rgba_b64.c_str());
        return 0;
    }

    ss_luau_free_buffer(bc);
    std::printf("{\"ok\":false,\"error\":\"Unknown mode\"}\n");
    return 1;
}
