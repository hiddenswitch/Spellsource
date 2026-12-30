"""Coin Toss. A notched coin flips between face and edge, splitting into two smaller coins."""

from scene_cast import position, arc, fleck, point, scene, pulse, stamp


def coin(p, u, v, w, h, face):
    for a in range(h, -1, -1):
        span = round(w * (1 - (a / h) ** 2) ** 0.5)
        for b in [-1, 1]:
            p.line("t", (u - span, v + b * a), (u + span, v + b * a))
    arc(p, "b", w, h, 175, 368, u, v - 1)
    arc(p, "l", w, h, 0, 360, u, v)
    arc(p, "w", w, h, 32, 128, u, v)
    if face and w >= 3:
        arc(p, "b", w - 2, h - 2, 0, 360, u, v)
        p.line("w", (u, v - h // 2), (u, v + h // 2))
        p.dot("a", u + 1, v)
    else:
        p.line("w", (u, v - h + 1), (u, v + h - 1))


def ember(p, i):
    # A hot core erodes into two red-orange tongues. Free sparks travel farther.
    stamp(p, [
        ["....m...", "..m.mm..", "..mtltm.", ".mtwllm.", "bmtlltm.", ".mmttmb.", "..bmm..."],
        ["...m..", ".m.mt.", ".mtlm.", "bmtlm.", ".bmm..", "..b..."],
        [".m..", "..tm", ".bm.", ".b.."], ["m.", ".b"],
    ][i])


def gift(p, i):
    # Two narrow glints hug the receiving hero. No second damage burst.
    for side in (0, 180):
        start = side + 30 + i * 12
        radius = 7 + 2 * i
        arc(p, "t", radius, radius - 2, start, start + 50 - i * 14)
        fleck(p, *point(radius, radius - 2, start + 50 - i * 14), [1, 2, 0, 0][i], "a")


def spin(p, i):
    for k in range(5):
        angle = k * 72 + 17 * i
        x, y = point([10, 9, 8, 10][i], 9, angle)
        p.shape("m", point(5, 6, angle - 40), (x, y), point(6, 6, angle + 20), (0, 0))
        p.line("t", point(5, 6, angle - 22), (x, y))
    coin(p,0,0,[6,4,1,3][i],6,i==0)
    fleck(p, -2 + i, 4, 1 if i==0 else 0, "l")


def hot(p, i):
    coin(p,0,0,[3,2,1,2][i],3,i==0)
    p.line("m", (-3,2), (-4,0), (-2,-3))


def bit(p, i):
    coin(p,0,0,[2,1,1,2][i],2,False)


def change(p, i):
    coin(p,0,0,[4,2,1,3][i],4,i==0)


def chime(p, i, x, y):
    if i<2:
        p.star(0,0,x//2,y//2)
    for d in [-1,1]:
        u = d*round(x*(.42,.7,1.01,1.09,1.1,1.11)[i])
        v = round(y*(.11,.44,.38,.13,-.1,-.32)[i])
        fleck(p,u,v,2 if i in (1,2) and x>12 else 0, "t")
        if i<4:
            arc(p,"a",abs(u),max(3,y//2), 0 if d==1 else 180, (0 if d==1 else 180)+72-i*12)


scene("spell_coin_toss", "Coin Toss", 804,
      "40182b ac3427 ff601e ffea6e fffddd fff1ad ffc240",pulse,chime,"""
            local a,b = s.drop,t.center
            local coin = p:flight(if small then "Hot" else "Coin",a,mix(a,b,.22,0,34),mix(a,b,.7,0,49),b,2,7,"Wake")
            local hit = p:contact(t,coin)
            p:clip("Bloom"..tier,b,hit)
            p:burst("Shards",b,hit,5)
            -- The reward belongs to both players, regardless of which actor was hit.
            for j,dest in ipairs({s.hero,s.opposing_hero}) do
                local sign = if j==1 then -1 else 1
                local change = p:flight(if small then "Bit" else "Gold",b,mix(b,dest,.05,sign*46,32),
                    mix(b,dest,.95,sign*9,15),dest,hit+2,12)
                p:burst("Lights",dest,change.arrival,3)
                p:clip("Gift",dest,change.arrival)
            end
""", anchor="drop", layout=position("yasha", 5, ["minion_reckless_hero"], [],
                [("holdout_soldier", 5)], [(1,0,None)], enemy_hand=2), reaction="""
        p:offset(t,{x=0,y=-step},0,2)
        p:offset(t,{x=0,y=1},2,2)
""", flame=ember, extras=[("Hot",12,4,hot),("Bit",8,4,bit),("Coin",24,4,spin),("Gold",14,4,change),("Gift",32,4,gift)])
