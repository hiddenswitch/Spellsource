"""Wind's Grace. A white swallow swoops low and turns into a pair of feathered wings."""

from spell_study import arc, fleck, make, stamp


def head(p, i):
    for s in [-1, 1]:
        p.shape("m", (-12, s * 4), (-3, s), (-7, s * (9 - 3 * i)), (2, s * (5 - i)), (5, 0))
        p.line("w", (-8, s * (10 - 3 * i)), (2, s * (5 - i)), (5, 0))
        p.line("l", (-10, s * 4), (-3, s), (2, s * 2))
    p.shape("w", (-6, 0), (4, 3), (8, 1), (7, -2), (3, -3))
    p.dot("d", 6, 1)
    p.line("a", (8, 1), (11, 0))


def fragment(p, i):
    stamp(p, [["...w", "..wl", ".wll", "mm.."], ["..w", ".ll", "m.."], [".l", "m."], ["m"]][i])


def charge(p, i):
    for u in (-1, 1):
        arc(p, "m", 6 + 2 * i, 4 + i, 185 + 8 * i, 355 - 7 * i, 0, u * (3 + i))
        fleck(p, u * (5 + 2 * i), u * (3 + i), 2 - i)
    if i < 3:
        p.star(0, 0, 7, 8 - 2 * i)


def bloom(p, i, x, y):
    r = (0.47, 0.82, 1, 0.91, 0.84, 0.76)[i]
    rise = round(y * (-0.33, -0.24, -0.14, 0, 0.3, 0.53)[i])
    for s in (-1, 1):
        for j in range(3 if x >= 14 else 2):
            outer = s * round(x * r * (1 - 0.08 * j))
            tip = rise + round(y * (0.87 - 0.27 * j) * (1 - i * 0.09))
            base = s * round(x * r * (0.26 + 0.065 * i)), rise - round(0.24 * y * j)
            bend = (round(outer * 0.78), tip - max(1, y // 5))
            if i < 4:
                p.shape("m", base, (outer, tip), bend)
                p.line("l", base, bend, (outer, tip))
                p.line("w", base, (outer, tip))
                if x >= 14:
                    p.line("b", (base[0], base[1] - 2), (bend[0] - s, bend[1] - 2), (outer, tip - 1))
            if i > 2:
                fleck(p, outer, tip, 1 if j == 0 and i < 5 else 0, "a")
    if i < 2:
        p.star(0, 0, x // 3, y // 3)


make(
    "spell_wind_s_grace",
    "Wind's Grace",
    5773,
    "123954 21748c 39b6be 92f7da f3ffe4 ffd266 46dbeb",
    head,
    [
        [".l......", "..ww....", "lmlwwwwa", "..ww....", ".l......"],
        [".ll.....", "..lww...", "lmlwwwta", "..lww...", ".ll....."],
    ],
    fragment,
    charge,
    bloom,
    [[0, -35, 25, 7]],
    [(0, 3, 0, 4), (2, 2, 2, 4), (-1, 0, 4, 2)],
    hostile=False,
    gravity=-0.4,
    drift=28,
    speed=33,
    trail=1.67,
)
