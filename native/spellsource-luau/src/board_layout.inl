// The Workshop and Unity resolve the same normalized board. No script gets
// engine objects, private hand data or a persistent reference to another call.
namespace {
namespace board {
constexpr const char* names[] = {
    "friendly_hero", "friendly_minion_lane", "friendly_hero_power", "friendly_weapon",
    "friendly_graveyard", "friendly_deck", "friendly_hand", "friendly_mana",
    "enemy_hero", "enemy_minion_lane", "enemy_hero_power", "enemy_weapon",
    "enemy_graveyard", "enemy_deck", "enemy_hand", "enemy_mana", "end_turn"
};
constexpr const char* fields[] = {"x", "y", "width", "height", "scale", "showTile"};
constexpr int regions = sizeof(names) / sizeof(names[0]);
constexpr int slots = 12;
static_assert(6 + regions * 5 == SS_BOARD_INPUT_FLOATS);
static_assert((regions + 2 * slots) * 5 == SS_BOARD_RECTS_FLOATS);

struct Call : ProtectedRunArgs {
    const float* input;
    float pitch;
    float result[SS_BOARD_OUTPUT_FLOATS];
};

static bool fits(float center, float size) {
    return size > 0 && size <= 1.00001f && center >= size * .5f - .00001f &&
           center <= 1.00001f - size * .5f;
}

static bool valid(const float* r) {
    return fits(r[0], r[2]) && fits(r[1], r[3]) && r[4] >= .125f && r[4] <= 4;
}

static void project(Call& c) {
    const float* in = c.input;
    const float cover = c.pitch;
    std::memcpy(c.result, in + 6, regions * 5 * sizeof(float));
    for (int axis = 0; axis < 2; ++axis) {
        const float zoom = cover * in[axis + 2] / in[axis];
        // An undersized painting has margin copies. Keep controls distributed
        // over the viewport instead of squeezing them into its center tile.
        if (zoom <= 1.f) continue;
        bool visible = true;
        for (int i = 0; i < regions; ++i) {
            const float* r = c.result + 5*i + axis;
            if (!fits(.5f + (r[0] - .5f)*zoom, r[2]*zoom)) visible = false;
        }
        if (visible) for (int i = 0; i < regions; ++i) {
            float* r = c.result + 5*i + axis;
            r[0] = .5f + (r[0] - .5f)*zoom;
            r[2] *= zoom;
        }
    }
}

static void number(lua_State* L, const char* key, float value) {
    lua_pushnumber(L, value);
    lua_setfield(L, -2, key);
}

static void rect(lua_State* L, const float* r) {
    lua_createtable(L, 0, 5);
    for (int i = 0; i < 5; ++i) number(L, fields[i], r[i]);
    lua_setreadonly(L, -1, 1);
}

static void context(lua_State* L, const Call& c) {
    lua_createtable(L, 0, 8);
    const char* keys[] = {"width", "height", "artWidth", "artHeight", "friendlyCount", "enemyCount"};
    for (int i = 0; i < 6; ++i) number(L, keys[i], c.input[i]);
    number(L, "aspect", c.input[0]/c.input[1]);
    number(L, "pixelScale", c.pitch);
    number(L, "viewWidth", c.input[0]/c.pitch);
    number(L, "viewHeight", c.input[1]/c.pitch);
    lua_createtable(L, 0, regions);
    for (int i = 0; i < regions; ++i) {
        rect(L, c.result + 5*i);
        lua_setfield(L, -2, names[i]);
    }
    lua_setreadonly(L, -1, 1);
    lua_setfield(L, -2, "regions");
    lua_setreadonly(L, -1, 1);
}

static int key(lua_State* L, const char* const* list, int count) {
    if (lua_type(L, -2) != LUA_TSTRING) luaL_error(L, "Use named layout fields");
    size_t n;
    const char* k = lua_tolstring(L, -2, &n);
    for (int i = 0; i < count; ++i)
        if (std::strlen(list[i]) == n && !std::memcmp(k, list[i], n)) return i;
    luaL_error(L, "Unknown layout field '%s'", k);
}

static void patch(lua_State* L, float* r, const char* name, float* tile = nullptr) {
    if (!lua_istable(L, -1)) luaL_error(L, "Return a rectangle for %s", name);
    lua_pushnil(L);
    while (lua_next(L, -2)) {
        const int field = key(L, fields, 6);
        if (field == 5) {
            if (!tile)
                luaL_error(L, "showTile only applies to hero, hero_power, minion_lane and slots");
            if (!lua_isboolean(L, -1)) luaL_error(L, "Expected a boolean for %s.showTile", name);
            *tile = lua_toboolean(L, -1) ? 1.f : -1.f;
            lua_pop(L, 1);
            continue;
        }
        if (lua_type(L, -1) != LUA_TNUMBER) luaL_error(L, "Expected a number for %s.%s", name, fields[field]);
        r[field] = float(lua_tonumber(L, -1));
        lua_pop(L, 1);
    }
    if (!valid(r)) luaL_error(L, "%s must fit the viewport with positive extents and scale 0.125..4", name);
}

static void distribute(Call& c, lua_State* L = nullptr, int hooks = 0) {
    if (L) context(L, c);
    for (int side = 0; side < 2; ++side) {
        const int count = int(c.input[4 + side]);
        if (!count) continue;
        const float* lane = c.result + 5*(1 + 8*side);
        const float step = std::min(lane[2]/count, lane[3]*c.input[1]/c.input[0]);
        for (int i = 0; i < count; ++i) {
            float* r = c.result + 5*(regions + slots*side + i);
            std::memcpy(r, lane, 5*sizeof(float));
            r[0] += (i - (count - 1)*.5f) * step;
            r[2] = step;
            if (!L) continue;
            lua_rawgetfield(L, hooks, "slot");
            lua_pushvalue(L, -2);
            lua_pushstring(L, side ? "enemy" : "friendly");
            lua_pushinteger(L, i + 1);
            lua_pushinteger(L, count);
            rect(L, r);
            lua_call(L, 5, 1);
            if (!lua_isnil(L, -1)) patch(L, r, "slot", c.result + SS_BOARD_RECTS_FLOATS + 6 + slots*side + i);
            lua_pop(L, 1);
        }
    }
    if (L) lua_pop(L, 1);
}

static int execute(lua_State* L) {
    auto& c = *static_cast<Call*>(lua_touserdata(L, 1));
    if (luau_load(L, "@battlefield", reinterpret_cast<const char*>(c.bytecode), c.bytecode_len, 0))
        luaL_error(L, "Could not load battlefield program");
#ifdef SS_LUAU_CLI
    const int root = coverage::retain(L);
#endif
    lua_call(L, 0, 1);
    if (!lua_istable(L, -1)) luaL_error(L, "Return {layout = function(ctx) ... end, slot = ...}");
    const int hooks = lua_gettop(L);
    const char* allowed[] = {"layout", "slot"};
    bool found[2]{};
    lua_pushnil(L);
    while (lua_next(L, hooks)) {
        const int i = key(L, allowed, 2);
        if (!lua_isfunction(L, -1)) luaL_error(L, "Expected a function for %s", allowed[i]);
        found[i] = true;
        lua_pop(L, 1);
    }
    if (!found[0] && !found[1]) luaL_error(L, "Supply layout or slot");
    lua_setreadonly(L, hooks, 1);
    if (found[0]) {
        lua_rawgetfield(L, hooks, "layout");
        context(L, c);
        lua_call(L, 1, 1);
        if (!lua_istable(L, -1)) luaL_error(L, "layout must return a table of named region patches");
        lua_pushnil(L);
        while (lua_next(L, -2)) {
            const int i = key(L, names, regions);
            const int tile = i == 0 ? 0 : i == 2 ? 1 : i == 8 ? 2 : i == 10 ? 3 : i == 1 ? 4 : i == 9 ? 5 : -1;
            patch(L, c.result + 5*i, names[i], tile < 0 ? nullptr : c.result + SS_BOARD_RECTS_FLOATS + tile);
            lua_pop(L, 1);
        }
        lua_pop(L, 1);
    }
    distribute(c, found[1] ? L : nullptr, hooks);
#ifdef SS_LUAU_CLI
    coverage::finish(L, root);
#endif
    return 0;
}

static int run(lua_State* L) {
    auto* c = static_cast<Call*>(static_cast<ProtectedRunArgs*>(lua_touserdata(L, 1)));
    lua_State* T = lua_newthread(L);
    luaL_sandboxthread(T);
    lua_pushcfunction(T, execute, "board_layout");
    lua_pushlightuserdata(T, c);
    if (lua_pcall(T, 1, 0, 0) != LUA_OK)
        luaL_error(L, "%s", lua_isstring(T, -1) ? lua_tostring(T, -1) : "Layout callback failed");
    lua_pushinteger(L, LUA_OK);
    return 1;
}
} // namespace board
} // namespace

