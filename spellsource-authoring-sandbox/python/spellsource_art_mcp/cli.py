"""Single-shot JSON-Lines CLI bridge for pods/exec calls into spellsource_art_mcp.

Reads one JSON line `{"tool": "<tool_name>", "arguments": {...}}` from stdin,
dispatches directly to `TOOL_HANDLERS`, writes one JSON line response to stdout,
and exits 0 (or writes `{"ok": false, "error": "..."}` on error).
"""

from __future__ import annotations

import inspect
import json
import sys

from .server import TOOL_HANDLERS


def _filter_kwargs(fn, kwargs: dict) -> dict:
    if "workspace_root" in kwargs:
        raise ValueError("External callers must not override workspace_root")
    sig = inspect.signature(fn)
    if any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()):
        return {k: v for k, v in kwargs.items() if k != "workspace_root"}
    allowed = set(sig.parameters.keys()) - {"workspace_root"}
    return {k: v for k, v in kwargs.items() if k in allowed}


def main() -> int:
    raw = sys.stdin.readline().strip()
    if not raw:
        sys.stdout.write(json.dumps({"ok": False, "error": "Empty stdin payload"}) + "\n")
        sys.stdout.flush()
        return 1
    try:
        req = json.loads(raw)
        tool_name = str(req.get("tool") or req.get("name") or "")
        arguments = req.get("arguments") or {}
        handler = TOOL_HANDLERS.get(tool_name)
        if handler is None:
            sys.stdout.write(json.dumps({"ok": False, "error": f"Unknown tool: {tool_name!r}"}) + "\n")
            sys.stdout.flush()
            return 1
        result = handler(**_filter_kwargs(handler, arguments))
        try:
            sys.stdout.write(json.dumps(result) + "\n")
            sys.stdout.flush()
        except BrokenPipeError:
            return 0
        return 0
    except BrokenPipeError:
        return 0
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}) + "\n")
        sys.stdout.flush()
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
