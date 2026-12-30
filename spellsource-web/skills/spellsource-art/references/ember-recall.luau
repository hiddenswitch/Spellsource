-- PROJECTILE with the standard Cast / Missile / Hit branches and ember-cels.luau.
-- Times are 12 Hz cel indices. The host samples the cubic at display rate.
return {
    plan_cast = function(ctx, p)
        p:tag(ctx.source, "Cast", 0)
        p:cue("Cast", ctx.source.cast, 0)
    end,

    plan_launch = function(ctx, p)
        local a = ctx.source.cast
        for i, actor in ipairs(ctx.targets) do
            local b = actor.torso
            local length = math.sqrt(b.x * b.x + b.y * b.y)
            local ticks = math.clamp(math.round(length * ctx.fps / (ctx.ppu * ctx.speed)), 3, 18)
            local rise = math.min(82, length * 0.55)
            local bolt = p:flight("Missile", a,
                {x = b.x * 0.2, y = rise * 0.63},
                {x = b.x * 0.93, y = b.y + rise}, b, ctx.release_tick + i - 1, ticks)
            local hit = p:contact(actor, bolt)
            p:cue("Hit", b, hit)

            -- Recall the first ember only. No second contact, even during a volley.
            if i == 1 then
                local dip = math.min(38, length * 0.27)
                local ember = p:flight("Ember", b,
                    {x = b.x * 0.82, y = b.y - dip},
                    {x = b.x * 0.18, y = -dip}, a, hit + 1, math.max(3, ticks - 1), "Sparks")
                p:clip("pixel_sigil", a, ember.arrival)
            end
        end
    end,

    plan_reaction = function(ctx, p)
        local victim = ctx.targets[1]
        p:tag(victim, "Hit", 0)
        local recoil = if victim.height_px <= 24 then 1 else 2
        p:offset(victim, {x = math.sign(victim.torso.x) * recoil, y = 0}, 0, 2)
    end,
}
