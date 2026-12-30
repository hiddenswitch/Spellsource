# Briarheart
import math
import os
from pathlib import Path

from layered_casts import Cel, emit, motion, palette, play, small_art, strip

# Reruns read the existing cels/ and plan.luau. Change the emitter values below
# to retune motion, or start in a new folder to redraw every strip from code.
os.chdir(Path(__file__).resolve().parent)

ink = palette(
    d="272847",
    b="176055",
    m="34bf7c",
    l="81feb4",
    w="fff9c5",
    v="782252",
    r="cb3161",
    p="ff78a1",
    g="ffbfdf",
    a="ffd169",
)


def bud(angle, i):
    p = Cel(26, ink, angle)
    # A mint lance pierces the folded bud. Leaves flex about the same two hinges.
    for s in (-1, 1):
        y = s * (7 - 2 * i)
        p.shape("d", (-11, y), (-6, s * 6), (2, 0), (-5, 0), (-8, s * 2))
        p.shape("b", (-10, y), (-5, s * 4), (2, 0), (-8, s * 2))
        p.shape("m", (-10, y), (-6, s * 5), (0, s), (-6, s * 3))
        p.line("l", (-10, y), (-6, s * 5), (-3, s * 3))
    p.shape("v", (-6, 0), (-2, 5), (3, 4), (7, 1), (2, -4), (-2, -5))
    p.shape("r", (-5, 0), (-2, 4), (3, 3), (6, 1), (2, -3), (-2, -4))
    p.shape("p", (-3, 3), (1, 4), (6, 1), (1, 0), (-1, -2))
    p.line("g", (-2, 3), (0, 4), (4, 2))
    p.line("r", (-3, 2), (-1, 0), (1, 0), (2, 2))
    p.line("g", (-3, -1), (-1, -3), (3, -2))
    p.shape("b", (1, -2), (4, 2), (11, 0), (5, -2))
    p.shape("l", (3, 0), (5, 2), (11, 0), (5, -1))
    p.line("w", (5, 1), (11, 0))
    p.dot("w", -1, 2)
    return p


def sprout(i):
    p = Cel(34, ink)
    for s in (-1, 1):
        x = [4, 7, 11, 14, 15][i]
        y = [5, 9, 12, 13, 14][i]
        if i < 4:
            p.line("b", (0, 0), (s * (x - 2), 1), (s * x, y - 4), (s * (x - 2), y))
            p.shape("m", (s * (x - 3), 2), (s * (x - 5), y), (s * x, y - 3), (s * x, 2))
            p.line("l", (s * (x - 5), y), (s * (x - 3), y - 2), (s * x, 2))
        p.star(s * x, y - 3, 1, 2, "p", "g")
    if i < 3:
        p.star(0, 1, [4, 10, 5][i], [5, 9, 3][i], "p")
    return p


def blossom(i):
    p = Cel(46, ink)
    if i == 0:
        p.star(0, 0, 8, 9, "p")
        p.star(0, 0, 6, 5, "a")
    for n in range(5):
        rose_petal(p, i, n)
    if i == 1:
        p.star(0, 0, 4, 4, "a")
    return p


def rose_petal(p, i, n):
    # One notched petal per spoke. Leave the centre open after the first flash.
    phi = math.pi * (0.5 + 2 * n / 5 + i * 0.034)
    c, s = math.cos(phi), math.sin(phi)
    r = [3, 8, 11, 14, 17, 19][i]
    length = [5, 8, 8, 6, 4, 2][i]
    breadth = [2, 4, 4, 3, 2, 1][i]

    def pos(x, y):
        u = r + length * x
        return (u * c - y * breadth * s, u * s + y * breadth * c)

    def petal(color, *points):
        p.shape(color, *[pos(x, y) for x, y in points])

    petal("v", (0, 0), (0.44, -1), (1, -0.7), (0.8, 0), (1, 0.65), (0.55, 1))
    petal("r", (0.08, 0), (0.5, -0.85), (1, -0.6), (0.7, 0.15), (0.87, 0.74), (0.46, 0.7))
    petal("p", (0.22, 0), (0.45, -0.7), (0.92, -0.65), (0.66, 0.08), (0.91, 0.64), (0.46, 0.38))
    p.line("g", pos(0.5, -0.7), pos(0.92, -0.65))
    if i <= 3:
        p.line("w", pos(0.22, 0), pos(0.48, -0.2))


