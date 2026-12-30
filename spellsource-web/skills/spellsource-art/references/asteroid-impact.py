"""Asteroid Impact. A cracked basalt core dives into a short compression and two waves of ejecta."""

from spell_study import arc, fleck, make, stamp


def head(p, i):
    p.shape("b", (-13, 5), (-4, 5), (-6, 8), (6, 5), (8, -4), (-9, -6), (-6, -3), (-12, -1))
    p.shape("m", (-12, 6 - i), (2, 4), (-3, 7), (8, 3), (8, -3), (-9, -6 + i), (-5, -2), (-13, -1))
    p.shape("l", (-9, 3), (1, 4), (6, 0), (-9, -3), (-4, 0))
    p.shape("d", (-4, 3), (0, 7), (6, 6), (10, 2), (9, -4), (4, -7), (-2, -5), (-5, -1))
    p.shape("b", (-3, 3), (1, 6), (5, 5), (3, 1))
    p.line("m", (1, 6), (3, 1), (-1, -2), (2, -5))
    p.line("l", (4, 6), (8, 4), (10, 1), (8, -4), (5, -6))
    p.line("w", (9, 2), (9, -2), (7, -4))
    p.line("a", (0, -2), (4, -2), (5, -4))


def fragment(p, i):
    stamp(p, [["..llm.", ".lbbbl", "mdddbm", ".mdbm."], [".al.", "mbbm", ".db."], ["lm", "mb"], ["b"]][i])


def charge(p, i):
    for k in (-1, 1):
        j = 6 + i * 2
        p.line("m", (k * j, -5), (k * j, 4), (k * 3, 10 - i))
        p.line("l", (k * (j - 1), 3), (k * 4, 9 - i))
        fleck(p, k * j, 3, 2 - i)
    if i < 3:
        p.star(0, 0, (4, 11, 6)[i], (6, 10, 5)[i])


def bloom(p, i, x, y):
    if i < 2 and (i == 0 or x > 12):
        p.star(0, -i, x // 2, y // 2)
    # The first rim runs along the floor. The second rim tears into rock teeth.
    q = round(x * (0.34, 0.72, 1.04, 1.12, 1.12, 1.1)[i])
    v = -round(y * (0.28, 0.56, 0.78, 0.85, 0.87, 0.88)[i])
    if 0 < i < 5:
        arc(p, "m", q, max(2, y // 5), 165 + 13 * i, 375 - 13 * i, 0, v)
        arc(p, "l", q, max(1, y // 5 - 1), 173 + 14 * i, 367 - 14 * i, 0, v + 1)
    for s in (-1, 1):
        for k in range(2 if x >= 14 else 1):
            u = s * (q - k * q // 3)
            t = v + round(y * (0.61, 1.02, 1.24, 0.97, 0.56, 0.31)[i] * (1 - k * 0.38))
            if i <= 3 and (i > 1 or x > 12):
                heel = round(u * 0.51), v
                p.shape("b", heel, (u, t), (u, v + (t - v) // 2))
                if x >= 14:
                    p.shape("m", heel, (u, t), (u - s * x // 7, v + (t - v) // 3))
                    p.line("a", heel, (u - s * x // 8, v + (t - v) // 3))
                    p.shape("b", (u - s * 3, t + 4), (u, t + 6), (u + 2 * s, t + 3), (u - s, t + 2))
                p.line("m", heel, (u, t))
                p.line("l", (u - s * (x // 7), t - (t - v) // 3), (u, t))
                p.dot("w", u, t)
            fleck(p, u, t + 2, 1 if i in (2, 3) and x > 12 else 0, "a")
        if i >= 3:
            fleck(p, s * round(0.58 * x), round(y * (0.72 - 0.23 * (i - 3))), min(5 - i, x // 7), "m")


make(
    "spell_asteroid_impact",
    "Asteroid Impact",
    2008,
    "231b37 7e3852 f35931 ffb433 fffabb ffda58 ba93d8",
    head,
    [
        [".m..mmm...", ".mlbbbdl..", "lllddbbw..", ".mdbbbbw..", "..mmmla..."],
        ["..m.mmm...", ".mlbbbbl..", "lllddbbw..", "..mddblw..", ".m.mmla..."],
    ],
    fragment,
    charge,
    bloom,
    [[0, 53, 70, 8]],
    [(1, -4, 0, 3), (0, 2, 2, 2), (0, -1, 4, 1)],
    release=1,
    gravity=0.61,
    drift=32,
    speed=51,
    trail=1.68,
)
