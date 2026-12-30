"""Poison Dart. A fluted barb flies flat. A pair of fangs and three falling drops mark the sting."""

from spell_study import fleck, make, stamp


def head(p, i):
    for s in [-1, 1]:
        p.shape("d", (-12, s * 5), (-9, s), (-5, 0), (-2, s * 2))
        p.line("a", (-11, s * (5 - i)), (-6, s * 2), (-2, s))
    p.line("b", (-11, -1), (7, -1))
    p.line("l", (-9, 0), (4, 0))
    p.shape("m", (0, -4), (2, 0), (0, 4), (12, 0))
    p.line("l", (0, 3), (11, 0))
    p.line("w", (2, 1), (11, 0))
    fleck(p, 0, 0, 1, "a")


def fragment(p, i):
    stamp(p, [["..m.", ".mw.", ".wlm", ".mm."], [".m.", "wlm", ".b."], ["l", "m"], ["b"]][i])


def charge(p, i):
    if i <= 2:
        p.star(0, 0, 10 - 3 * i, 4 - i)
    for s in (-1, 1):
        p.line("b", (-9 - i, s * (3 + i)), (1 - i, s * (1 + i)), (4 - i, s * (1 + i)))
        p.line("a", (-6 - i, s * (3 + i)), (-i, s * (1 + i)))
        fleck(p, -9 - i, s * (3 + i), 2 - i, "a")


def bloom(p, i, x, y):
    if not i:
        p.star(0, 0, x // 2, y // 3)
    for s in [-1, 1]:
        a = s * round(x * (0.26, 0.55, 0.74, 0.81, 0.82, 0.82)[i])
        b = round(y * (0.3, 0.64, 0.87, 0.83, 0.58, 0.28)[i])
        if i < 4:
            length = round(y * (0.31, 0.78, 1, 0.5)[i])
            edge = (a + s * max(1, x // 7), b - length // 2)
            tip = (a - s * max(1, x // 5), b - length)
            neck = (a - s * max(1, x // 6), b - length // 4)
            p.shape("b", (a, b), edge, tip, neck)
            p.shape("m", (a, b), edge, tip, (a, b - length // 3))
            p.line("l", neck, (a, b), edge, tip)
            p.line("w", (a, b), edge)
            p.dot("w", *tip)
        if i >= 2:
            drop = round(y * (0.15, 0.45, 0.78, 1)[i - 2])
            fleck(p, a, -drop, 1 if i < 4 and x > 12 else 0, "m")
            if i < 5:
                p.line("m", (a, -drop), (a, -drop + max(1, y // 5)))
                if x > 12:
                    p.shape("m", (a, -drop + 4), (a - 2, -drop), (a, -drop - 1), (a + 1, -drop))
                p.dot("w", a, -drop)
    if 1 <= i <= 4:
        fleck(p, 0, -round(y * (i - 1) * 0.26), max(0, 3 - i), "a")


make(
    "spell_poison_dart",
    "Poison Dart",
    9033,
    "281733 48522e 99c431 cff457 fdfec8 f76687 ffaf76",
    head,
    [
        ["a.....m....", ".a....lm...", "llmlwlwwwwl", ".a....lm...", "a.....m...."],
        ["......m....", "aa....lm...", "llmlwlwwwwl", "aa....lm...", "......m...."],
    ],
    fragment,
    charge,
    bloom,
    [[0, 6, 3, 5]],
    [(2, 0, 0, 2), (0, -2, 2, 4)],
    speed=37,
    gravity=0.56,
    drift=-13,
    trail=1.48,
)
