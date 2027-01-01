-- The courtyard has a wide terrace for each hand and a shallow arc for each rank.
return {
    layout = function(ctx)
        if ctx.aspect >= 1.22 then return {} end

        -- On a tall crop there is room for the hand below the champion.
        local patches = {}
        for _, side in {"friendly", "enemy"} do
            local function place(name, x, y, width, height)
                if side == "enemy" then x, y = 1-x, 1-y end
                patches[side.."_"..name] = {x=x, y=y, width=width, height=height}
            end
            place("hero", .5, .228)
            place("weapon", .236, .212, .18)
            place("hero_power", .764, .212, .18)
            place("mana", .63, .241, .067)
            place("hand", .5, .072, .90, .14)
            place("minion_lane", .5, .399, .932, .115)
            place("deck", .908, .139, .074, .116)
            place("graveyard", .908, .288, .074, .119)
        end
        return patches
    end,

    slot = function(ctx, side, i, count, slot)
        local spread = (2*i - count - 1) / math.max(1, count - 1)
        local curve = (side == "friendly" and -1 or 1) * 0.008 * spread^2
        -- Reserve headroom for tall weapons and a lifted hand. Step down
        -- by whole display pixels if the camera shows under 320 cells.
        local pitch = math.max(1, math.floor(math.min(ctx.width/344, ctx.height/250)))
        local rankPitch = math.clamp(math.floor(ctx.height/320), 1, pitch)
        local fit = math.min(rankPitch / pitch, 7 / count)
        return {y = slot.y + curve, scale = slot.scale * fit}
    end,
}
