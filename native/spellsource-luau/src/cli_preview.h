#pragma once
// CLI only. No replay opcodes, input callbacks or extra authority in the game VM.
#include "spellsource_luau.h"
#include <string>

struct PreviewInputs {
    const char* kind;
    bool targeted;
    unsigned recipients;
    std::string seats[2];
};

int preview_inputs(SsLuauVm* vm, const uint8_t* code, size_t length,
                   PreviewInputs& inputs, char* err, size_t capacity);