def vines(i):
    p = Cel(50, ink)
    for s in (-1, 1):
        x, y = [(7, -7), (13, -9), (17, -5), (19, 2), (21, 7), (21, 12)][i]
        if i < 5:
            p.line("b", (s * (x - 7), -9), (s * (x - 1), y - 3), (s * x, y), (s * (x - 2), y + 4))
            p.line("m", (s * (x - 7), -8), (s * (x - 2), y - 3), (s * (x - 1), y))
            p.shape("m", (s * x, y), (s * (x - 5), y + 3), (s * (x - 4), y + 6))
            p.line("l", (s * (x - 4), y + 6), (s * x, y))
        p.dot("l", s * x, y + 2)
    return p


head = strip("Head", [bud(a, i) for a in range(5) for i in range(2)])
leaves = [Cel(8, ink) for _ in range(4)]
leaves[0].stamp(-3, 2, "....ll", "..llmm", ".lmmbb", "mmmbb.", "bbb...")
leaves[1].stamp(-2, 1, "..llm", ".lmmb", "mbbb.")
leaves[2].stamp(-1, 1, ".lm", "mb.")
leaves[3].dot("m", 0, 0)
leaf = strip("Leaf", leaves)
petals = [Cel(8, ink) for _ in range(5)]
petals[0].stamp(-2, 2, ".pp..", "gpppg", ".pprp", ".vrr.", "..v..")
petals[1].stamp(-2, 1, ".ggpp", "ppprv", ".rrv.")
petals[2].stamp(-1, 2, ".g.", "ppr", "rrv", ".v.")
petals[3].stamp(-1, 0, "gpr", "rv.")
petals[4].dot("p", 0, 0)
petal = strip("Petal", petals)
dew = [Cel(8, ink) for _ in range(3)]
dew[0].star(0, 0, 1, 1, "a")
dew[1].stamp(-1, 0, "mw")
dew[2].dot("m", 0, 0)
spark = strip("Dew", dew)
cast = emit("Cast", strip("Unfurl", [sprout(i) for i in range(5)]), role="Cast")
cast["children"] = [
    emit("Pollen", spark, count=6, radius=4, speed=(12, 30), gravity=-0.23),
    emit("Calyx", petal, count=4, start=1, radius=5, drift=(0, 15), speed=(21, 38), gravity=0.24),
]
missile = emit("Missile", leaf, role="Missile", rate=45, life=2.14, speed=(6, 26), radius=2, order=43)
missile["children"] = [
    emit("RoseOil", petal, rate=17, life=2.1, speed=(15, 32), radius=4, gravity=0.26, order=45),
    emit("DewDrops", spark, rate=45, life=2.15, speed=(21, 44), radius=3, gravity=-0.32, order=41),
]
hit = emit("Hit", strip("WildRose", [blossom(i) for i in range(6)]), role="Hit", order=46)
hit["children"] = [
    emit("Thicket", strip("Vine", [vines(i) for i in range(6)]), start=1, order=42),
    emit(
        "Confetti",
        petal,
        count=5,
        start=2,
        radius=9,
        speed=(29, 44),
        drift=(0, 35),
        gravity=0.52,
        life=6,
        order=45,
    ),
    emit("Seeds", spark, count=9, radius=4, speed=(31, 66), life=4, order=47),
    emit("Foliage", leaf, count=4, speed=(31, 48), radius=5, gravity=0.24, life=4, order=43),
]


def small_hit(p, i):
    if i == 0:
        p.star(0, 0, 4, 6, "g")
    for j in range(5):
        a = j * 2 * math.pi / 5 + 1.57 + i * 0.09
        x, y = round((5 + i) * math.cos(a)), round((5 + i) * math.sin(a))
        if i < 3:
            p.stamp(x - 1, y + 1, ".g.", "gpp", ".r.")
        else:
            p.dot("p", x, y)
        if i in (1, 2):
            p.dot("l", x - 1, y - 2)


small = small_art(
    ink,
    [
        [
            "lm.........",
            ".blgpp.....",
            "..rpgpmll..",
            "..vrrmllwww",
            "..vprpm....",
            ".mm........",
            "l..........",
        ],
        [
            "...........",
            "lllgpp.....",
            ".mrpgpmll..",
            "..vrgmllwww",
            "..vprpm....",
            "mml........",
            "...........",
        ],
    ],
    small_hit,
    spark,
)


play("Briarheart", 7231, head, cast, missile, hit, small, motion(0.27, -27, 0.62, 57, 8, 11))
