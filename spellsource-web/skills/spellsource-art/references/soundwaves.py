"""Soundwaves. Two coral wavefronts tap, recoil, then echo across the opposite side."""

from spell_study import arc, fleck, make, stamp


def head(p, i):
    for k in range(3):
        r = 5 + k * 3
        arc(p, "b", r, r, -70, 70, -3, 0)
        arc(p, "m" if k == 1 else "a", r, r, -66, 66, -4, 0)
        arc(p, "l" if k == 1 else "w", r, r, -42, 42, -5, 0)
    p.line("m", (-11, 0), (-8, 0), (-7, 3 + i), (-6, -3 - i), (-5, 0), (0, 0))
    fleck(p, -3, 0, 1)


def fragment(p, i):
    stamp(p, [["..la", "..l.", "..l.", "aww.", ".m.."], [".aa", ".w.", "ml."], [".l", "m."], ["a"]][i])


def charge(p, i):
    r = (3, 6, 10, 12, 14)[i]
    arc(p, "m", r, r, -80, 80)
    arc(p, "a", r + 2, r + 2, 100, 260)
    if i < 3:
        for k in range(-2, 3):
            h = round(8 / (abs(k) + 1)) + i
            p.line("w", (k * 2, -h), (k * 2, h))
    else:
        fleck(p, r, 1, 4 - i)


def bloom(p, i, x, y):
    if i < 2:
        p.line(
            "w", (-x, 0), (-x // 2, 0), (-x // 4, y // 3), (0, -y // 3), (x // 4, y // 4), (x // 2, 0), (x, 0)
        )
    for sign in (-1, 1):
        for j in range(1 if x < 14 else 3):
            r = (0.46, 0.72, 0.94, 1, 1, 1)[i] - 0.16 * j
            if r < 0.33 or (i + j > 5):
                continue
            a = 0 if sign == 1 else 180
            a += sign * 5 * (i - 2)
            sweep = 67 - i * 9 - j * 4
            q = max(1, round(x * r))
            v = max(1, round(y * r))
            arc(p, ("l", "m", "a")[j], q, v, a - sweep, a + sweep)
            if j == 0 and i < 4 and x > 12:
                arc(p, "w", q - 1, v, a - 17, a + 17)
        if 1 < i < 5:
            fleck(p, sign * round(0.65 * x), round(y * 0.62) * sign, 4 - i)


make(
    "spell_soundwaves",
    "Soundwaves",
    5472,
    "411f50 873575 f05782 ff9d92 fff9de 5fefeb 9ef7f7",
    head,
    [[".l.a..", "..l.a.", "m..w.a", "..l.a.", ".l.a.."], ["a..l..", ".a..l.", "..a..w", ".a..l.", "a..l.."]],
    fragment,
    charge,
    bloom,
    [[0, 7, -7, 6], [3, -7, 7, 6]],
    [(2, 0, 0, 2), (-2, 0, 1, 2), (1, 0, 3, 2)],
    gravity=-0.23,
    trail=1.25,
)
