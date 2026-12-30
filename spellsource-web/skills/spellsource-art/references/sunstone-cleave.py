# Sunstone Cleave
import os
from pathlib import Path

from layered_casts import Cel, emit, motion, palette, play, small_art, strip

# Reruns read the existing cels/ and plan.luau. Change the emitter values below
# to retune motion, or start in a new folder to redraw every strip from code.
os.chdir(Path(__file__).resolve().parent)

ink = palette(d="692842", b="ab3b2c", r="f3632c", m="ff9d31", l="ffda60", w="fff7bf", p="c05259")


def crescent(angle, i):
    p = Cel(26, ink, angle)
    # Keep the inside of the blade hollow, with a suspended sunstone.
    for s in (-1, 1):
        p.shape("d", (-8, s * 10), (0, s * 9), (6, s * 5), (8, 0), (1, 0), (-1, s * 6))
        p.shape("r", (-7, s * 10), (0, s * 8), (5, s * 5), (7, 0), (2, 0), (0, s * 5))
        p.shape("m", (-6, s * 10), (1, s * 8), (6, s * 4), (7, 0), (4, 0), (2, s * 5))
        p.line("l", (-6, s * 10), (-1, s * 9), (4, s * 6), (7, s * 2), (7, 0))
        p.line("w", (3, s * 7), (6, s * 4), (7, s * 2), (7, 0))
        p.line("l", (4, s * 5), (6, s * 2), (6, 0))
        p.dot("w", -6 - i, s * 10)
    p.shape("r", (-8, 0), (-3, 3), (0, 0), (-3, -3))
    p.shape("l", (-6, 0), (-3, 2), (-1, 0), (-3, -2))
    p.star(-3, 0, 1 + i, 1, "w")
    p.star(6, 0, 3 - i, 2, "l")
    return p


def corona(i):
    p = Cel(36, ink)
    if i < 3:
        p.star(0, 0, [5, 14, 7][i], [7, 9, 3][i])
    r = [4, 7, 10, 13, 15][i]
    for s in (-1, 1):
        x = r * s
        p.line("r", (x, 2), (x, -2), (x - s * 3, -5))
        p.line("l", (x - s * 3, 5), (x, 2), (x, 0))
        if i in (1, 2):
            p.line("w", (x - s * 2, 5), (x + s, 2))
        p.dot("m", x - s * 2, -5)
    return p


def cut(i):
    p = Cel(50, ink)
    if i == 0:
        p.star(0, 0, 12, 11)
        p.shape("w", (-11, -9), (1, 4), (14, 9), (3, -2))
        p.line("l", (-8, -7), (0, -3), (6, 0))
    if i in (1, 2):
        shift = i - 1
        p.shape(
            "r",
            (-19, -14),
            (-3, -6 + shift),
            (9, 2 + shift),
            (14, 8),
            (18, 17),
            (16, 8),
            (13, 3),
            (7, -2),
            (-4, -8),
        )
        p.shape(
            "l",
            (-18, -14),
            (4, 0 + shift),
            (14, 10 + shift),
            (18, 17),
            (14, 6 + shift),
            (8, 1 + shift),
            (-2, -5),
        )
        p.line("w", (-14, -12), (2, -3 + shift), (13, 6 + shift), (17, 14))
        p.line("w", (-3, -5 + shift), (7, 1 + shift), (15, 10 + shift))
        if i == 1:
            p.line("m", (-12, 9), (-5, 4), (-2, 0), (3, -4), (9, -10))
            p.star(-1, -2, 7, 6)
    if i >= 2:
        x, y = [(14, 12), (18, 17), (20, 20), (21, 22)][i - 2]
        if i < 5:
            p.line("m", (x - 2, y - 5), (x, y))
            p.line("r", (-x - 1, -12), (-x + 4, -10))
        p.star(x, y, 5 - i, 5 - i)
        p.dot("l", -x, -12)
    return p


head = strip("Head", [crescent(a, i) for a in range(5) for i in range(2)])
chips = [Cel(8, ink) for _ in range(4)]
chips[0].stamp(-3, 3, "...mlw", "..ml..", ".rm...", ".br...", ".brm..", "..brmm")
chips[1].stamp(-2, 2, "..ml", ".rm.", ".br.", "..mm")
chips[2].stamp(-1, 1, ".m", "br")
chips[3].dot("r", 0, 0)
chip = strip("Crescent", chips)
streaks = [Cel(12, ink) for _ in range(3)]
streaks[0].stamp(-5, 1, ".....rmmll.", "brrmmlllwww", ".....brr...")
streaks[1].stamp(-3, 0, "bbrmml", "...br.")
streaks[2].stamp(-1, 0, "pbr")
streak = strip("Ray", streaks)
dust = [Cel(8, ink) for _ in range(4)]
dust[0].star(0, 0, 1, 2)
dust[1].stamp(-1, 0, "mlw", ".m.")
dust[2].stamp(-1, 0, "rm")
dust[3].dot("p", 0, 0)
ember = strip("Ember", dust)
cast = emit("Cast", strip("Corona", [corona(i) for i in range(5)]), role="Cast")
cast["children"] = [
    emit("Forge", chip, radius=5, speed=(15, 34), count=5, gravity=0.32, drift=(0, 27)),
    emit("Filings", ember, count=6, speed=(28, 53), radius=4, order=46),
]
missile = emit("Missile", streak, role="Missile", rate=66, life=1.7, order=42)
missile["children"] = [
    emit("ShedGold", chip, rate=19, radius=6, speed=(6, 25), gravity=0.28, life=1.9, order=43),
    emit("HotRim", ember, rate=66, radius=6, speed=(14, 31), life=1.65, order=45),
]
hit = emit("Hit", strip("Sever", [cut(i) for i in range(6)]), role="Hit", order=48)
hit["children"] = [
    emit("Gilding", chip, count=8, radius=4, speed=(32, 55), drift=(3, 31), gravity=0.48, life=5, order=45),
    emit("Spatter", ember, count=12, radius=2, speed=(29, 59), drift=(8, 20), gravity=0.23, order=44),
    emit(
        "ArcTip",
        ember,
        pos=(10, 8),
        count=5,
        start=2,
        radius=2,
        speed=(15, 26),
        drift=(11, 23),
        gravity=0.24,
        order=46,
    ),
]


def small_hit(p, i):
    if i == 0:
        p.star(0, 0, 6, 4)
    if i < 2:
        p.line("w", (-7, -5), (1, 0), (6, 5), (7, 7))
    if i < 3:
        p.line("r", (-8, -6), (0, -2), (6, 3), (8, 7))
    if i > 0:
        p.star(6 + i, 4 + i, max(0, 3 - i), max(0, 3 - i))
        p.dot("m", -5 - i, -4 - i)


small = small_art(
    ink,
    [
        [
            "..ml.....",
            "...rml...",
            "....rml..",
            "..l..rlw.",
            "rwww.rmw.",
            "..l..rlw.",
            "....rml..",
            "...rml...",
            "..ml.....",
        ],
        [
            "..lm.....",
            "...rml...",
            "....rml..",
            "..l..rlw.",
            ".lwl.rwww",
            "..l..rlw.",
            "....rml..",
            "...rml...",
            "..lm.....",
        ],
    ],
    small_hit,
    ember,
)


play("Sunstone Cleave", 4341, head, cast, missile, hit, small, motion(0.22, -19, 0.76, -12, 6, 9))
