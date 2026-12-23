"""Example Workshop script. Output only a preview unless explicitly applied."""
import json
import subprocess
import sys


def cli(*args, payload=None):
    result = subprocess.run(
        ["spellsource", *args], text=True, capture_output=True,
        input=json.dumps(payload) if payload is not None else None,
    )
    if result.returncode:
        raise SystemExit(result.stdout or result.stderr)
    return json.loads(result.stdout)


snapshot = cli("cards", "list")
changes = []
for key, entry in snapshot["cards"].items():
    desc = entry["cardDesc"]
    if desc.get("type") == "MINION" and desc.get("baseManaCost") == 3:
        changes.append({"cardKey": key, "cardDesc": {**desc, "baseManaCost": 2}})

if changes and sys.argv[1:] == ["--apply"]:
    print(json.dumps(cli("cards", "apply", payload={
        "base": snapshot["base"], "summary": "Reduce three-cost minions to two mana", "cards": changes,
    })))
else:
    print(json.dumps({"base": snapshot["base"], "preview": len(changes)}))
