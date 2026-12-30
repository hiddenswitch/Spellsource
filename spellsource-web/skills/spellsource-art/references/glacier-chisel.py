# Glacier Chisel
import os
from pathlib import Path

from layered_casts import Cel, emit, motion, palette, play, small_art, strip

# Reruns read the existing cels/ and plan.luau. Change the emitter values below
# to retune motion, or start in a new folder to redraw every strip from code.
os.chdir(Path(__file__).resolve().parent)

ink = palette(d="27295e", b="2b509b", r="348ad5", m="5dcdf2", l="a3ecff", w="f1ffff", p="9184fb")


def lance(angle, i):
    p = Cel(30, ink, angle)
    # Stagger the rear prongs and bevel the spear point with two unbroken planes.
    for s in (-1, 1):
        p.shape("b", (-11 + i * 3, 6 * s), (-2, 5 * s), (5, 2 * s), (-5, 2 * s))
        p.line("l", (-11 + i * 3, 6 * s), (-3, 5 * s), (4, 2 * s))
        p.line("r", (-8, 5 * s), (-5, 3 * s))
    p.shape("d", (-10, 0), (-3, 5), (5, 4), (13, 0), (2, -4), (-5, -4))
    p.shape("b", (-8, 0), (-3, 4), (5, 3), (12, 0), (2, -3), (-5, -3))
    p.shape("r", (-6, 0), (12, 0), (3, -2), (-4, -2))
    p.shape("m", (-7, 0), (-2, 4), (4, 3), (12, 0))
    p.shape("w", (-6, 0), (-2, 2), (3, 2), (12, 0), (1, -1))
    p.line("l", (-5, 3), (-2, 4), (4, 3), (13, 0))
    p.line("l", (-5, -2), (0, -1), (5, -1), (12, 0))
    p.line("b", (-9, 0), (-2 + i, 0))
    p.line("r", (0, -1), (2, -2))
    p.dot("p", -11, 0)
    if i:
        p.star(3, 2, 2, 3)
    return p


