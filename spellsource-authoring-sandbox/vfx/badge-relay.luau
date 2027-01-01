-- A ward buys +Attack and +Health. Pay once, then mark the stats in reading order.
-- Glint is a 7 x 7 strip. Keep the five-cel glint off idle digits.
return {
    plan_cast = function(ctx, p)
        p:clip("Glint", ctx.source.mana_badge, 0)
    end,

    plan_launch = function(ctx, p)
        local a = ctx.source.mana_badge
        for i, ally in ipairs(ctx.targets) do
            local b = ally.base_card
            local dx, dy = b.x - a.x, b.y - a.y
            local length = math.sqrt(dx * dx + dy * dy)
            local rise = math.min(40, length * 0.25)
            local ticks = math.clamp(math.round(length * ctx.fps / (ctx.ppu * ctx.speed)), 3, 16)
            local path = p:flight("Ward", a,
                {x = a.x + dx * 0.33, y = a.y + rise},
                {x = b.x - dx * 0.25, y = b.y + rise},
                b, math.max(3, ctx.release_tick) + i - 1, ticks, "Sparks")
            local hit = p:contact(ally, path)
            p:clip("Glint", ally.attack_badge, hit)
            p:clip("Glint", ally.health_badge, hit + 2)
            p:clip("Glint", ally.icon_tray, hit + 4)
        end
    end,
}
