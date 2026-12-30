"""Web Wrap. Pull from the receiving hand, not from the caster's torso."""

from scene_cast import position, arc, fleck, point, pulse, scene


def silk(p, i, x, y):
    # Grow a loose net around the outline, then wind the strands into a white bundle.
    q = (0.38, .82, 1.05, 1.03, .85, .64, .48)[i]
    w, h = round(x*q), round(y*q)
    if i >= 3:
        w, h = max(5, w), max(5, h)
        if i == 6:
            w, h = 7, 7
        p.shape("b", *[point(w, h, 20*k) for k in range(18)])
        p.shape("l", *[point(max(3,w-1), max(3,h-1), 20*k, 0, 1) for k in range(18)])
        for f in (-.62, -.25, .15, .50):
            z = round(h*f)
            a = round(w*(1-f*f)**.5)
            p.line("m", (-a, z), (0, z-2), (a, z+1))
            p.line("w", (-a+1, z+1), (0, z-1), (a, z+2))
        p.line("w", (-w//2, h*3//4), (w//2, -h*3//4))
        arc(p, "w", w-1, h-1, 56, 165)
        fleck(p, -w//3, h//2, 1)
        return
    for k in range(8):
        a = k * 45 + 10
        out = point(w, h, a)
        mid = point(w*.67, h*.7, a+22)
        p.line("l", out, mid, point(w, h, a+45))
        if x > 8 or k%2:
            p.line("w", point(w*.37, h*.42, a), out)
        if k%2 and i >= 1:
            fleck(p, *out, 1 if x >= 15 else 0, "a")


def bundle(p, i):
    silk(p, 6, 9, 9)
    for s in (-1,1):
        arc(p, "w", 6, 4, i*41+90*s, i*41+90*s+57)
    p.dot("w", -4+i, 3)


def knot(p, i):
    for k in range(6):
        a = 60*k + 18*i
        r = [5, 10, 12, 7][i]
        u, v = point(r,r,a)
        p.line("l", (u,v), point(r*.5,r*.5,a+30), point(r,r,a+60))
        fleck(p,u,v,1 if i < 2 else 0)


scene("spell_web_wrap", "Web Wrap", 855,
      "302944 66558f b0a2e6 e3e7ff fffef7 ffe69c 83cde5", knot, silk, """
            local a, b = t.destination, t.center
            local start = 2 + wait
            local wind, pull = 7, 6
            local touch = p:strand("#edeaff",a,b,start,4,wind,pull,12)
            p:strand("#a294da",a,at(b,2,1),start+1,3,2,2,-8)
            local hit = p:contact(t,touch)
            p:clip("Bloom"..tier,b,hit)
            p:burst("Lights",b,hit,4)
            p:conceal(t,hit+3,wind+pull+2)
            local back = p:flight("Cocoon",b,mix(b,a,1/3,0,0),mix(b,a,2/3,0,0),a,hit+wind,pull)
            p:clip("Knot",a,back.arrival)
            p:burst("Lights",a,back.arrival,5)
""", anchor="hand", layout=position("zara", 8, ["minion_sky_high_surveyor"], [("holdout_soldier",4)],
                [("forest_magistrate",None), ("darkshard_duelist",5)],
                [(1,0,"return"), (1,1,"return")], enemy_hand=3), reaction="""
        p:offset(t,{x=0,y=step},0,2)
""", frames=7, extras=[("Cocoon",20,4,bundle),("Knot",30,4,knot)])
