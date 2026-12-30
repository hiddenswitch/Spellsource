"""Web Wrap. Spun silk travels as a bobbin and catches the actor in a web with an open centre."""

from spell_study import fleck, make, point, stamp


def head(p, i):
    p.shape("b", (-7, 0), (-3, 6), (4, 6), (9, 1), (5, -5), (-3, -6))
    for s in (-1, 1):
        p.line("m", (-12, s * (5 - i)), (-7, 0), (s * 2, s * 6), (8, s), (4, -s * 4))
        p.line("l", (-9, -s * 4), (-4, -s * 3), (s * 2, s * 5), (8, s))
        p.line("w", (-6, s), (-1, -s * 5), (5, -s * 4), (7, s * 2))
    p.line("a", (-2, 3), (3, 1), (1, -2), (-2, 0), (0, 1))
    p.dot("w", 0, 0)


def fragment(p, i):
    stamp(p, [["..l..", ".w.m.", "l...m", ".m.l.", "..l.."], [".w.", "l.m", ".l."], [".l", "m."], ["b"]][i])


def charge(p, i):
    for k in range(6):
        a = 60 * k + 18 * i
        r = [6, 10, 13, 12, 9][i]
        u, v = point(r, r, a)
        p.line("m", (u, v), point(r * 0.45, r * 0.45, a + 30), point(r, r, a + 60))
        fleck(p, u, v, 1 if i < 3 else 0)
    if i < 2:
        p.star(0, 0, 5, 6)


def bloom(p, i, x, y):
    r = [0.38, 0.78, 1, 1, 0.88, 0.6][i]
    for j in range(8):
        a = j * 45 + 22
        u, v = point(x * r, y * r, a)
        inner = 0.74 if i < 4 else 0.86
        near = point(x * r * inner, y * r * inner, a + 22)
        tip = point(x * r, y * r, a + 45)
        if i < 4 and (x > 12 or i >= 1):
            p.line("l", (u, v), near, tip)
            p.line("w", (u, v), point(x * r * 1.11, y * r * 1.11, a))
        if 1 <= i <= 3 and x > 12:
            end = point(x * r * 0.58, y * r * 0.58, a)
            p.line("m", (u, v), end)
            if j in (0, 3, 4, 5, 6, 7):
                p.line(
                    "m",
                    end,
                    point(x * r * 0.46, y * r * 0.46, a + 22),
                    point(x * r * 0.58, y * r * 0.58, a + 45),
                )
        if i == 4 and j % 2 == 0:
            p.line("m", (u, v), near)
        if i >= 3 or j % 2:
            fleck(p, u, v, 1 if x >= 14 and i in (1, 2) else 0, "a")


make(
    "spell_web_wrap",
    "Web Wrap",
    1448,
    "342541 524573 8c83bc dcd9fb fff8df f2c978 cbd1ef",
    head,
    [[".mlll.", "mlbblw", "lwlwlm", ".lllm."], ["..llm.", ".lwblm", "mlblwl", ".lllm."]],
    fragment,
    charge,
    bloom,
    [[0, -18, 24, 7]],
    [(-2, 0, 0, 2), (-3, 2, 2, 3), (1, 0, 4, 2)],
    hostile=False,
    gravity=-0.22,
    drift=12,
    speed=29,
    trail=1.56,
)
