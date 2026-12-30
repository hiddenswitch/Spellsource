-- Default 50 PPU missile on the camera plane. Edit the controls to shape a new spell.
return {
    plan_cast = function(ctx, p)
        p:tag(ctx.source, "Cast", 0)
        p:cue("Cast", ctx.source.cast, 0)
    end,

    plan_launch = function(ctx, p)
        for _, actor in ipairs(ctx.targets) do
            local b = actor.torso
            local distance = math.sqrt(b.x * b.x + b.y * b.y)
            local function handle(u)
                return {x = u * b.x, y = u * b.y + distance * ctx.lift}
            end
            local ticks = math.clamp(math.round(distance * ctx.fps / (ctx.ppu * ctx.speed)), 3, 60)
            local flight = p:flight("Missile", ctx.source.cast, handle(ctx.bend), handle(1 - ctx.bend),
                b, ctx.release_tick, ticks)
            local hit = p:contact(actor, flight)
            p:tag(actor, "Hit", hit)
            p:cue("Hit", b, hit)
        end
    end,
}
