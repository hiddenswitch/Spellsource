# Jade Benediction
import os
from pathlib import Path

from layered_casts import Cel, emit, motion, palette, play, small_art, strip

# Reruns read the existing cels/ and plan.luau. Change the emitter values below
# to retune motion, or start in a new folder to redraw every strip from code.
os.chdir(Path(__file__).resolve().parent)

ink = palette(d="163855", b="15736b", m="2fcb91", l="7bfab0", w="f2ffdc", a="f6d477", t="459d9d")


def orb(angle, i):
    p = Cel(22, ink, angle)
    # Split leaf vanes point back, the pale lozenge sits one pixel ahead of centre.
    for s in (-1, 1):
        p.shape("b", (-9, s * (6 - i)), (-3, s * 5), (3, s * 3), (-3, 0))
        p.shape("m", (-9, s * (6 - i)), (-3, s * 4), (2, s * 3), (-3, s * 2))
        p.line("l", (-8, s * (6 - i)), (-3, s * 4), (0, s * 3))
    p.shape("d", (-6, 0), (0, 6), (7, 0), (0, -6))
    p.shape("b", (-5, 0), (0, 5), (6, 0), (0, -5))
    p.shape("m", (-4, 0), (0, 4), (5, 0), (0, -4))
    p.shape("l", (-3, 0), (1, 3), (5, 0), (1, -3))
    p.star(1, 0, 5 + i, 4 - i, "l", "w")
    p.dot("a", -6 - i, 0)
    return p


def cross(i):
    p = Cel(10, ink)
    if i < 2:
        p.stamp(-3, 3, "..lll..", "..lww..", "llwwwll", "lwwwwwl", "mmwwwmm", "..mlm..", "..bmb..")
    elif i == 2:
        p.stamp(-2, 2, "..l..", "..w..", "lwwwl", "..w..", "..m..")
    elif i == 3:
        p.stamp(-1, 1, ".l.", "mwl", ".m.")
    else:
        p.dot("m", 0, 0)
    return p


def bless(i):
    p = Cel(42, ink)
    if i < 2:
        p.star(0, 0, (10, 6)[i], (12, 8)[i])
        if i == 0:
            p.stamp(-2, 2, ".lwl.", ".www.", "wwwww", ".www.", ".lwl.")
    # A chalice opens from below, then breaks into high lights at both tips.
    for s in (-1, 1):
        x = (5, 10, 14, 16, 17, 17)[i]
        y = (-4, -3, 1, 6, 11, 15)[i]
        if i < 4:
            tail = (0, 1, 5, 10)[i]
            p.shape(
                "b", (s * tail, -6), (s * (x - 3), y - 4), (s * x, y + 5), (s * x, y), (s * (x - 2), y - 5)
            )
            p.line("m", (s * tail, -5), (s * (x - 4), y - 4), (s * x, y), (s * x, y + 5))
            p.line("l", (s * (x - 4), y - 3), (s * (x - 1), y), (s * x, y + 5))
            p.line("w", (s * x, y + 2), (s * x, y + 5))
        if i > 1:
            p.star(s * (x - 1), y + 3, (2 if i < 5 else 0), (3 if i < 5 else 0), "a", "w")
    return p


def open_hand(i):
    p = Cel(28, ink)
    p.star(0, 0, [3, 8, 5, 1][i], [7, 10, 4, 1][i])
    for s in (-1, 1):
        r = [5, 7, 10, 12][i]
        p.line("m", (s * (r - 3), -2 + i), (s * r, 1 + i), (s * r, 4 + i))
        p.line("l", (s * (r - 2), -1 + i), (s * r, 1 + i))
        p.dot("a", s * r, 4 + i)
    return p


head = strip("Head", [orb(a, i) for a in range(5) for i in range(2)])
crosses = strip("Cross", [cross(i) for i in range(5)])
sparks = [Cel(8, ink) for _ in range(3)]
sparks[0].stamp(-2, 1, ".mml", "blww", ".bb.")
sparks[1].stamp(-1, 0, "bml", ".t.")
sparks[2].dot("t", 0, 0)
spark = strip("Spark", sparks)
gold = [Cel(8, ink) for _ in range(3)]
gold[0].star(0, 0, 1, 2, "a")
gold[1].stamp(0, 0, "w", "a")
gold[2].dot("a", 0, 0)
pollen = strip("Pollen", gold)
cast = emit("Cast", strip("Offering", [open_hand(i) for i in range(4)]), role="Cast")
cast["children"] = [emit("Lift", pollen, count=6, radius=4, speed=(15, 38), drift=(0, 23))]
missile = emit("Missile", spark, role="Missile", rate=89, radius=1, speed=(3, 18), life=2.05, order=42)
missile["children"] = [
    emit("LittleCrosses", crosses, rate=12, radius=3, speed=(6, 16), drift=(0, 32), life=2.2, order=43),
    emit("GoldDust", pollen, rate=28, radius=3, speed=(12, 28), gravity=0.22, life=2.1, order=40),
]
hit = emit("Hit", strip("Chalice", [bless(i) for i in range(6)]), role="Hit")
hit["children"] = [
    emit("LeftCross", crosses, pos=(-12, -5), drift=(-7, 49), start=1, order=46),
    emit("RightCross", crosses, pos=(12, -2), drift=(5, 43), start=2, order=46),
    emit("HighCross", crosses, pos=(7, 13), drift=(11, 36), start=1, order=47),
    emit(
        "Fountain", spark, count=9, speed=(21, 44), radius=4, drift=(0, 21), gravity=-0.17, life=5, order=41
    ),
    emit("GoldRain", pollen, count=6, speed=(18, 45), radius=5, drift=(0, 25), start=2, life=5, order=45),
]


def small_hit(p, i):
    if i < 2:
        p.star(0, 0, 4 - i * 2, 6 - i * 3)
    for s in (-1, 1):
        x, y = (5 + min(3, i), -3 + i * 2)
        p.star(s * x, y, 2 - i // 2, 2 - i // 2)
        if i < 3:
            p.line("m", (s * x, y - 2), (s * (x - 3), y - 4))
        if i in (2, 3):
            p.dot("a", s * 4, y + 4)


small = small_art(
    ink,
    [
        ["....m....", "...lwl...", ".mlwwllm.", "blwwwlllm", ".mlwwllm.", "...lwl...", "....m...."],
        ["....m....", "..mlwl...", "bmllwllm.", ".lwwwwwlm", "bmllwllm.", "..mlwl...", "....m...."],
    ],
    small_hit,
    pollen,
)


play(
    "Jade Benediction",
    8025,
    head,
    cast,
    missile,
    hit,
    small,
    motion(0.23, 31, 0.76, 44, 7, 9, recoil=False),
)
