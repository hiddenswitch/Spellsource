"""8th Heaven Formation. Four pairs of winged gold seals and an eight-point star."""

from spell_study import arc, fleck, make, point, stamp


def head(p, i):
    for s in (-1, 1):
        p.line("m", (-7, s * (4 - i)), (-1, s * 3), (4, 0))
        p.line("l", (-5, s * (4 - i)), (-1, s * 3), (2, s))
    p.shape("b", (-6, 0), (-1, 4), (7, 0), (-1, -4))
    p.shape("a", (-5, 0), (0, 3), (7, 0), (0, -3))
    p.shape("d", (-3, 0), (0, 2), (4, 0), (0, -2))
    p.star(1 + i, 0, 4, 2, "t", "w")


def fragment(p, i):
    stamp(p, [[".t.", "ama", ".a."], [".t", "a."], [".a", "m."], ["b"]][i])


def charge(p, i):
    for j in range(8):
        a = j * 45 + i * 10
        r = (8, 12, 15, 10, 6)[i]
        u, v = point(r, r, a)
        p.line("a", point(r - 3, r - 3, a), (u, v))
        fleck(p, u, v, 1 if i < 3 else 0)
    if i < 3:
        arc(p, "m", r - 2, r - 2, 0, 360)
        p.star(0, 0, 5, 7)


def bloom(p, i, x, y):
    # Alternate long needles and short facets. The inner end is cut away first.
    r = (0.39, 0.72, 0.98, 1, 0.96, 0.91)[i]
    hole = (0, 0.31, 0.62, 0.78, 0.93, 0.9)[i]
    if i < 2:
        p.star(0, 0, x // 2, y // 2)
    for j in range(8):
        a = 45 * j
        tip = point(x * r, y * r, a)
        tail = point(x * hole, y * hole, a)
        if i < 4 and x > 12:
            mid = (hole + r) * 0.5
            left = point(x * mid, y * mid, a + 9)
            right = point(x * mid, y * mid, a - 9)
            p.shape("a" if j % 2 else "m", tail, left, tip, right)
            p.line("w" if j % 2 else "l", tail, tip)
            arc(p, "m", round(0.87 * x * r), round(0.87 * y * r), a + 8, a + 37 - i * 7)
        if i < 5 or not j % 2:
            fleck(p, *tip, 1 if i == 2 and x >= 14 else 0, "t")


# The split-damage version, on one review actor. For a real list of occurrences
# the planner allocates a single seal per entry in the order supplied by the game.
lanes = [[2 * k, sign * r, sign * (r - 8), 8] for k, r in enumerate((43, 34, 25, 17)) for sign in (1, -1)]
make(
    "spell_8th_heaven_formation",
    "8th Heaven Formation",
    7104,
    "231b4f 3c469d 7d84ed 94e6ff fffbe0 ffb940 ffea85",
    head,
    [
        [".l..a...", "..attta.", "at.dwwwt", "..attta.", ".l..a..."],
        ["...a....", ".lattt..", "tt.dmwwt", ".lattt..", "...a...."],
    ],
    fragment,
    charge,
    bloom,
    lanes,
    [(0, -2, 0, 3), (0, 1, 2, 2)],
    release=1,
    speed=38,
    gravity=0.15,
    trail=0.94,
)
