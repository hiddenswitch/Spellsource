// card_layout.inl — Sandboxed computable card & battlefield-minion layout Luau evaluator
namespace {
namespace card_layout {

static_assert(sizeof(SsCardLayoutInput) == 244, "SsCardLayoutInput must be 244 bytes across 32/64-bit targets");

constexpr int kMaxJsonDepth = 8;
constexpr size_t kMaxJsonOutBytes = 32768u;

struct Call : ProtectedRunArgs {
    const SsCardLayoutInput* input;
    char* out_json;
    size_t out_cap;
    size_t out_len;
};

static const char* surface_name(int32_t surface) {
    switch (surface) {
        case 1:  return "large";
        case 2:  return "battlefield";
        default: return "hand";
    }
}

static int l_snap_px(lua_State* L) {
    double v = luaL_checknumber(L, 1);
    double step = luaL_optnumber(L, 2, 1.0);
    if (!(step > 0.0)) step = 1.0;
    lua_pushnumber(L, std::floor(v / step + 0.5) * step);
    return 1;
}

static int l_art_to_ui(lua_State* L) {
    double px = luaL_checknumber(L, 1);
    lua_pushnumber(L, std::floor(px + 0.5) * 2.0);
    return 1;
}

static void push_context(lua_State* L, const SsCardLayoutInput& in) {
    lua_createtable(L, 0, 32);
    auto set_i = [&](const char* k, int32_t v) {
        lua_pushinteger(L, v);
        lua_setfield(L, -2, k);
    };
    auto set_b = [&](const char* k, bool v) {
        lua_pushboolean(L, v ? 1 : 0);
        lua_setfield(L, -2, k);
    };
    auto set_s = [&](const char* k, const char* v) {
        lua_pushstring(L, v ? v : "");
        lua_setfield(L, -2, k);
    };

    set_s("surface", surface_name(in.surface));
    set_b("is_hand", in.surface == 0);
    set_b("is_large", in.surface == 1);
    set_b("is_battlefield", in.surface == 2);
    set_i("card_width", in.card_width);
    set_i("card_height", in.card_height);
    set_i("art_width_px", in.art_width_px);
    set_i("art_height_px", in.art_height_px);
    set_i("sprite_width", in.art_width_px);
    set_i("sprite_height", in.art_height_px);
    set_i("mana_cost", in.mana_cost);
    set_i("base_mana_cost", in.base_mana_cost);
    set_i("attack", in.attack);
    set_i("base_attack", in.base_attack);
    set_i("hp", in.hp);
    set_i("base_hp", in.base_hp);
    set_i("max_hp", in.max_hp);
    set_i("armor", in.armor);
    set_b("is_buffed_attack", in.attack > in.base_attack);
    set_b("is_debuffed_attack", in.attack < in.base_attack);
    set_b("is_buffed_hp", in.max_hp > in.base_hp);
    set_b("is_damaged", in.is_damaged != 0 || in.hp < in.max_hp);
    set_b("has_art", in.has_art != 0);
    set_b("has_description", in.has_description != 0);
    set_i("description_len", in.description_len);
    set_i("icon_count", in.active_icon_count);
    set_b("is_opposing", in.is_opposing != 0);
    set_b("wide_desktop", in.wide_desktop != 0);
    lua_pushnumber(L, static_cast<double>(in.seed));
    lua_setfield(L, -2, "seed");
    set_s("card_id", in.card_id);
    set_s("card_type", in.card_type);
    set_s("rarity", in.rarity);
    set_s("hero_class", in.hero_class);
    lua_pushcfunction(L, l_snap_px, "snap_px");
    lua_setfield(L, -2, "snap_px");
    lua_pushcfunction(L, l_art_to_ui, "art_to_ui");
    lua_setfield(L, -2, "art_to_ui");
    lua_setreadonly(L, -1, 1);
}

struct JsonSink {
    char* buf;
    size_t cap;
    size_t len;

    bool put_char(char c) {
        if (len + 1 >= cap) return false;
        buf[len++] = c;
        buf[len] = '\0';
        return true;
    }

    bool put_raw(const char* s, size_t n) {
        if (len + n >= cap) return false;
        std::memcpy(buf + len, s, n);
        len += n;
        buf[len] = '\0';
        return true;
    }

    bool put_cstr(const char* s) {
        return put_raw(s, std::strlen(s));
    }

