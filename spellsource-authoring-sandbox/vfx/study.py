"""Edit the plan, the cels, or tune() below, then rerun this file from any directory."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess


def tune(spec):
    # Make repeatable hierarchy edits here, after importing your .aseprite and .luau files.
    # Example: find a named emitter in spec["root"]["children"] and shorten its lifetime.
    return spec


def run(*args, lint=False):
    result = subprocess.run(["spellsource-vfx", *args], text=True, stdout=subprocess.PIPE)
    if result.returncode and not (lint and result.returncode == 1):
        raise SystemExit(result.stdout or "See spellsource-vfx diagnostics above.")
    return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Skip Unity while editing source.")
    parser.add_argument("--compare", action="store_true", help="Include the unmodified control in the HTML review.")
    parser.add_argument("--target", help="Override the preview actor without changing the artwork.")
    parser.add_argument("--probe-target-card-id", help="Extra Luau branch probe. Independent of the preview actor.")
    args = parser.parse_args()
    os.chdir(Path(__file__).resolve().parent)
    settings = json.loads(Path("study.json").read_text())
    card, category = settings["cardKey"], settings["effectCategory"]
    target = args.target or settings["target"]
    probe = ["--spell-card-id", card]
    if args.probe_target_card_id:
        probe.extend(["--probe-target-card-id", args.probe_target_card_id])
    spec = run("build", "--name", card, "--category", category, *settings["build"],
               "--use-cels", "cels", *settings["script"])
    effect = Path("effect.json")
    effect.write_text(json.dumps(tune(spec), indent=2) + "\n")
    validation = run("validate", effect, *probe, "--proof", "cels.png")["luauValidation"]
    Path("coverage.json").write_text(json.dumps(validation, indent=2))
    print(json.dumps({"coverage": {p["name"]: {k: v for k, v in p["coverage"].items() if k != "hits"}
                                   if p["coverage"] else None for p in validation["programs"]}}))
    metrics = []
    if not args.check:
        result = run("render", effect, "--spell-card-id", card, "--category", category, "--target", target,
                     "--out-dir", "review", "--frames", "12", "--review", "--json",
                     *(["--compare", "control.json"] if args.compare else []))
        metrics = ["--metrics", result["metricsPath"]]
        print(json.dumps({"filmstrip": str(Path(result["filmstripPath"]).resolve()),
                          **{k: result["metrics"].get(k) for k in
                             ("playback", "motionFps", "celFps", "contacts", "peakOpaqueActorPct",
                              "afterEndOccupiedPixels", "warnings")}}))
    report = run("lint", effect, *probe, *metrics, lint=True)
    Path("lint.json").write_text(json.dumps(report, indent=2))
    if not report["ok"]:
        print(json.dumps({"issues": report["issues"]}))
        raise SystemExit(1)
    print(json.dumps({"cardKey": card, "effectCategory": category, "target": target,
                      "hierarchyPath": str(effect.resolve()), "hierarchySha256": hashlib.sha256(effect.read_bytes()).hexdigest(),
                      **({"probeTargetCardId": args.probe_target_card_id} if args.probe_target_card_id else {}),
                      "validateOnly" if args.check else "previewOnly": True}))


if __name__ == "__main__":
    main()
