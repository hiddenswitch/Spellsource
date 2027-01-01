// Included next to the event adapter to share sandbox, actor and allocation logic.
static_assert(sizeof(SsPlanActor)==168 && sizeof(SsPlanInput)==256 && sizeof(SsPlanTrack)==152);
static const char* plan_hooks[] = {"plan_cast","plan_launch","plan_reaction","plan_status"};

static void number_field(lua_State* L, const char* name, double value) {
    lua_pushnumber(L, value);
    lua_setfield(L, -2, name);
}

static_assert(sizeof(SsPlanAnchors)==96);
static_assert(sizeof(SsPlanCardAnchors)==136);
static void plan_actor(lua_State* L,const SsLuauActorInfo& actor,int slot,float x,float y) {
    push_actor_table(L, actor, false);
    number_field(L, "slot", slot);
    auto attach = [&](const char* name,float dx,float dy) {
        lua_createtable(L,0,3);
        number_field(L,"x",x+dx);
        number_field(L,"y",y+dy);
        number_field(L,"slot",slot);
        lua_setreadonly(L,-1,1);
        lua_setfield(L,-2,name);
    };
    const auto* card_offsets=get_vm(L)->ctx.card_anchors;
    const auto* offsets=get_vm(L)->ctx.anchors;
    // Offline probes have no scene. The game always provides the measured points.
    const float h=actor.height_px*0.5f;
    const SsPlanAnchors a=card_offsets ? card_offsets[slot].base : offsets ? offsets[slot] :
        SsPlanAnchors{0,0,0,-h,0,h,actor.width_px*(slot ? -0.35f : 0.35f),0,
                      0,slot ? 68.f : -64.f,0,slot ? -64.f : 68.f,38,32,
                      0,0,-22,-32,18,24,0,slot ? 68.f : -64.f,80,45};
    const float base_card_x = card_offsets ? card_offsets[slot].base_card_x : 0.f;
    const float base_card_y = card_offsets ? card_offsets[slot].base_card_y : -h;
    const float attack_x = card_offsets ? card_offsets[slot].attack_badge_x : -12.f;
    const float attack_y = card_offsets ? card_offsets[slot].attack_badge_y : (-h - 6.f);
    const float health_x = card_offsets ? card_offsets[slot].health_badge_x : 12.f;
    const float health_y = card_offsets ? card_offsets[slot].health_badge_y : (-h - 6.f);
    const float tray_x = card_offsets ? card_offsets[slot].icon_tray_x : 0.f;
    const float tray_y = card_offsets ? card_offsets[slot].icon_tray_y : (-h - 17.f);
    const float mana_x = card_offsets ? card_offsets[slot].mana_badge_x : -16.f;
    const float mana_y = card_offsets ? card_offsets[slot].mana_badge_y : (h + 4.f);

    attach(slot ? "torso" : "cast",0,0);
    attach("center",a.center_x,a.center_y);
    attach("feet",a.feet_x,a.feet_y);
    attach("crown",a.crown_x,a.crown_y);
    attach("hand",a.hand_x,a.hand_y);
    attach("owner_hand",a.hand_zone_x,a.hand_zone_y);
    attach("opposing_hand",a.other_hand_x,a.other_hand_y);
    attach("graveyard",a.grave_x,a.grave_y);
    attach("hero",a.hero_x,a.hero_y);
    attach("lun",a.lun_x,a.lun_y);
    attach("drop",a.drop_x,a.drop_y);
    attach("destination",a.destination_x,a.destination_y);
    attach("opposing_hero",a.opposing_hero_x,a.opposing_hero_y);
    attach("base_card",base_card_x,base_card_y);
    attach("pedestal",base_card_x,base_card_y);
    attach("attack_badge",attack_x,attack_y);
    attach("attack_icon",attack_x,attack_y);
    attach("health_badge",health_x,health_y);
    attach("health_icon",health_x,health_y);
    attach("icon_tray",tray_x,tray_y);
    attach("status_icons",tray_x,tray_y);
    attach("mana_badge",mana_x,mana_y);
    attach("mana_icon",mana_x,mana_y);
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
    if ((Kind==SS_CONTACT || Kind==SS_FLIGHT || Kind==SS_STRAND) && hook!=1)
        luaL_error(L,"Only plan_launch can schedule a flight, strand or contact");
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
    } else if constexpr (Kind==SS_CONCEAL) {
        a.slot=plan_slot(L,2);
        if (!a.slot || hook!=1) luaL_error(L,"Only conceal a resolved launch target");
        a.at=whole(L,3,0,71);
        a.duration=whole(L,4,1,72);
        for (uint32_t i=0;i<ctx.cmd_count;++i)
            if (ctx.tracks[i].kind==SS_CONCEAL && ctx.tracks[i].slot==a.slot)
                luaL_error(L,"Duplicate conceal for one target");
    } else if constexpr (Kind==SS_STRAND) {
        // p:strand("#RRGGBB", from, to, start, grow, hold, retract, sagPx).
        // Reuse the flight control fields for these three bounded integers.
        identifier(L,2,a.name);
        if (a.name[0]!='#' || std::strlen(a.name)!=7 ||
            std::strspn(a.name+1,"0123456789ABCDEFabcdef")!=6)
            luaL_error(L,"Strand ink must be #RRGGBB");
        point(L,3,a.x,a.y);
        point(L,4,a.end_x,a.end_y);
        a.from_slot=plan_slot(L,3);
        a.slot=plan_slot(L,4);
        a.at=whole(L,5,0,71);
        int grow=whole(L,6,1,72);
        int hold=whole(L,7,0,72);
        int retract=whole(L,8,0,72);
        a.duration=grow+hold+retract;
        a.c1x=static_cast<float>(grow);
        a.c1y=static_cast<float>(retract);
        a.c2x=static_cast<float>(whole(L,9,-48,48));
        int strands=1;
        for (uint32_t i=0;i<ctx.cmd_count;++i) strands+=ctx.tracks[i].kind==SS_STRAND;
        if (strands>16) luaL_error(L,"Strand budget exceeded");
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
    } else lua_pushinteger(L,Kind==SS_STRAND ? a.at+static_cast<int>(a.c1x) : a.at);
    return 1;
}

static const luaL_Reg plan_methods[] = {
    {"tag",plan_add<SS_TAG>},{"clip",plan_add<SS_CLIP>},{"flight",plan_add<SS_FLIGHT>},
    {"contact",plan_add<SS_CONTACT>},{"burst",plan_add<SS_BURST>},{"cue",plan_add<SS_CUE>},
    {"offset",plan_add<SS_OFFSET>},{"strand",plan_add<SS_STRAND>},
    {"conceal",plan_add<SS_CONCEAL>},{nullptr,nullptr}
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