def lock(i):
    p = Cel(32, ink)
    r = [11, 7, 4, 11, 14][i]
    if i < 4:
        for s in (-1, 1):
            p.line("b", (0, s * r), (r * s, 0), (0, -r * s))
            p.line("l", (0, s * r), ((r // 2) * s, (r // 2) * s))
            p.line("m", (r * s, 0), ((r - 3) * s, -3 * s))
    p.star(0, 0, [2, 5, 13, 8, 1][i], [3, 7, 8, 2, 1][i])
    for s in (-1, 1):
        p.dot("w", s * r, 0)
        p.dot("l", 0, s * r)
    return p


def fracture(i):
    p = Cel(38, ink)
    if i == 0:
        p.star(0, 0, 14, 8)
        for s in (-1, 1):
            p.shape("l", (0, 0), (s * 10, 7), (s * 4, 0), (s * 12, -5))
            p.line("w", (s * 9, 7), (0, -1), (-s * 12, -4))
    if i == 1:
        p.star(-9, 2, 4, 6)
        p.star(8, -1, 3, 4)
    for s in (-1, 1):
        r = [5, 10, 15, 17, 18][i]
        p.line("r", (s * (r - 3), -8), (s * r, -10), (s * (r - 4), -12))
        p.line("l", (s * (r - 4), -8), (s * r, -10))
        if i <= 2:
            p.line("m", (s * r, -10), (0, -13))
    return p


def spire(side, i):
    p = Cel(38, ink)

    # Push out from a foot on either side. Break off the tips to reopen the middle.
    def poly(c, *pts):
        p.shape(c, *[(side * x, y) for x, y in pts])

    if i >= 4:
        x, y = (13, 11) if i == 4 else (14, 10)
        if i == 4:
            poly("b", (9, 3), (13, 12), (13, 6), (10, 2))
            p.line("m", (side * 10, 5), (side * 13, 12))
            p.line("r", (side * 13, 3), (side * 15, 5))
        p.star(side * x, y, 5 - i, 6 - i)
        p.dot("m", side * 10, 3)
        return p
    h = [-2, 10, 16, 14][i]
    x = [4, 8, 12, 13][i]
    foot = [-11, -10, -10, -4][i]
    b = [0, 2, 1, 5][i]
    lead = -5 if i < 3 else 1
    poly("d", (b - 3, foot), (b, foot + 5), (x, h), (b + 6, foot + 1))
    poly("b", (b - 2, foot + 1), (b, foot + 5), (x, h), (b + 5, foot + 1))
    poly("r", (b - 1, foot + 1), (x, h), (b + 3, foot + 3))
    poly("m", (b - 1, foot + 3), (x, h), (b + 1, foot + 4))
    p.line("l", (side * b, foot + 5), (side * x, h))
    p.line("w", (side * (x - 2), h - 5), (side * x, h))
    if i < 4:
        poly("b", (5, foot), (15, lead + 3), (10, foot))
        p.line("m", (side * 5, foot + 1), (side * 15, lead + 3))
        p.dot("w", side * 15, lead + 3)
    if i in (2, 3):
        p.star(side * (x - 1), h - 1, 2, 3)
    return p


head = strip("Head", [lance(a, i) for a in range(5) for i in range(2)])
chips = [Cel(8, ink) for _ in range(4)]
chips[0].stamp(-3, 2, "....lw", "..llm.", "llmmb.", "brbb..", ".bb...", ".b....")
chips[1].stamp(-2, 2, "...l", "..wm", "lmmb", ".bb.")
chips[2].stamp(-1, 1, ".lw", "mrb", ".b.")
chips[3].dot("l", 0, 0)
chisel = strip("Chisel", chips)
rime = [Cel(10, ink) for _ in range(3)]
rime[0].stamp(-4, 1, "...rmmll", "brmllwww", "..brrrm.")
rime[1].stamp(-2, 0, "brml", ".br.")
rime[2].stamp(-1, 0, "bp")
wake = strip("IceVein", rime)
cold = [Cel(8, ink) for _ in range(3)]
cold[0].star(0, 0, 1, 2, "m")
cold[1].stamp(-1, 0, "ml")
cold[2].dot("r", 0, 0)
dust = strip("Frost", cold)
cast = emit("Cast", strip("Lock", [lock(i) for i in range(5)]), role="Cast")
cast["children"] = [
    emit("Crackle", dust, count=7, radius=6, speed=(17, 36), order=45),
    emit(
        "IceSpray",
        chisel,
        count=4,
        radius=4,
        speed=(31, 42),
        start=1,
        gravity=0.52,
        drift=(0, 35),
        order=42,
    ),
]
missile = emit("Missile", wake, role="Missile", rate=88, life=1.65, order=42)
missile["children"] = [
    emit("Splinters", chisel, rate=26, radius=5, speed=(19, 29), gravity=0.52, life=1.7, order=44),
    emit("Vapour", dust, rate=58, radius=3, speed=(13, 46), gravity=-0.35, life=1.7, order=40),
]
hit = emit("Hit", strip("Break", [fracture(i) for i in range(5)]), role="Hit", order=44)
hit["children"] = [
    emit("West", strip("WestSpire", [spire(-1, i) for i in range(6)]), pos=(-6, -4), order=45),
    emit("East", strip("EastSpire", [spire(1, i) for i in range(6)]), pos=(5, -4), start=1, order=46),
    emit("Snow", dust, count=9, speed=(28, 60), gravity=-0.12, radius=3, life=4, order=47),
    emit("Spall", chisel, count=6, gravity=0.49, speed=(33, 55), drift=(0, 43), radius=4, life=6, order=48),
]


def small_hit(p, i):
    if i == 0:
        p.star(0, 0, 7, 4)
    for s in (-1, 1):
        y = [-3, 1, 6, 7, 7][i]
        if i < 4:
            p.shape("b", (s * 3, -8), (s * 9, y), (s * 7, -6))
            p.line("m", (s * 3, -7), (s * 9, y))
        p.line("w", (s * 8, y - 2), (s * 9, y))
        if i < 3:
            p.line("r", (0, -8), (s * 6, -7))


small = small_art(
    ink,
    [
        ["..llm......", "..mllwll...", "bbrlwwwwwwl", "..rrmmrr...", ".bbbr......"],
        [".l.mlm.....", "..lllwll...", ".brmwwwwwww", "..rrmlrr...", "..bb.m....."],
    ],
    small_hit,
    dust,
)


play("Glacier Chisel", 6849, head, cast, missile, hit, small, motion(0.27, 8, 0.69, -4, 5, 9, charge=True))
