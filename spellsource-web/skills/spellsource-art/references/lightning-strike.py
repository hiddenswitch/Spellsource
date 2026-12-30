"""Lightning Strike. A crown-rooted flash forks into the body, breaks and strikes again."""
from scene_cast import position, fleck, pulse, scene


def bolt(p, i):
    if i == 0:
        p.line("l", (-6,42), (3,30), (-3,24))
        p.line("w", (-6,42), (2,30))
        return
    i -= 1
    # The return stroke changes branches and leaves a one-cel black interval.
    path = [(-6,42),(3,30),(-3,24),(3,24),(-4,11),(2,12),(0,0)]
    if i==2:
        fleck(p,-4,16,1)
        return
    if i==3:
        path = [(6,38),(-3,24),(6,27),(0,15),(3,6),(0,0)]
    if i==4:
        path = path[-3:]
    p.line("b",*((x-1,y) for x,y in path))
    p.line("l" if i in (0,3) else "m",*path)
    if i in (0,3):
        p.line("w",*((x+1,y) for x,y in path))
        p.line("l",(-3,24),(-15,13),(-11,13),(-18,6))
        p.line("m",(3,25),(14,21),(10,19),(18,12))


def bloom(p, i, x, y):
    if i == 0:
        p.star(0, 0, x // 2, round(y * 0.8))
    if i == 2:
        # The gap in the middle separates two discharges.
        for s in (-1, 1):
            fleck(p, s * x, 1, 1)
        return
    for s in (-1, 1):
        tip = round(s * x * (0.35, 0.73, 1, 0.92, 0.97, 0.99)[i])
        if i < 5:
            k = (1 if i < 2 else -1) * s
            path = [
                (tip - k * x // 5, y),
                (tip, y // 4),
                (tip - k * x // 3, y // 3),
                (tip, -round(0.68 * y)),
                (tip + k * x // 6, -y),
            ]
            if i == 4:
                path = path[-2:]
            if x > 12:
                p.line("b", *((u + s, v) for u, v in path))
                if i < 4:
                    p.shape("m", path[0], path[1], (tip - 4 * s, path[1][1] + 1))
                    p.shape("l", path[2], (path[2][0] + 3 * s, path[2][1] - 4), path[3])
                    p.line(
                        "m",
                        path[2],
                        (tip - s * x // 2, -2),
                        (tip - s * x // 3, -2),
                        (tip - s * x // 2, -y // 2),
                    )
                if i < 2:
                    p.line("a", path[1], (round(0.85 * tip), -y // 5), (s * x, -y // 3))
            p.line("w" if i in (1, 3) else "l", *path)
        fleck(p, tip, -y, 1 if i < 4 and x > 12 else 0, "m")


scene("spell_lightning_strike","Lightning Strike",671,
      "2a1e61 4737ba 6189ff 62edff f3ffff ffe37a b7deff",pulse,bloom,"""
            local hit = p:contact(t,4+wait)
            p:clip("Storm",t.crown,hit-1)
            p:clip("Bloom"..tier,t.center,hit)
            p:burst("Lights",t.crown,hit+1,if small then 2 else 6)
""",anchor="hand",layout=position("ascella_aeon", 4, ["minion_sky_high_surveyor"], [],
                [("reckless_hero",3)], [(1,0,None)], hp=27, enemy_hp=28), reaction="""
        p:offset(t,{x=step,y=-1},0,1)
        p:offset(t,{x=-step,y=1},3,2)
""",extras=[("Storm",90,6,bolt)])
