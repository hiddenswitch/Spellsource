// Included next to the event adapter to share sandbox, actor and allocation logic.
static_assert(sizeof(SsPlanActor)==168 && sizeof(SsPlanInput)==256 && sizeof(SsPlanTrack)==152);
static const char* plan_hooks[] = {"plan_cast","plan_launch","plan_reaction","plan_status"};

static void number_field(lua_State* L, const char* name, double value) {
    lua_pushnumber(L, value);
    lua_setfield(L, -2, name);
}

static void plan_actor(lua_State* L, const SsLuauActorInfo& actor, int slot, float x, float y) {
    push_actor_table(L, actor, false);
    number_field(L, "slot", slot);
    lua_createtable(L, 0, 3);
    number_field(L,"x",x);
    number_field(L,"y",y);
    number_field(L,"slot",slot);
    lua_setreadonly(L,-1,1);
    lua_setfield(L,-2,slot ? "torso" : "cast");
    lua_setreadonly(L,-1,1);
}

static int whole(lua_State* L, int idx, int lo, int hi) {
    double n = luaL_checknumber(L,idx);
    if (!(n >= lo && n <= hi && std::floor(n) == n))
        luaL_error(L, "Expected integer in [%d,%d]",lo,hi);
    return static_cast<int>(n);
}

static int plan_slot(lua_State* L, int idx) {
    luaL_checktype(L,idx,LUA_TTABLE);
    lua_getfield(L,idx,"slot");
    int v = lua_isnil(L,-1) ? 0 : whole(L,-1,0,get_vm(L)->ctx.plan->target_count);
    lua_pop(L,1);
    return v;
}

static float coordinate(lua_State* L,int idx,const char* key) {
    luaL_checktype(L,idx,LUA_TTABLE);
    lua_getfield(L,idx,key);
    double n = luaL_checknumber(L,-1);
    if (!(n >= -4096 && n <= 4096)) luaL_error(L,"Invalid art pixel coordinate");
    lua_pop(L,1);
    return static_cast<float>(n);
}

static void point(lua_State* L,int idx,float& x,float& y) {
    x = coordinate(L,idx,"x");
    y = coordinate(L,idx,"y");
}

static void identifier(lua_State* L,int idx,char* dest) {
    size_t n=0;
    const char* key=luaL_checklstring(L,idx,&n);
    if (!n || n>=48 || std::strlen(key)!=n) luaL_error(L,"Expected a resource name of 1..47 bytes");
    for (size_t i=0;i<n;++i)
        if (static_cast<unsigned char>(key[i])<32 || static_cast<unsigned char>(key[i])>126)
            luaL_error(L,"Use ASCII resource names");
    std::memcpy(dest,key,n);
}

