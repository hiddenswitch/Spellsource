// Only the authoring CLI measures line coverage. Never put coverage instructions
// into an asset, the shared library or the browser player.
#pragma once
#include "lua.h"
#include "luacode.h"
#include <cstdlib>
#include <map>
#include <sstream>
#include <string>

namespace coverage {
inline bool recording = false;
inline bool sawEventHandler = false;
inline std::map<int, int64_t> lines;

inline void collect(void*, const char*, int, int, const int* hits, size_t size) {
    for (size_t i = 1; i < size; ++i)
        if (hits[i] >= 0) lines[int(i)] += hits[i];
}

// Keep the root closure below the result, so nested handlers share its counters.
inline int retain(lua_State* thread) {
    if (!recording) return 0;
    int root = lua_gettop(thread);
    lua_pushvalue(thread, root);
    return root;
}

inline void finish(lua_State* thread, int root) {
    if (!root) return;
    lua_getcoverage(thread, root, nullptr, collect);
    lua_remove(thread, root);
}

// Replay only after validating the actual shipped bytecode. Instrumentation can
// cost extra VM memory. Report an unavailable measurement instead of partial data.
template <typename Probe>
std::string measure(const std::string& source, Probe probe) {
    lua_CompileOptions opts{};
    opts.optimizationLevel = opts.debugLevel = opts.coverageLevel = 1;
    size_t length = 0;
    char* measured = luau_compile(source.data(), source.size(), &opts, &length);
    lines.clear();
    recording = true;
    bool ok = measured && length && measured[0] &&
        probe(reinterpret_cast<const uint8_t*>(measured), length) == SS_LUAU_OK;
    recording = false;
    std::free(measured);
    if (!ok || lines.empty()) return "null";
    std::ostringstream hits, missed;
    size_t covered = 0;
    for (const auto& [line, count] : lines) {
        if (count) {
            if (covered++) hits << ',';
            hits << '"' << line << "\":" << count;
        } else {
            if (missed.tellp() > 0) missed << ',';
            missed << line;
        }
    }
    std::ostringstream json;
    json << R"({"covered":)" << covered << R"(,"total":)" << lines.size()
         << R"(,"missed":[)" << missed.str() << R"(],"hits":{)" << hits.str() << "}}";
    return json.str();
}
} // namespace coverage
