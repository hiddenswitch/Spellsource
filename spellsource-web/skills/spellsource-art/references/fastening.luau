return function()
    local y = math.floor(height / 3)
    for x = 2, width - 1 do
        if canvas.is_ink(x, y) then
            if not canvas.is_protected(x, y) then
                canvas.pset("back", x - 2, y, 98, 86, 131, 255)
                canvas.pset("back", x - 1, y, 225, 231, 248, 255)
            end
            break
        end
    end
end
