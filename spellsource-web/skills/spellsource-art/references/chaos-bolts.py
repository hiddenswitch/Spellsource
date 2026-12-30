"""Chaos Bolts. Twin forks of witchfire split, cross and bite into a broken hexagon."""

from spell_study import arc, fleck, make, point, stamp


def head(p, i):
    for s in (-1, 1):
        p.shape("b", (-10, s * (4 + i)), (-4, s * 4), (0, s * 6), (8, 0), (-1, s * 2), (-3, s * 3))
        p.line("a", (-10, s * (4 + i)), (-4, s * 3), (-1, s * 5), (7, 0))
        p.line("m", (-7, s * 2), (-1, s * 3), (8, 0))
    p.shape("m", (-4, 0), (1, 4), (10, 0), (1, -4))
    p.shape("w", (-3, 0), (1, 2), (8, 0), (1, -2))
    p.shape("d", (-2, 0), (1, 1), (3, 0), (1, -1))
    p.dot("l", 0, 0)


def fragment(p, i):
    stamp(p, [[".aa.", "a..t", ".aa."], [".at", "a..", ".a."], [".a", "t."], ["b"]][i])


def charge(p, i):
    r = [4, 9, 12, 14, 15][i]
    for s in [-1, 1]:
        p.line("a", (s * r, -6 + i), (s * (r - 3), 0), (s * r, 7 - i))
        p.line("m", (s * r, 5 - i), (s * (r + 1), 1))
        fleck(p, s * r, 6 - i, 2 - i)
    if i < 3:
        p.star(0, 0, [4, 10, 4][i], [7, 12, 4][i])


def bloom(p, i, x, y):
    r = [0.38, 0.72, 0.94, 1, 0.94, 0.86][i]
    if i < 2:
        p.star(0, 0, round(0.6 * x), round(0.48 * y))
    if x <= 12:
        for j in range(6):
            a = 60 * j + 12 * i
            arc(p, "l" if j % 2 else "a", round(r * x), round(r * y), a, a + max(1, 26 - 5 * i))
        return
    for j in range(6):
        a = 60 * j + 12 * i
        u, v = point(r * x, r * y, a)
        k, l = point(r * x, r * y, a + max(0, 56 - 13 * i))
        if i < 4:
            p.line("b", (u, v + 1), (k, l + 1))
            p.line("m" if j % 2 else "a", (u, v), (k, l))
            q, t = point(x * r * 0.69, y * r * 0.63, a + 14)
            p.line("l", (q, t), (u, v))
        fleck(p, u, v, max(0, (2 if x > 14 else 1) - i // 2), "l" if j % 2 else "a")
    if i == 1:
        arc(p, "w", x // 3, y // 3, 140, 310)


make(
    "spell_chaos_bolts",
    "Chaos Bolts",
    9542,
    "232044 493475 38d68e aaff58 f7ffe1 c986ff ffebff",
    head,
    [
        ["aa...m....", "..amllm...", "..mwddwwwl", "..amllm...", "aa...m...."],
        [".aa.......", "aa.mmllm..", "..mwdwwwwl", "aa.mmllm..", ".aa......."],
    ],
    fragment,
    charge,
    bloom,
    [[0, 38, 22, 7], [2, -31, -21, 7]],
    [(2, 1, 0, 2), (-1, -1, 2, 2)],
    trail=1.36,
)