    bool put_json_string(const char* s, size_t n) {
        if (!put_char('"')) return false;
        for (size_t i = 0; i < n; ++i) {
            unsigned char c = static_cast<unsigned char>(s[i]);
            switch (c) {
                case '"':  if (!put_cstr("\\\"")) return false; break;
                case '\\': if (!put_cstr("\\\\")) return false; break;
                case '\n': if (!put_cstr("\\n"))  return false; break;
                case '\r': if (!put_cstr("\\r"))  return false; break;
                case '\t': if (!put_cstr("\\t"))  return false; break;
                default:
                    if (c < 0x20u) {
                        char esc[8];
                        std::snprintf(esc, sizeof(esc), "\\u%04x", static_cast<unsigned>(c));
                        if (!put_cstr(esc)) return false;
                    } else {
                        if (!put_char(static_cast<char>(c))) return false;
                    }
                    break;
            }
        }
        return put_char('"');
    }
};

static void serialize_value(lua_State* L, int idx, int depth, JsonSink& sink) {
    if (depth > kMaxJsonDepth) {
        luaL_error(L, "Card layout table exceeds maximum nesting depth (%d)", kMaxJsonDepth);
    }
    if (idx < 0) idx = lua_gettop(L) + idx + 1;
    const int t = lua_type(L, idx);
    switch (t) {
        case LUA_TNIL:
            if (!sink.put_cstr("null")) luaL_error(L, "Card layout JSON output buffer exceeded");
            return;
        case LUA_TBOOLEAN:
            if (!sink.put_cstr(lua_toboolean(L, idx) ? "true" : "false"))
                luaL_error(L, "Card layout JSON output buffer exceeded");
            return;
        case LUA_TNUMBER: {
            double v = lua_tonumber(L, idx);
            if (!std::isfinite(v)) luaL_error(L, "Card layout numbers must be finite");
            char num[64];
            if (std::floor(v) == v && v >= -2147483648.0 && v <= 2147483647.0) {
                std::snprintf(num, sizeof(num), "%lld", static_cast<long long>(v));
            } else {
                std::snprintf(num, sizeof(num), "%.6g", v);
            }
            if (!sink.put_cstr(num)) luaL_error(L, "Card layout JSON output buffer exceeded");
            return;
        }
        case LUA_TSTRING: {
            size_t n = 0;
            const char* s = lua_tolstring(L, idx, &n);
            if (std::strlen(s) != n) luaL_error(L, "Card layout strings cannot contain embedded NUL bytes");
            if (!sink.put_json_string(s, n)) luaL_error(L, "Card layout JSON output buffer exceeded");
            return;
        }
        case LUA_TTABLE: {
            luaL_checkstack(L, 8, "Card layout JSON stack overflow");
            int array_len = lua_objlen(L, idx);
            int key_count = 0;
            bool is_dense_array = false;
            int max_int_key = 0;
            bool all_int_keys = true;

            lua_pushnil(L);
            while (lua_next(L, idx)) {
                ++key_count;
                if (lua_type(L, -2) == LUA_TNUMBER) {
                    double k = lua_tonumber(L, -2);
                    int ik = static_cast<int>(k);
                    if (k == static_cast<double>(ik) && ik >= 1) {
                        if (ik > max_int_key) max_int_key = ik;
                    } else {
                        all_int_keys = false;
                    }
                } else if (lua_type(L, -2) == LUA_TSTRING) {
                    all_int_keys = false;
                } else {
                    luaL_error(L, "Card layout table keys must be strings or 1..N array indices");
                }
                lua_pop(L, 1);
            }

            if (key_count == 0) {
                // Top-level empty table is an object {}; nested empty table defaults to [] only for array slots,
                // which both Newtonsoft.Json and JS handle cleanly when empty object/array is checked.
                if (!sink.put_cstr(depth == 0 ? "{}" : "[]"))
                    luaL_error(L, "Card layout JSON output buffer exceeded");
                return;
            }

            is_dense_array = all_int_keys && max_int_key == key_count && array_len == key_count;
            if (depth == 0 && is_dense_array) {
                luaL_error(L, "plan_card_layout must return a named layout table, not an array");
            }

            if (is_dense_array) {
                if (!sink.put_char('[')) luaL_error(L, "Card layout JSON output buffer exceeded");
                for (int i = 1; i <= key_count; ++i) {
                    if (i > 1 && !sink.put_char(',')) luaL_error(L, "Card layout JSON output buffer exceeded");
                    lua_rawgeti(L, idx, i);
                    serialize_value(L, lua_gettop(L), depth + 1, sink);
                    lua_pop(L, 1);
                }
                if (!sink.put_char(']')) luaL_error(L, "Card layout JSON output buffer exceeded");
            } else {
                if (all_int_keys) {
                    luaL_error(L, "Sparse numeric arrays are not allowed in card layout output");
                }
                if (!sink.put_char('{')) luaL_error(L, "Card layout JSON output buffer exceeded");
                bool first = true;
                lua_pushnil(L);
                while (lua_next(L, idx)) {
                    if (lua_type(L, -2) != LUA_TSTRING) {
                        luaL_error(L, "Mixed string and integer keys are not allowed in card layout tables");
                    }
                    if (!first && !sink.put_char(',')) luaL_error(L, "Card layout JSON output buffer exceeded");
                    first = false;
                    size_t kn = 0;
                    const char* ks = lua_tolstring(L, -2, &kn);
                    if (!sink.put_json_string(ks, kn) || !sink.put_char(':'))
                        luaL_error(L, "Card layout JSON output buffer exceeded");
                    serialize_value(L, lua_gettop(L), depth + 1, sink);
                    lua_pop(L, 1);
                }
                if (!sink.put_char('}')) luaL_error(L, "Card layout JSON output buffer exceeded");
            }
            return;
        }
        default:
            luaL_error(L, "Unsupported Luau type '%s' in card layout output", lua_typename(L, t));
    }
}

static int execute(lua_State* L) {
    auto& c = *static_cast<Call*>(lua_touserdata(L, 1));
    if (luau_load(L, "@card_layout", reinterpret_cast<const char*>(c.bytecode), c.bytecode_len, 0)) {
        luaL_error(L, "Could not load card layout program");
    }
#ifdef SS_LUAU_CLI
    const int root = coverage::retain(L);
#endif
    lua_call(L, 0, 1);

    if (lua_istable(L, -1)) {
        lua_getfield(L, -1, "plan_card_layout");
        if (!lua_isfunction(L, -1)) {
            lua_pop(L, 1);
            lua_getfield(L, -1, "layout");
        }
        if (lua_isfunction(L, -1)) {
            lua_remove(L, -2);
        } else {
            lua_pop(L, 1);
        }
    }

    if (!lua_isfunction(L, -1)) {
        luaL_error(L, "Return a function(ctx) or { plan_card_layout = function(ctx) ... end }");
    }

    push_context(L, *c.input);
    lua_call(L, 1, 1);

    if (lua_isnil(L, -1)) {
        JsonSink sink{c.out_json, c.out_cap, 0};
        if (!sink.put_cstr("{}")) luaL_error(L, "Card layout JSON output buffer exceeded");
        c.out_len = sink.len;
    } else if (lua_istable(L, -1)) {
        JsonSink sink{c.out_json, c.out_cap, 0};
        serialize_value(L, lua_gettop(L), 0, sink);
        c.out_len = sink.len;
    } else {
        luaL_error(L, "plan_card_layout(ctx) must return a table (or nil)");
    }

#ifdef SS_LUAU_CLI
    coverage::finish(L, root);
#endif
    return 0;
}

static int run(lua_State* L) {
    auto* c = static_cast<Call*>(static_cast<ProtectedRunArgs*>(lua_touserdata(L, 1)));
    lua_State* T = lua_newthread(L);
    luaL_sandboxthread(T);
    lua_pushcfunction(T, execute, "card_layout");
    lua_pushlightuserdata(T, c);
    if (lua_pcall(T, 1, 0, 0) != LUA_OK) {
        luaL_error(L, "%s", lua_isstring(T, -1) ? lua_tostring(T, -1) : "Card layout callback failed");
    }
    lua_pushinteger(L, LUA_OK);
    return 1;
}

} // namespace card_layout
} // namespace

