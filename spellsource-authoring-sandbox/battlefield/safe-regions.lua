-- Aseprite batch script. One independently toggleable guide per side and role.
local file = assert(io.open(app.params.guides,"r"))
local data = json.decode(file:read("*a"))
file:close()
local scene = Sprite(data.width, data.height, ColorMode.RGB)
local bg = scene.layers[1]
bg.name = "00 · Floor"
app.activeCel.image:clear(Color{r=42,g=38,b=69,a=255})
local drawing = scene:newLayer()
drawing.name = "01 · Paint board here"
local function layer(name)
    local l = scene:newLayer()
    l.name = name
    local image = Image(scene.spec)
    local c = scene:newCel(l,1,image,Point(0,0))
    return c.image
end
local function line(image,p,q,color)
    local x,y = p[1],p[2]
    local dx,dy = math.abs(q[1]-x),-math.abs(q[2]-y)
    local sx,sy = x<q[1] and 1 or -1,y<q[2] and 1 or -1
    local err=dx+dy
    while true do
        if x>=0 and x<data.width and y>=0 and y<data.height then image:drawPixel(x,y,color) end
        if x==q[1] and y==q[2] then break end
        local e=2*err
        if e>=dy then err=err+dy x=x+sx end
        if e<=dx then err=err+dx y=y+sy end
    end
end
local function contour(layer,polygon,color)
    for i,p in ipairs(polygon) do line(layer,p,polygon[i % #polygon+1],color) end
end
for i,key in ipairs({"friendly_minions","enemy_minions","friendly_hero","enemy_hero"}) do
    local upper=string.find(key,"enemy")
    local role=string.find(key,"hero") and "hero" or "minions"
    local label=(upper and "Opposing " or "Friendly ")..role
    local tint=upper and Color{r=255,g=124,b=143,a=255} or Color{r=96,g=236,b=205,a=255}
    local faint=upper and Color{r=159,g=86,b=119,a=255} or Color{r=59,g=144,b=149,a=255}
    local places=layer(label.." · widest view")
    for _,quad in ipairs(data.slots[key]) do contour(places,quad,faint) end
    contour(layer(label.." · keep flat"),data.reserve[key],tint)
end
local props=layer("Controls, hands and piles · widest view")
local gold=Color{r=252,g=202,b=99,a=255}
for _,rect in ipairs(data.controls) do contour(props,rect,gold) end
app.activeLayer=drawing
scene:saveAs(app.params.outfile)
scene:saveCopyAs(app.params.proof)