// Build on the stack. A caught argument error cannot leave a partial track behind.
template<int Kind> static int plan_add(lua_State* L) {
    auto& ctx = get_vm(L)->ctx;
    if (ctx.cmd_count >= ctx.max_cmds) {
        ctx.overflow = true;
        luaL_error(L,"Plan track budget exceeded");
    }
    const int hook = ctx.plan->hook;
    if ((Kind==SS_CONTACT || Kind==SS_FLIGHT) && hook!=1)
        luaL_error(L,"Only plan_launch can schedule a flight or contact");
    if (Kind==SS_CUE && hook==3)
        luaL_error(L,"Use a clip or burst in a status loop");
    SsPlanTrack a{};
    a.kind = Kind;
    if constexpr (Kind==SS_FLIGHT) {
        identifier(L,2,a.name);
        point(L,3,a.x,a.y);
        point(L,4,a.c1x,a.c1y);
        point(L,5,a.c2x,a.c2y);
        point(L,6,a.end_x,a.end_y);
        a.from_slot = plan_slot(L,3);
        a.slot = plan_slot(L,6);
        a.at = whole(L,7,0,71);
        a.duration = whole(L,8,3,72);
        if (!lua_isnoneornil(L,9)) {
            if (!std::strcmp(a.name,"Missile")) luaL_error(L,"The Missile branch already includes its wake");
            identifier(L,9,a.wake);
        }
    } else if constexpr (Kind==SS_CONTACT) {
        a.slot = plan_slot(L,2);
        if (!a.slot) luaL_error(L,"Contact requires a resolved target");
        if (lua_istable(L,3)) {
            lua_getfield(L,3,"id");
            int id = whole(L,-1,1,static_cast<int>(ctx.cmd_count));
            lua_pop(L,1);
            auto& f=ctx.tracks[id-1];
            if (f.kind!=SS_FLIGHT || f.slot!=a.slot) luaL_error(L,"Flight must end at this target");
            a.at=f.at+f.duration;
        } else a.at=whole(L,3,0,71);
        for (uint32_t i=0;i<ctx.cmd_count;i++)
            if (ctx.tracks[i].kind==SS_CONTACT && ctx.tracks[i].slot==a.slot)
                luaL_error(L,"Duplicate contact for target occurrence");
    } else if constexpr (Kind==SS_OFFSET) {
        a.slot=plan_slot(L,2);
        point(L,3,a.x,a.y);
        a.at=whole(L,4,0,71);
        a.duration=whole(L,5,1,72);
    } else {
        identifier(L,Kind==SS_TAG ? 3 : 2,a.name);
        a.slot=plan_slot(L,Kind==SS_TAG ? 2 : 3);
        if (Kind==SS_CUE && std::strcmp(a.name,"Cast") && std::strcmp(a.name,"Hit"))
            luaL_error(L,"Expected a Cast or Hit cue");
        if (Kind!=SS_TAG) point(L,3,a.x,a.y);
        a.at=whole(L,4,0,71);
        if (Kind==SS_BURST) a.count=whole(L,5,1,128);
    }
    if (Kind==SS_BURST || Kind==SS_FLIGHT) {
        int total = Kind==SS_FLIGHT ? 1 : a.count;
        for (uint32_t i=0;i<ctx.cmd_count;++i)
            if (ctx.tracks[i].kind==Kind) total += Kind==SS_FLIGHT ? 1 : ctx.tracks[i].count;
        if (total>(Kind==SS_FLIGHT ? 16 : 512)) luaL_error(L,"Flight or burst budget exceeded");
    }
    if (a.at+std::max(a.duration,1)>72) luaL_error(L,"Plan exceeds six seconds");
    ctx.tracks[ctx.cmd_count++]=a;
    if (Kind==SS_FLIGHT) {
        lua_createtable(L,0,3);
        number_field(L,"id",ctx.cmd_count);
        number_field(L,"start",a.at);
        number_field(L,"arrival",a.at+a.duration);
        lua_setreadonly(L,-1,1);
    } else lua_pushinteger(L,a.at);
    return 1;
}

static const luaL_Reg plan_methods[] = {
    {"tag",plan_add<SS_TAG>},{"clip",plan_add<SS_CLIP>},{"flight",plan_add<SS_FLIGHT>},
    {"contact",plan_add<SS_CONTACT>},{"burst",plan_add<SS_BURST>},{"cue",plan_add<SS_CUE>},
    {"offset",plan_add<SS_OFFSET>},{nullptr,nullptr}
};

static void push_plan_tables(lua_State* L,const RunContext& ctx) {
    const auto& a=*ctx.plan;
    lua_createtable(L,0,13);
    number_field(L,"fps",12);
    number_field(L,"ppu",50);
    number_field(L,"release_tick",a.release_tick);
    number_field(L,"seed",a.seed);
    number_field(L,"speed",a.speed);
    number_field(L,"bend",a.bend);
    number_field(L,"lift",a.lift);
    number_field(L,"value",a.value);
    lua_pushstring(L,a.spell_card_id);
    lua_setfield(L,-2,"spell_card_id");
    plan_actor(L,a.source,0,0,0);
    lua_setfield(L,-2,"source");
    lua_createtable(L,a.target_count,0);
    for (int i=0;i<a.target_count;i++) {
        const auto& t=ctx.targets[i];
        plan_actor(L,t.actor,i+1,t.x,t.y);
        lua_rawseti(L,-2,i+1);
    }
    lua_setreadonly(L,-1,1);
    lua_setfield(L,-2,"targets");
    lua_setreadonly(L,-1,1);
    lua_createtable(L,0,7);
    for (auto* method=plan_methods;method->func;method++) {
        lua_pushcfunction(L,method->func,method->name);
        lua_setfield(L,-2,method->name);
    }
    lua_setreadonly(L,-1,1);
}