extern "C" SS_LUAU_API int32_t ss_luau_run_card_layout(
    SsLuauVm* vm,
    const uint8_t* bytecode,
    size_t bytecode_len,
    const SsCardLayoutInput* input,
    char* out_json,
    size_t out_cap,
    size_t* out_json_len,
    uint32_t max_vm_insns,
    char* err_buf,
    size_t err_cap) {
    write_err(err_buf, err_cap, "");
    if (out_json_len) *out_json_len = 0;
    if (out_json && out_cap > 0) out_json[0] = '\0';
    if (!vm || !vm->L || !bytecode || bytecode_len == 0 || !input || !out_json || out_cap < 4) {
        write_err(err_buf, err_cap, "Invalid argument to ss_luau_run_card_layout");
        return SS_LUAU_ERR_INVALID_ARG;
    }

    const size_t bounded_cap = std::min<size_t>(out_cap, card_layout::kMaxJsonOutBytes);
    vm->ctx = RunContext{};
    vm->ctx.seed = input->seed;
    vm->ctx.max_vm_insns = max_vm_insns > 0 ? max_vm_insns : 50000u;
    vm->ctx.rng.seed(static_cast<uint64_t>(input->seed) ^
                     (static_cast<uint64_t>(input->surface) * 0x9E3779B97F4A7C15ULL));

    card_layout::Call c{};
    c.vm = vm;
    c.bytecode = bytecode;
    c.bytecode_len = bytecode_len;
    c.input = input;
    c.out_json = out_json;
    c.out_cap = bounded_cap;
    c.out_len = 0;

    int32_t rc = dispatch_protected_call(vm, card_layout::run, "card_layout", &c, err_buf, err_cap);
    if (rc != SS_LUAU_OK) {
        out_json[0] = '\0';
        return rc;
    }
    if (out_json_len) *out_json_len = c.out_len;
    return SS_LUAU_OK;
}
