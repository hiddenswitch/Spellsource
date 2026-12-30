"""Inspect effect-only Unity measurements, keeping simultaneous flights distinct from the hit."""


def assess_splash(capture, lint):
    """Grade a single recipient review. Keep raw Unity warnings and the whole-lane footprint."""
    m = capture["metrics"]
    cues = m["cues"]
    frames = capture["frames"]
    arrivals = [e["ms"] for e in cues if e["kind"] == "Contact" and e["delivered"]]
    flights = [e for e in cues if e["kind"] == "Flight" and e["delivered"]]
    if len(arrivals) != 1 or not flights or not frames:
        return {"ok": False, "issues": ["Expected one reviewed recipient, a flight and a contact."]}
    arrival = arrivals[0]
    peak = max(frames, key=lambda f: f["effectToActorSizeRatio"])
    hits = [f for f in frames if f["ms"] >= arrival]
    if not hits:
        return {"ok": False, "issues": ["Missing post-contact frames."]}
    # In Unity the impact footprint excludes moving heads and wakes. Earlier
    # frames can enclose several simultaneously visible missiles in one box.
    ratio = max(f["effectToActorSizeRatio"] for f in hits)
    two_ticks = round((round(arrival * 12 / 1000) + 2) * 1000 / 12)
    after = max((f["opaqueActorPct"] for f in hits if f["ms"] >= two_ticks), default=0)
    cover = max(f["opaqueActorPct"] for f in hits)
    concurrent = sum(e["ms"] <= peak["ms"] < e["ms"] + round(e["ticks"] * 1000 / 12) for e in flights)
    spread = concurrent >= 2 and peak["phase"] == "flight" and peak["ms"] < arrival
    issues = [
        i["message"]
        for i in lint["issues"]
        if not (
            spread
            and i["kind"] == "footprint"
            and i["node"] == "Unity"
            and i["message"].startswith("oversized_effect.")
        )
    ]
    if not 0.45 <= ratio <= 1.50:
        issues.append("Redraw the splash for this target or adjust scatter speed and lifetime.")
    if cover > 45 or after > 35:
        issues.append("Open the centre, thin the debris or move decoration to the flanks.")
    if hits[-1]["targetOffsetPx"] != [0, 0] or m["afterEndOccupiedPixels"] != 0:
        issues.append("Restore the actor to its starting pixel and clear the last cel.")
    if m["contacts"] != 1 or not m["minHeadPixels"] or m["clippedFrames"]:
        issues.append("Check the contact, leading sprite and frame edges.")
    return {
        "ok": not issues,
        "issues": issues,
        "target": m["target"],
        "flights": len(flights),
        "contactMs": arrival,
        "actorPx": m["actorSizePx"],
        "impactToActor": ratio,
        "peakOpaquePct": cover,
        "afterTwoTicksPct": after,
        "peakDuringVolley": spread,
        "wholeCastToActor": m["effectToActorSizeRatio"],
        "unityWarnings": m["warnings"],
    }
