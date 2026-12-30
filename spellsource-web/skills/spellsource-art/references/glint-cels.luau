-- 7x7 x 5. Uneven arms give the star a quick snap and a slow release.
return function(i)
    local x, y = 3, 3
    local arm = ({0, 2, 3, 1, 0})[i + 1]
    if arm > 0 then
        canvas.line("front", x, y - arm, x, y + arm, 74, 222, 232, 255)
        canvas.line("front", x - arm + 1, y, x + arm - 1, y, 149, 255, 236, 255)
    end
    if i == 1 then
        canvas.pset("front", x - 1, y + 1, 39, 146, 220, 255)
        canvas.pset("front", x + 1, y - 1, 39, 146, 220, 255)
    end
    canvas.pset("front", x, y, 255, 255, 234, 255)
end
