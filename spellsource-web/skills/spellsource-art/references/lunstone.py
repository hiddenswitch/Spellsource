"""Lunstone. A crystal appears at release, touches the hero, then lights the Lun counter."""

from scene_cast import position, arc, fleck, point, pulse, scene


def crystal(p, i):
    x = [5, 3, 2, 4][i]
    p.shape("d", (-x-1, 0), (0,9), (x+1,0), (0,-9))
    p.shape("m", (-x, 0), (0,7), (x,0), (0,-7))
    p.shape("l", (0,7), (-x,0), (0,-4))
    p.shape("b", (x,0), (0,0), (0,-7))
    p.line("w",(-x,1),(0,7),(x,1))
    p.line("a",(-x,0),(0,-6),(x,0))
    fleck(p, 1-i, 3, 1)


def gem(p,i):
    p.shape("m",(-3,0),(0,5),(3,0),(0,-5))
    p.line("w",(-2,0),(0,4),(2,0))
    p.line("l",(-2,0),(0,-4),(2,0))


def gleam(p, i):
    fleck(p, 0, 0, 2-(i%2), "l")


def lun_rim(p, i):
    # The 23px meter has a legible numeral even at the brightest instant.
    for side in (0,180):
        a = 18 + side + 42*i
        arc(p, "m" if i>3 else "l", 11, 11, a-35, a+40-i*6)
        arc(p, "w" if i<4 else "l", 12, 12, a+8, a+36-i*4)
        x,y = point(12,12,a+32)
        fleck(p,x,y,(1,2,2,1,1,0)[i],"a")


def crown(p, i, x, y):
    for k in range(3):
        a = 120*k+13*i
        arc(p, "l" if i<3 else "m", x, y, a, a+66-8*i)
        px, py = point(x, y, a)
        fleck(p, px, py, 1 if i<4 else 0, "a")
    if i<2:
        p.star(0,0,4,6)


scene("spell_lunstone", "Lunstone", 815,
      "241249 4122a8 505aff 67e3ff f6ffff ffdf89 9d98e8", pulse, crown, """
            local a,b,c = s.drop,t.hero,s.lun
            local stone = p:flight(if small then "Gem" else "Crystal",a,mix(a,b,.36,-15,18),mix(a,b,.84,8,8),b,2,6,"Wake")
            local hit = p:contact(t,stone.arrival)
            p:clip("Bloom"..tier,b,hit)
            p:burst("Lights",b,hit,7)
            local light = p:flight("Lun",b,mix(b,c,.34,-2,12),mix(b,c,.7,0,8),c,hit+1,4)
            p:clip("LunRim",c,light.arrival)
""", anchor="drop", layout=position("ascella_aeon", 3, ["minion_reckless_hero"], [],
                [("sky_high_surveyor",None)], [], hp=30, enemy_hp=30, enemy_hand=4), reaction="""
        p:offset(t,{x=0,y=step},1,4)
""", extras=[("Gem",14,4,gem),("Crystal",22,4,crystal),("Lun",10,2,gleam),("LunRim",34,6,lun_rim)])