extern "C" SS_LUAU_API int32_t ss_luau_run_board_layout(
    SsLuauVm* vm, const uint8_t* code, size_t code_len, const float* input, size_t input_len,
    float* output, size_t output_len, char* err, size_t err_cap) {
    if (!vm || !input || !output || (input_len != SS_BOARD_INPUT_FLOATS && input_len != SS_BOARD_GRID_INPUT_FLOATS) ||
        (output_len != SS_BOARD_OUTPUT_FLOATS && output_len != SS_BOARD_RECTS_FLOATS) || bool(code) != bool(code_len)) {
        write_err(err, err_cap, "Invalid board layout buffers");
        return SS_LUAU_ERR_INVALID_ARG;
    }
    for (int i = 0; i < 6; ++i) {
        const float n = input[i];
        if (!(n >= (i < 4 ? 1 : 0) && n <= (i < 4 ? 65536 : board::slots) && n == std::floor(n))) {
            write_err(err, err_cap, "Invalid viewport, art dimensions or minion count");
            return SS_LUAU_ERR_INVALID_ARG;
        }
    }
    for (int i = 0; i < board::regions; ++i) if (!board::valid(input + 6 + i*5)) {
        write_err(err, err_cap, board::names[i]);
        return SS_LUAU_ERR_INVALID_ARG;
    }
    board::Call c{};
    c.input = input;
    c.pitch = input_len == SS_BOARD_GRID_INPUT_FLOATS ? input[SS_BOARD_INPUT_FLOATS]
        : std::max(input[0]/input[2], input[1]/input[3]);
    if (!(c.pitch > 0 && c.pitch <= 65536)) {
        write_err(err, err_cap, "Invalid board pixel scale");
        return SS_LUAU_ERR_INVALID_ARG;
    }
    board::project(c);
    if (code) {
        vm->ctx = RunContext{};
        vm->ctx.max_vm_insns = 50000;
        c.vm = vm;
        c.bytecode = code;
        c.bytecode_len = code_len;
        const int rc = dispatch_protected_call(vm, board::run, "board_layout", &c, err, err_cap);
        if (rc != SS_LUAU_OK) return rc;
    } else board::distribute(c);
    std::memcpy(output, c.result, output_len * sizeof(float));
    return SS_LUAU_OK;
}
