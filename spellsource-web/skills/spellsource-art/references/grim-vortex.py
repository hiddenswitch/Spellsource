"""Grim Vortex. Negative space in three chipped spirals contracts to a single cold star."""
from scene_cast import position, arc, fleck, point, ring, scene


def eddy(p,i,x,y):
    size = [1.08,1.04,.96,.85,.68,.49,.26,.14][i]
    for k in range(3):
        a = 120*k + [0,12,30,55,87,122,163,206][i]
        def pt(angle,scale):
            return point(x*size*scale,y*size*scale,a+angle)
        if i<6:
            pts=[pt(j*7,1-j*.043) for j in range(16)]
            p.line("d",*((u,v-1) for u,v in pts))
            p.line("m",*pts)
            p.line("l" if k!=1 else "t",*pts[6:14])
            if x>12 and i<5:
                p.shape("b",pts[2],pt(38,.60),pts[12],pt(36,.87))
                p.line("a",*pts[3:7])
        u,v=pt(47,1.09)
        fleck(p,u,v,1 if x>12 and i<5 else 0, "t")
    if i>=5:
        p.star(0,0,[3,6,2][i-5],[4,9,3][i-5],"l","w")


scene("spell_grim_vortex","Grim Vortex",874,
      "201536 4a2868 9662e6 d193ff fff2ec f960c1 86eeef",ring,eddy,"""
            local hit = p:contact(t,4+math.min(2,wait))
            p:clip("Bloom"..tier,t.center,hit)
            p:burst("Lights",t.center,hit+5,if small then 2 else 5)
""",frames=8,layout=position("ophelia", 6, ["minion_holdout_soldier"], [("reckless_hero",3)],
                [("sky_high_surveyor",2), ("holdout_soldier",5)],
                [(0,0,None), (1,0,None), (1,1,None)], aim=False, hp=16), reaction="""
        local direction=if t.center.x>0 then -1 else 1
        p:offset(t,{x=direction*step,y=step},1,5)
        p:offset(t,{x=-direction,y=-1},6,2)
""")
