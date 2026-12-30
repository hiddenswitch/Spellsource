"""Coin Toss. A notched coin flips between face and edge, splitting into two smaller coins."""

from spell_study import arc, fleck, make, stamp


def coin(p, u, v, w, h, face):
    for a in range(h, -1, -1):
        span = round(w * (1 - (a / h) ** 2) ** 0.5)
        for b in [-1, 1]:
            p.line("t", (u - span, v + b * a), (u + span, v + b * a))
    arc(p, "b", w, h, 175, 368, u, v - 1)
    arc(p, "l", w, h, 0, 360, u, v)
    arc(p, "w", w, h, 32, 128, u, v)
    if face and w >= 3:
        arc(p, "b", w - 2, h - 2, 0, 360, u, v)
        p.line("w", (u, v - h // 2), (u, v + h // 2))
        p.dot("a", u + 1, v)
    else:
        p.line("w", (u, v - h + 1), (u, v + h - 1))


def head(p, i):
    coin(p, 1, 0, 7 - i * 5, 7, not i)
    fleck(p, -3 + i, 5, 1, "l")
    p.line("m", (-11, -3), (-7, -3))
    p.line("a", (-12, 1), (-9, 1))


def fragment(p, i):
    stamp(p, [[".lw.", "wttm", ".mm."], ["lt", "tm"], ["l", "m"], ["m"]][i])


def charge(p, i):
    if i < 2:
        coin(p, 0, 0, 3 + 2 * i, 6, True)
    for k in [-1, 1]:
        a = 8 + i * 2
        p.line("m", (k * a, -1), (k * (a - 3), 2), (k * (a - 1), 5))
        fleck(p, k * (a - 1), 6, 2 - i)


def bloom(p, i, x, y):
    if i == 0:
        p.star(0, 0, x // 2, y // 2)
    for s in [-1, 1]:
        a = s * round(x * (0.29, 0.56, 0.76, 0.88, 0.93, 0.98)[i])
        b = round(y * (0, 0.49, 0.73, 0.63, 0.44, 0.21)[i])
        if 1 <= i <= 4:
            if x >= 14:
                coin(p, a, b, (1, max(3, x // 5), 1, 2)[i - 1], max(3, x // 5), i == 2)
            else:
                fleck(p, a, b, 1 if i in (1, 2) else 0)
        if i < 4:
            arc(p, "t", abs(a), round(y * 0.46), 190 if s < 0 else 275, 265 if s < 0 else 350)
            fleck(p, a, -round(y * 0.32), 1 if i == 2 else 0, "a")
        if i > 2:
            fleck(p, a, b + 2, max(0, 5 - i), "l")


make(
    "spell_coin_toss",
    "Coin Toss",
    700,
    "381d36 9f4432 ef7a35 ffdd69 fffade 92ffe2 f6ae3c",
    head,
    [[".llw.", "ltttl", "ltwtl", "ltttl", ".bbb."], [".w.", ".t.", ".w.", ".l.", ".b."]],
    fragment,
    charge,
    bloom,
    [[0, 54, 48, 8]],
    [(1, -2, 0, 3), (0, 1, 2, 2)],
    gravity=0.48,
    speed=39,
    drift=13,
    trail=1.39,
)
