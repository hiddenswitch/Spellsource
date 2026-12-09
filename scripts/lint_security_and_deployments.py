#!/usr/bin/env python3
"""AppMana-modeled security, Flyway RLS, sandbox namespace, and domain cutover linter."""

from __future__ import annotations

import argparse
import pathlib
import re
import sys

MIGRATION_NAME_RE = re.compile(r"^V(\d+(?:_\d+)*)__(.+)\.sql$")
AUTHORING_CREATE_TABLE_RE = re.compile(
    r"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:spellsource\.)?authoring_\w+",
    re.IGNORECASE,
)
SECRET_TOKEN_RE = re.compile(r"\bsk-(?:proj|svcacct|live)-[A-Za-z0-9_-]{20,}\b")


def lint_repo(repo_root: pathlib.Path) -> list[str]:
    errors: list[str] = []

    # 1. Flyway migration monotonic version uniqueness & authoring RLS enforcement
    migrations_dir = repo_root / "spellsource-server" / "src" / "main" / "resources" / "db" / "migration"
    if migrations_dir.is_dir():
        seen_versions: dict[str, str] = {}
        for sql_file in sorted(migrations_dir.glob("V*.sql")):
            m = MIGRATION_NAME_RE.match(sql_file.name)
            if not m:
                errors.append(f"Invalid Flyway migration filename: {sql_file.name}")
                continue
            ver = m.group(1)
            if ver in seen_versions:
                errors.append(
                    f"Duplicate Flyway migration version V{ver}: {seen_versions[ver]} and {sql_file.name}"
                )
            seen_versions[ver] = sql_file.name

            text = sql_file.read_text(encoding="utf-8", errors="replace")
            if AUTHORING_CREATE_TABLE_RE.search(text):
                upper = text.upper()
                if "ENABLE ROW LEVEL SECURITY" not in upper or "FORCE ROW LEVEL SECURITY" not in upper:
                    errors.append(
                        f"{sql_file.name}: authoring tenant tables must enforce both ENABLE and FORCE ROW LEVEL SECURITY"
                    )

    # 2. Static spellsource-users sandbox namespace invariant (no dynamic per-user K8s namespace creation)
    sandbox_client = repo_root / "spellsource-web" / "src" / "server" / "authoring" / "k8s-sandbox-client.ts"
    if sandbox_client.is_file():
        sc_text = sandbox_client.read_text(encoding="utf-8", errors="replace")
        if '"spellsource-users"' not in sc_text and "'spellsource-users'" not in sc_text:
            errors.append(
                "spellsource-web/src/server/authoring/k8s-sandbox-client.ts: default sandbox namespace must be 'spellsource-users'"
            )
        if "/api/v1/namespaces" in sc_text and "POST" in sc_text and "spellsource-user-" in sc_text:
            errors.append(
                "spellsource-web/src/server/authoring/k8s-sandbox-client.ts: forbidden dynamic per-user namespace creation"
            )

    # 3. Canonical spellsource.com domain & no leaked service-account keys in spellsource-web/src
    web_src = repo_root / "spellsource-web" / "src"
    if web_src.is_dir():
        for ts_file in sorted(web_src.rglob("*")):
            if not ts_file.is_file() or ts_file.suffix not in {".ts", ".tsx", ".js", ".mjs"}:
                continue
            rel = ts_file.relative_to(repo_root).as_posix()
            content = ts_file.read_text(encoding="utf-8", errors="replace")
            if SECRET_TOKEN_RE.search(content):
                errors.append(f"{rel}: hardcoded OpenAI/service-account secret key detected")
            if "/__tests__/" not in f"/{rel}" and "playspellsource.com" in content:
                errors.append(f"{rel}: legacy playspellsource.com reference found; canonical domain is spellsource.com")

    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Lint Spellsource security, Flyway RLS, and deployment invariants.")
    parser.add_argument("--repo-root", default=".", help="Path to Spellsource repository root")
    args = parser.parse_args(argv)
    repo_root = pathlib.Path(args.repo_root).resolve()
    violations = lint_repo(repo_root)
    if violations:
        for v in violations:
            print(f"[lint_security_and_deployments] ERROR: {v}", file=sys.stderr)
        return 1
    print(f"[lint_security_and_deployments] OK ({repo_root})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
