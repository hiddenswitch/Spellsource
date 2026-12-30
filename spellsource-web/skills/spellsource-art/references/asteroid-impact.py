"""Asteroid Impact. A growing ground shadow, accelerating fall and two waves of ejecta."""

from scene_cast import position, arc, fleck, pulse, scene


def rock(p, i):
    # An asymmetric dark wedge, hot down-facing edge and a changing vertical flame.
    j = [0, 3, 1, 4][i]
    p.shape("b", (-8,-6), (-6,16-j), (-2,10), (2,17-j), (4,7), (7,11+j), (8,-8))
    p.shape("m", (-7,-4), (-5,11+j), (-2,6), (1,15-j), (4,4), (7,10), (7,-6))
    p.shape("a", (-6,-3), (-4,8+j), (1,4), (4,10-j), (6,-4))
    p.shape("d", (-8,-5),(-5,2), (1,4),(6,1),(8,-4),(5,-11),(-2,-14),(-7,-11))
    p.shape("b",(-5,1),(1,3),(0,-3),(-7,-6))
    p.shape("b",(2,3),(6,0),(7,-5),(2,-6))
    p.line("m",(-4,1),(0,-3),(-2,-7),(3,-8),(3,-11))
    p.line("l",(-8,-5),(-7,-11),(-2,-14),(5,-11),(8,-4))
    p.line("w",(-5,-13),(-2,-14),(3,-12))
    for k in [-1,1]:
        p.line("l",(k*10,4+j),(k*10,-5+j))
        p.dot("a",k*9,13-j)


def pebble(p, i):
    # A white-hot nose still reads as rock when the whole target is fifteen pixels.
    d = (1, 0, 2, 1)[i]
    p.shape("m", (-4,-2),(-3,7-d),(-1,4),(2,8-d),(4,0),(3,-4),(0,-5))
    p.shape("l", (-3,-3),(-1,4),(1,1),(3,4),(4,-2),(0,-6))
    p.shape("d", (-3,-1),(0,1),(3,-2),(0,-4))
    p.line("w",(-2,-4),(0,-5),(3,-3))


def shade(p, i):
    arc(p, "b", 2+i, 1+i//3, 0, 360)
    if i >= 3:
        arc(p, "a", 2+i, 1+i//3, 225, 315)


def shadow(p, i):
    w = [3,5,8,12,15,17][i]
    h = max(1,w//4)
    for v in range(-h,h+1):
        r = w - abs(v)*3
        p.line("d", (-r,v), (r,v))
    arc(p,"b" if i < 3 else "m",w,h,0,360)
    if i>=3:
        arc(p,"a",w,h,225,322)


def bloom(p, i, x, y):
    if i < 2 and (i == 0 or x > 12):
        p.star(0, -i, x // 2, y // 2)
    # The first rim runs along the floor. The second rim tears into rock teeth.
    q = round(x * (0.34, 0.72, 1.04, 1.12, 1.12, 1.1)[i])
    v = -round(y * (0.28, 0.56, 0.78, 0.85, 0.87, 0.88)[i])
    if 0 < i < 5:
        arc(p, "m", q, max(2, y // 5), 165 + 13 * i, 375 - 13 * i, 0, v)
        arc(p, "l", q, max(1, y // 5 - 1), 173 + 14 * i, 367 - 14 * i, 0, v + 1)
    for s in (-1, 1):
        for k in range(2 if x >= 14 else 1):
            u = s * (q - k * q // 3)
            t = v + round(y * (0.61, 1.02, 1.24, 0.97, 0.56, 0.31)[i] * (1 - k * 0.38))
            if i <= 3 and (i > 1 or x > 12):
                heel = round(u * 0.51), v
                p.shape("b", heel, (u, t), (u, v + (t - v) // 2))
                if x >= 14:
                    p.shape("m", heel, (u, t), (u - s * x // 7, v + (t - v) // 3))
                    p.line("a", heel, (u - s * x // 8, v + (t - v) // 3))
                    p.shape("b", (u - s * 3, t + 4), (u, t + 6), (u + 2 * s, t + 3), (u - s, t + 2))
                p.line("m", heel, (u, t))
                p.line("l", (u - s * (x // 7), t - (t - v) // 3), (u, t))
                p.dot("w", u, t)
            fleck(p, u, t + 2, 1 if i in (2, 3) and x > 12 else 0, "a")
        if i >= 3:
            fleck(p, s * round(0.58 * x), round(y * (0.72 - 0.23 * (i - 3))), min(5 - i, x // 7), "m")


scene("spell_asteroid_impact","Asteroid Impact",2008,
      "231b37 7e3852 f35931 ffb433 fffabb ffda58 ba93d8",pulse,bloom,"""
            local a,b = at(t.crown,-14,48), t.center
            local start = 2 + wait
            p:clip(if small then "Shade" else "Shadow",t.feet,start-1)
            local rock = p:flight(if tier <= 40 then "Pebble" else "Rock",a,at(a,1,-2),at(a,5,-12),b,start,6,"Wake")
            local hit = p:contact(t,rock)
            p:clip("Bloom"..tier,b,hit)
            if tier>15 then p:burst("Shards",t.feet,hit,if small then 2 else 9) end
            p:burst("Lights",t.feet,hit+1,if small then 2 else 7)
""",anchor="hand",layout=position("oth", 9, ["minion_holdout_soldier"], [("sky_high_surveyor",1)],
                [("darkshard_duelist",None), ("reckless_hero",3)], [(1,0,None)]), reaction="""
        p:offset(t,{x=0,y=if step==1 then -1 else -4},0,3)
        p:offset(t,{x=0,y=step},2,2)
        p:offset(t,{x=0,y=-1},4,1)
""",gravity=.18,speed=29,extras=[("Pebble",20,4,pebble),("Shade",20,6,shade),("Rock",40,4,rock),("Shadow",40,6,shadow)])
