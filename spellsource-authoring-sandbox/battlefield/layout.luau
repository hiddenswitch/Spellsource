-- The two ranks follow the shallow curve of the limestone court.
return {
    layout = function(ctx)
        local narrow = ctx.aspect < 1
        local lane = {width = narrow and 0.78 or 0.696, height = narrow and 0.115 or 0.155}
        local hand = {width = narrow and 0.86 or 0.624, scale = narrow and 0.86 or 1}
        return {
            friendly_minion_lane = lane, enemy_minion_lane = lane,
            friendly_hand = hand, enemy_hand = hand,
        }
    end,
    slot = function(ctx, side, i, count, slot)
        local spread = (2*i - count - 1) / math.max(1, count - 1)
        local curve = (side == "friendly" and -1 or 1) * 0.014 * spread^2
        local fit = math.min(1, (ctx.aspect < 1 and 4.5 or 7) / count)
        return {y = slot.y + curve, scale = slot.scale * fit}
    end,
}
