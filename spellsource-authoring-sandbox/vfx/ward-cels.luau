-- 13x13 x 4. A bright ward with two enamel fins scrolling past its core.
-- The socket is the centre of the diamond. The feathered tips trail to the left.
local palette = {
    a = {42, 43, 98}, b = {39, 109, 198}, c = {74, 222, 232},
    d = {149, 255, 236}, e = {255, 255, 234}, g = {255, 188, 74}
}
local gem = {
    "......a......",
    ".....aba.....",
    "....acdda....",
    "...abdeega...",
    "..bcdeeega...",
    "...abceega...",
    "....abcda....",
    ".....aba.....",
    "......a......",
}
local fins = {
    {"..cdb..", "bc....."},
    {".bdc...", "..cd..."},
    {"bc.....", "..cdb.."},
    {"..cd...", ".bdc..."}
}
local function row(pixels, y)
    for x = 1, #pixels do
        local color = palette[string.sub(pixels, x, x)]
        if color then canvas.pset("front", x - 1, y, color[1], color[2], color[3], 255) end
    end
end
return function(frame)
    for i, line in ipairs(gem) do row(line, 11 - i) end
    row(fins[frame + 1][1], 9)
    row(fins[frame + 1][2], 3)
end
