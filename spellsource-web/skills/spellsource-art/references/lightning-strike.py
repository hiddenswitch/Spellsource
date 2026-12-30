"""Lightning Strike. An electric ribbon forks down over the shoulders. A broken return stroke grounds it."""

from spell_study import fleck, make, stamp


def head(p, i):
    p.shape("b", (-11, 2 + i), (-1, 5), (-2, 1), (12, 0), (-3, -5), (-2, -1))
    p.shape("l", (-10, 2 + i), (-2, 4), (-3, 0), (12, 0), (-2, -3), (0, 0))
    p.line("w", (-10, 2 + i), (-2, 3), (-3, 0), (10, 0))
    p.line("a", (-9, -4 + i), (-5, -2), (-7, -2), (1, 0))
    p.line("m", (-6, 5 - i), (0, 5), (0, 3), (7, 1))


def fragment(p, i):
    stamp(p, [["..lw", ".wl.", "..l.", "lm.."], ["..w", ".l.", "m.."], [".l", "m."], ["m"]][i])


def charge(p, i):
    d = 2 + i * 3
    if i < 3:
        p.star(0, 0, 7, 10 - i * 3)
    for s in [-1, 1]:
        u = s * d
        p.line("b", (u, -10 + i), (u - 2 * s, 2), (u + s * 3, 0), (u, 11 - i))
        p.line("l", (u, -10 + i), (u - s, 3), (u + s * 2, 1), (u, 10 - i))
        fleck(p, u, 10 - i, 2 - i, "a")


def bloom(p, i, x, y):
    if i == 0:
        p.star(0, 0, x // 2, round(y * 0.8))
    if i == 2:
        # The gap in the middle separates two discharges.
        for s in (-1, 1):
            fleck(p, s * x, 1, 1)
        return
    for s in (-1, 1):
        tip = round(s * x * (0.35, 0.73, 1, 0.92, 0.97, 0.99)[i])
        if i < 5:
            k = (1 if i < 2 else -1) * s
            path = [
                (tip - k * x // 5, y),
                (tip, y // 4),
                (tip - k * x // 3, y // 3),
                (tip, -round(0.68 * y)),
                (tip + k * x // 6, -y),
            ]
            if i == 4:
                path = path[-2:]
            if x > 12:
                p.line("b", *((u + s, v) for u, v in path))
                if i < 4:
                    p.shape("m", path[0], path[1], (tip - 4 * s, path[1][1] + 1))
                    p.shape("l", path[2], (path[2][0] + 3 * s, path[2][1] - 4), path[3])
                    p.line(
                        "m",
                        path[2],
                        (tip - s * x // 2, -2),
                        (tip - s * x // 3, -2),
                        (tip - s * x // 2, -y // 2),
                    )
                if i < 2:
                    p.line("a", path[1], (round(0.85 * tip), -y // 5), (s * x, -y // 3))
            p.line("w" if i in (1, 3) else "l", *path)
        fleck(p, tip, -y, 1 if i < 4 and x > 12 else 0, "m")


make(
    "spell_lightning_strike",
    "Lightning Strike",
    671,
    "2a1e61 4737ba 6189ff 62edff f3ffff ffe37a b7deff",
    head,
    [
        [".mlw......", "..lw..mm..", "...wwwwwwl", "..lm......"],
        [".mlw......", "..lw...m..", "...wwwwwwl", "..lm......"],
    ],
    fragment,
    charge,
    bloom,
    [[0, 28, 57, 5]],
    [(2, -1, 0, 1), (-2, 1, 1, 1), (1, 0, 3, 1)],
    gravity=-0.32,
    drift=33,
    release=1,
    trail=1.28,
)
