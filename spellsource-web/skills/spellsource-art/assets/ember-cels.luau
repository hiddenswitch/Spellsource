-- 9x9 x 4, straight RGBA. Reading order here is top to bottom.
-- Paint left-facing here, then mirror into the right-facing flight convention.
local palette = {
    a = {115,34,92}, b = {221,59,86}, c = {255,132,54},
    d = {255,215,100}, e = {255,255,213}
}
local art = {
    {".........","...b.....","..bc..b..",".bcddc...","bcdeedcbb",".bcddc...","..ab..c..","...b.....","........."},
    {".........",".........","...bb..b.","..cddcb..",".deeedcb.",".cddcc..b","..bba....",".........","........."},
    {".........",".........","...bb....","..cddc.b.",".deeedcc.",".cddcb..b","..bb..b..",".........","........."},
    {".........","...c.....","..bc..b..",".cddcb...","cdeeedcb.",".bcddc..b","..abc....","....b....","........."}
}
return function(frame, count)
    local rows = art[(frame % #art) + 1]
    for y, row in ipairs(rows) do
        for x = 1, #row do
            local c = palette[string.sub(row, x, x)]
            if not c then assert(string.sub(row, x, x) == ".") end
            if c then canvas.pset("front", 9 - x, 9 - y, c[1], c[2], c[3], 255) end
        end
    end
end
