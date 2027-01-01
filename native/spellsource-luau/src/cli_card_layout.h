#pragma once

// Validates a computable card layout Luau program across hand, large inspector, and 3D battlefield
// (normal, buffed/damaged, opposing, and spell/minion probes) and emits compiled bytecode + coverage.
static int check_card_layout(int argc, char** argv, const std::string& source, uint8_t* bc, size_t len) {
    uint32_t seed = (argc >= 4) ? static_cast<uint32_t>(std::strtoul(argv[3], nullptr, 10)) : 2166u;
    std::string sample_hand = "{}";
    std::string sample_battlefield = "{}";
    std::string problem;

    auto probe = [&](const uint8_t* program, size_t length) -> int {
        SsLuauVm* vm = ss_luau_vm_create(2u * 1024u * 1024u);
        if (!vm) return SS_LUAU_ERR_MEMORY_LIMIT;

        struct ProbeCase {
            int32_t surface;
            int32_t w, h, art_w, art_h;
            int32_t mana, atk, base_atk, hp, base_hp, max_hp;
            int32_t has_desc, icons, opposing, wide, damaged;
            const char* card_type;
            const char* rarity;
        };

        const ProbeCase cases[] = {
            {0, 124, 190, 36, 36, 3, 4, 4, 5, 5, 5, 1, 2, 0, 1, 0, "MINION", "RARE"},
            {1, 248, 380, 48, 52, 6, 8, 5, 7, 6, 9, 1, 5, 0, 1, 1, "MINION", "LEGENDARY"},
            {2,  42,  25, 34, 38, 3, 6, 4, 3, 5, 5, 0, 3, 0, 1, 1, "MINION", "EPIC"},
            {2,  42,  25, 22, 24, 2, 1, 2, 2, 2, 2, 0, 1, 1, 0, 0, "MINION", "COMMON"},
            {0, 124, 190, 32, 32, 2, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, "SPELL",  "COMMON"},
        };

        char out_buf[16384];
        char err[512] = {};
        int status = SS_LUAU_OK;
        for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); ++i) {
            const auto& p = cases[i];
            SsCardLayoutInput in{};
            in.surface = p.surface;
            in.card_width = p.w;
            in.card_height = p.h;
            in.art_width_px = p.art_w;
            in.art_height_px = p.art_h;
            in.mana_cost = p.mana;
            in.base_mana_cost = p.mana;
            in.attack = p.atk;
            in.base_attack = p.base_atk;
            in.hp = p.hp;
            in.base_hp = p.base_hp;
            in.max_hp = p.max_hp;
            in.has_art = 1;
            in.has_description = p.has_desc;
            in.description_len = p.has_desc ? 42 : 0;
            in.active_icon_count = p.icons;
            in.is_opposing = p.opposing;
            in.wide_desktop = p.wide;
            in.is_damaged = p.damaged;
            in.seed = seed;
            std::snprintf(in.card_id, sizeof(in.card_id), "card_probe_%zu", i);
            std::snprintf(in.card_type, sizeof(in.card_type), "%s", p.card_type);
            std::snprintf(in.rarity, sizeof(in.rarity), "%s", p.rarity);
            std::snprintf(in.hero_class, sizeof(in.hero_class), "AMBER");

            size_t out_len = 0;
            status = ss_luau_run_card_layout(
                vm, program, length, &in, out_buf, sizeof(out_buf), &out_len, 50000u, err, sizeof(err));
            if (status != SS_LUAU_OK) {
                problem = err[0] ? err : "Card layout probe failed";
                break;
            }
            if (!coverage::recording) {
                if (i == 0) sample_hand.assign(out_buf, out_len);
                else if (i == 2) sample_battlefield.assign(out_buf, out_len);
            }
        }

        ss_luau_vm_destroy(vm);
        return status;
    };

    int rc = probe(bc, len);
    if (rc != SS_LUAU_OK) {
        std::printf("{\"ok\":false,\"status\":%d,\"error\":\"%s\"}\n",
                    rc, json_escape(problem.c_str()).c_str());
        return 3;
    }

    const auto report = coverage::measure(source, probe);
    std::printf("{\"ok\":true,\"abiVersion\":%u,\"coverage\":%s,\"bytecodeB64\":\"%s\",\"sampleHand\":%s,\"sampleBattlefield\":%s}\n",
                ss_luau_abi_version(), report.c_str(), base64_encode(bc, len).c_str(),
                sample_hand.c_str(), sample_battlefield.c_str());
    return 0;
}
