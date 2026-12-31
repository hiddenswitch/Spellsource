"""Earthshake. A stamp sends a moving fracture along the row, erupting from the floor."""
from scene_cast import position, arc, fleck, ring, scene


def crags(p,i,x,y):
    rx=round(x*(.35,.71,.91,1.05,1.05,1.1)[i])
    h=round(y*(.09,.6,1.33,1.03,.56,.1)[i])
    for side in (-1,1):
        edge=side*rx
        if i<5:
            p.line("d",(0,1),(edge//2,-1),(edge//2,1),(edge,0))
            p.line("l",(1,0),(edge//2,-2),(edge,0))
            p.shape("d",(edge//3,0),(edge*3//4,h//2),(edge+side*2,h),(edge,2))
            p.shape("b",(edge//2,1),(edge,h),(edge-side*2,h//3))
            p.line("m",(edge//2,1),(edge-side*2,h//2),(edge+side*2,h))
            p.line("a",(edge//2,1),(edge*3//4,h//3))
            if i in (2,3) and x>8:
                p.shape("m",(edge-2,h+5),(edge,h+8),(edge+2,h+6),(edge+1,h+4))
                p.dot("w",edge,h+7)
        fleck(p,edge,h+1,1 if x>12 and i==2 else 0)
    if i in (1,2,3):
        arc(p,"m",rx+2,max(2,rx//4),180,360)


scene("spell_earthshake","Earthshake",277,
      "291a36 793e44 c27044 ffc456 fff8bc ff9036 b7d7eb",ring,crags,"""
            local hit = p:contact(t,4+wait)
            p:clip("Bloom"..tier,t.feet,hit)
            if tier>15 then p:burst("Shards",t.feet,hit+1,if small then 2 else 8) end
            p:burst("Lights",t.feet,hit+2,3)
""",origin="feet",layout=position("izzy_jameson", 8, [], [("holdout_soldier",4)],
                [("sky_high_surveyor",2), ("darkshard_duelist",6), ("forest_magistrate",3)],
                [(1,0,None), (1,1,None), (1,2,None)], aim=False, hp=11), reaction="""
        p:offset(t,{x=0,y=if step==1 then 1 else 4},1,3)
        p:offset(t,{x=-1,y=-1},4,2)
""",gravity=.14,speed=24)
