-- All distances are in native art pixels. Convert top-left scene coordinates
-- to Unity's bottom-left viewport only at the point of placement.
local function view(c)
    if c.viewWidth then return c.viewWidth, c.viewHeight end
    local pitch = math.max(2, math.min(math.ceil(math.max(c.width/960, c.height/600)), math.floor(c.height/360)))
    if c.aspect < 1.4 or c.aspect > 2 then pitch = math.min(4, math.max(1, math.floor(c.width/292))) end
    return c.width/pitch, c.height/pitch
end

local function layout(c)
    local w,h = view(c)
    -- A resize can briefly pair a narrow canvas with the previous zoom.
    -- Let the saved regions carry that frame until the camera settles.
    if w < 240 or h < 185 then return {} end
    local cx,cy = w/2,h/2
    local r = {}
    local function put(name,x,y,dx,dy)
        x = math.clamp(x,dx/2,w-dx/2)
        y = math.clamp(y,dy/2,h-dy/2)
        r[name] = {x=x/w,y=1-y/h,width=dx/w,height=dy/h,scale=1}
    end
    local function team(side,x,y,step)
        put(side.."_hero",x,y,48,56)
        local narrow = w < 540 and h <= 440
        local reach = narrow and 43 or 54
        local drop = side == "enemy" and w >= 730 and 45 or 6
        put(side.."_hero_power",x+step*reach,y+drop,38,32)
        put(side.."_weapon",x+step*reach,y+drop-43,40,32)
        if narrow then
            put(side.."_mana",x+step*30,y-23,22,22)
        else
            put(side.."_mana",x-step*34,y-4,22,22)
        end
    end
    local function rank(side,x,y,span)
        put(side.."_minion_lane",x,y,span,46)
    end
    local function piles(side,x,y,tx,ty)
        put(side.."_deck",x,y,32,24)
        put(side.."_graveyard",tx,ty,24,36)
    end

    if w < 390 and h > 440 then
        -- Keep the outer lanes away from the right-side log and turn button.
        team("enemy",cx-6,h*.265,-1)
        team("friendly",cx+6,h*.794,1)
        piles("enemy",24,h*.210,w-27,h*.247)
        piles("friendly",w-24,h*.806,27,h*.801)
        put("enemy_hand",cx-7,h*.142,w*.72,50)
        rank("enemy",cx+2,h*.403,w-60)
        rank("friendly",cx-6,h*.614,w-60)
        put("end_turn",w-23,h*.496,30,34)
        put("friendly_hand",cx,h-46,w-8,92)
    elseif w < 445 and h < 316 then
        -- Short touch previews have a closed tray. Give the outer actors a
        -- full lane by keeping tiers of controls along the top and bottom.
        put("enemy_hero",26,61,48,56)
        put("enemy_mana",62,52,22,22)
        put("enemy_hero_power",99,39,38,32)
        put("enemy_weapon",137,38,36,32)
        put("friendly_hero",w-27,h-54,48,56)
        put("friendly_mana",w-62,h-47,22,22)
        put("friendly_hero_power",w-101,h-52,38,32)
        put("friendly_weapon",w-139,h-51,36,32)
        piles("enemy",w-81,33,w-30,32)
        piles("friendly",73,h-54,31,h-49)
        put("enemy_hand",cx+10,26,126,40)
        rank("enemy",cx+9,110,w-105)
        rank("friendly",cx-16,h-82,w-105)
        put("end_turn",w-24,h*.53,30,34)
        put("friendly_hand",cx,h-25,w-8,50)
    else
        local big = w >= 640 and h >= 360 and c.height >= 864
        local tray = big and 174 or 94
        local room = h - tray
        local gap = math.clamp(room*.26,64,87)
        local tilt = math.min(69,math.max(0,(room-106-gap)/2))
        local near = room-20-tilt-(w<515 and h<287 and 5 or 0)
        local far = near-gap
        local drift = math.clamp((w-548)*.18,0,58)
        local step = math.clamp((w-254)/6,30,w<590 and 39 or 46)
        local span = 40+6*step
        rank("enemy",cx-drift,far,span)
        rank("friendly",cx-math.clamp((w-560)*.16,0,27),near,span)
        local hy = math.max(61,far-24,cy-213+math.min(224,cx-88)/2)
        local fy = math.min(room-24,near+35)
        local edge = math.min(224,cx-math.clamp((w-400)*.21+54,76,110))
        team("enemy",cx-edge,hy,-1)
        team("friendly",cx+edge,fy,1)
        -- Replace these offsets with those of a landmark in your painting.
        local deskX = math.max(21,cx-317)
        local deskY = w >= 730 and cy-61 or math.max(hy+47, near-9)
        piles("enemy",deskX,deskY,math.max(33,cx-edge-45),math.max(hy+85,deskY+36))
        local fy2 = w>780 and fy or fy-46
        local right = math.min(w-23,cx+edge+107)
        piles("friendly",right,fy2,right,fy2-39)
        put("enemy_hand",cx-(room<250 and 53 or 12),math.max(23,far-tilt-67),math.min(214,w*.44),42)
        put("end_turn",w-30,w>780 and h*.49 or math.min(h-25,fy+43),32,32)
        local handW = big and math.min(w,math.max(646,w*.86)) or w-8
        put("friendly_hand",handW/2,h-tray/2-(w<515 and h<287 and 5 or 0),handW,tray)
    end
    return r
end

local function slot(c,side,i,count)
    local base = c.regions[side.."_minion_lane"]
    local w,h = view(c)
    if w < 240 or h < 185 then return nil end
    local k = i - (count+1)*.5
    local tall = w < 390 and h > 440
    local step = math.min(tall and 48 or 46, (base.width*w-40)/math.max(1,count-1))
    local rise
    if tall then
        rise = count >= 5 and (i%2==0 and 29 or -29) or k*9
    elseif w<445 and h<316 then
        rise = k*math.min(4,20/math.max(1,count-1))
    else
        local room = h - (w>=640 and h>=360 and c.height>=864 and 174 or 94)
        local tilt = math.min(69,math.max(0,(room-106-math.clamp(room*.26,64,87))/2))
        rise = k*math.min(.5*step,tilt*2/math.max(6,count-1))
    end
    return {x=base.x+k*step/w,y=base.y+rise/h,width=math.min(42,step)/w,height=25/h,scale=1}
end
return {layout=layout,slot=slot}
