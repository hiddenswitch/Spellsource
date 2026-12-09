import subprocess
import sys
import tempfile
import unittest
import pathlib

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import lint_security_and_deployments  # noqa: E402


class CustomRegressionLintersTest(unittest.TestCase):
    def test_security_linter_catches_duplicate_flyway_missing_rls_and_secret_leak(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            mig = root / "spellsource-server/src/main/resources/db/migration"
            mig.mkdir(parents=True)
            (mig / "V40__first.sql").write_text("CREATE TABLE authoring_foo (id uuid);", encoding="utf-8")
            (mig / "V40__dup.sql").write_text("SELECT 1;", encoding="utf-8")

            web_src = root / "spellsource-web/src/server/authoring"
            web_src.mkdir(parents=True)
            (web_src / "k8s-sandbox-client.ts").write_text("export const NS = 'wrong-ns';", encoding="utf-8")
            leak_key = "sk-svcacct-" + ("A" * 28)
            (web_src / "leak.ts").write_text(f"export const K = '{leak_key}';", encoding="utf-8")

            errors = lint_security_and_deployments.lint_repo(root)
            joined = "\n".join(errors)
            self.assertIn("Duplicate Flyway migration version V40", joined)
            self.assertIn("FORCE ROW LEVEL SECURITY", joined)
            self.assertIn("spellsource-users", joined)
            self.assertIn("secret key detected", joined)

    def test_web_invariants_linter_catches_504_prompt_interpolation_and_reinvented_webgl_canvas(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            web = pathlib.Path(tmp)
            (web / "src/pages/api").mkdir(parents=True)
            (web / "src/server/authoring/core").mkdir(parents=True)
            (web / "src/components/other").mkdir(parents=True)
            (web / "src/pages/api/bad504.ts").write_text(
                "export default async function handler(req, res) { const ok = true; if (!ok) return; }",
                encoding="utf-8",
            )
            (web / "src/server/authoring/core/prompt-context.ts").write_text(
                "export const AUTHORING_SYSTEM_PROMPT = `Dynamic timestamp ${Date.now()}`;",
                encoding="utf-8",
            )
            (web / "src/components/other/ReinventedWebgl.tsx").write_text(
                "export function Bad() { return window.createUnityInstance; }",
                encoding="utf-8",
            )
            proc = subprocess.run(
                [
                    "node",
                    str(REPO_ROOT / "spellsource-web/scripts/check-authoring-invariants.mjs"),
                    str(web),
                ],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn("bad504.ts", proc.stderr)
            self.assertIn("AUTHORING_SYSTEM_PROMPT", proc.stderr)
            self.assertIn("ReinventedWebgl.tsx", proc.stderr)


if __name__ == "__main__":
    unittest.main()
