-- Two hand-placed glints in a ten-cel status loop. Keep the center clear.
return {
    plan_status = function(ctx, p)
        local host = ctx.targets[1]
        local half = math.round(host.width_px * 0.5) + 5
        local rise = math.min(13, math.round(host.height_px * 0.26))
        p:clip("Glint", {x = -half, y = rise}, 0)
        p:clip("Glint", {x = half, y = -rise}, 5)
    end,
}
