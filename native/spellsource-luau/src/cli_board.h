#pragma once

// Run the exact shipping resolver across a caller-supplied matrix. The CLI
// accepts only source on stdin. All other arguments are bounded numeric data.
static int check_board(int argc, char** argv, const std::string& source, uint8_t* bc, size_t len) {
    float in[SS_BOARD_GRID_INPUT_FLOATS]{};
    float out[SS_BOARD_OUTPUT_FLOATS]{};
    auto numbers = [](const char* s, float* dest, int count) {
        std::istringstream values(s);
        for (int i = 0; i < count; ++i) if (!(values >> dest[i])) return false;
        return (values >> std::ws).eof();
    };
    if (argc < 6 || argc > 132 || !numbers(argv[3], in + 2, 2) ||
        !numbers(argv[4], in + 6, SS_BOARD_INPUT_FLOATS - 6)) {
        std::puts(R"({"ok":false,"error":"Supply art size, 17 rectangles and 1..127 viewport/count probes"})");
        return 2;
    }
    std::ostringstream results;
    std::string problem;
    auto probe = [&](const uint8_t* program, size_t length) -> int {
        auto* vm = ss_luau_vm_create(0);
        if (!vm) return SS_LUAU_ERR_MEMORY_LIMIT;
        int status = SS_LUAU_OK;
        for (int i = 5; i < argc; ++i) {
            float view[5]{};
            const bool grid = numbers(argv[i], view, 5);
            if (!grid && !numbers(argv[i], view, 4)) {
                problem = "Expected viewport width height friendlyCount enemyCount [pixelScale]";
                status = SS_LUAU_ERR_INVALID_ARG;
                break;
            }
            in[0] = view[0]; in[1] = view[1]; in[4] = view[2]; in[5] = view[3];
            char err[512]{};
            in[SS_BOARD_INPUT_FLOATS] = view[4];
            status = ss_luau_run_board_layout(vm, program, length, in, grid ? SS_BOARD_GRID_INPUT_FLOATS : SS_BOARD_INPUT_FLOATS,
                                               out, SS_BOARD_OUTPUT_FLOATS, err, sizeof(err));
            if (status != SS_LUAU_OK) {
                problem = std::string(argv[i]) + ": " + err;
                break;
            }
            if (coverage::recording) continue;
            if (i > 5) results << ',';
            results << '[';
            for (unsigned j = 0; j < SS_BOARD_OUTPUT_FLOATS; ++j) {
                if (j) results << ',';
                results << out[j];
            }
            results << ']';
        }
        ss_luau_vm_destroy(vm);
        return status;
    };
    if (probe(bc, len) != SS_LUAU_OK) {
        std::printf("{\"ok\":false,\"error\":\"%s\"}\n", json_escape(problem.c_str()).c_str());
        return 3;
    }
    std::printf("{\"ok\":true,\"coverage\":%s,\"bytecodeB64\":\"%s\",\"layouts\":[%s]}\n",
                bc ? coverage::measure(source, probe).c_str() : "null",
                bc ? base64_encode(bc, len).c_str() : "", results.str().c_str());
    return 0;
}
