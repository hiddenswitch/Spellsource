"""Healing Word. A turquoise eighth note turns into a choir of climbing crosses."""

from spell_study import arc, fleck, make, stamp


def cross(p, x, y, r):
    if r >= 3:
        p.line("b", (x - 1, y - r), (x - 1, y + r))
        p.line("b", (x - r, y - 1), (x + r, y - 1))
        p.line("l", (x + 1, y - r), (x + 1, y + r))
        p.line("l", (x - r, y + 1), (x + r, y + 1))
    p.line("w", (x - r, y), (x + r, y))
    p.line("w", (x, y - r), (x, y + r))


def head(p, i):
    p.shape("b", (-7, -3), (-4, 0), (0, 0), (0, -5), (-3, -7), (-7, -6))
    p.shape("m", (-7, -3), (-4, 0), (0, 0), (0, -4), (-4, -6), (-7, -5))
    p.line("l", (-7, -4), (-4, -1), (0, 0))
    p.line("m", (0, -3), (0, 8), (6, 5), (7, 1 + i), (1, 4))
    p.line("w", (-1, -2), (-1, 8), (5, 6), (7, 3 + i))
    cross(p, 6, -3 + i, 2)


def fragment(p, i):
    stamp(
        p,
        [["..l..", ".mwm.", "lwwwl", ".mwm.", "..l.."], [".l.", "lwl", ".l."], [".a.", "ata", ".a."], ["m"]][
            i
        ],
    )


def charge(p, i):
    if i < 3:
        cross(p, 0, 0, [3, 6, 3][i])
    for k in (-1, 1):
        x = k * (5 + i * 2)
        p.line("m", (x, 3 + i), (x, -5 + i), (x - k * 4, -4 + i))
        fleck(p, x, 4 + i, 2 - i, "a")


def bloom(p, i, x, y):
    if i < 2:
        cross(p, 0, 0, min(5, x // 3))
    if 0 < i < 5:
        arc(p, "m", round(x * 0.9), round(y * 0.53), 178 + i * 12, 362 - i * 12, 0, round(y * (i - 3) * 0.19))
        if x > 12:
            arc(
                p,
                "l",
                round(x * 0.75),
                round(y * 0.4),
                195 + i * 8,
                345 - i * 8,
                0,
                round(y * (i - 3) * 0.19),
            )
    for s in (-1, 1):
        k = i - (1 if s < 0 else 0)
        if k >= 0:
            a = s * round(x * (0.56, 0.73, 0.81, 0.9, 0.87, 0.79)[k])
            b = round(y * (-0.44, -0.09, 0.32, 0.6, 0.81, 0.96)[k])
            cross(p, a, b, max(0, min(x // 5, [1, 3, 4, 2, 1, 0][k])))
            if k > 1 and x > 12:
                fleck(p, a - s * 4, b - round(y * 0.42), 1 if k < 4 else 0, "a")
    if i > 2:
        fleck(p, 1, round(y * (0.78 + i * 0.05)), 5 - i, "a")


make(
    "spell_healing_word",
    "Healing Word",
    2169,
    "323450 168787 29d2bf 7df4ce f6ffe7 f6b25c ffe794",
    head,
    [
        ["...wlm", "...w.m", "...w..", ".mlw..", "lwwm..", ".mm..."],
        ["...wll", "...wm.", "...w..", ".mlw..", "lwwm..", ".mm..."],
    ],
    fragment,
    charge,
    bloom,
    [[0, 35, 17, 7]],
    [(0, 2, 1, 5)],
    hostile=False,
    gravity=-0.39,
    drift=33,
    speed=29,
    trail=1.58,
)
