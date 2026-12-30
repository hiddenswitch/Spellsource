/** @jest-environment node */
import {execFileSync} from "node:child_process";
import os from "node:os";
import {workspacePythonCode, workspacePythonInput, workspacePythonRunner} from "../../server/authoring/workspace-python";

function run(code: string) {
  const runner = workspacePythonRunner.replace('cwd="/workspace"', "cwd=" + JSON.stringify(os.tmpdir()));
  return JSON.parse(execFileSync("python3", ["-I", "-c", runner], {
    input: JSON.stringify({code}) + "\n", encoding: "utf8",
    env: {...process.env, WORKER_SENTINEL: "must stay outside the child"},
  }));
}

test("Python keeps the workspace command order, isolation and limits when VFX is installed", () => {
  const result = run(`
import os, resource, shutil, sys
original = os.defpath + ":/workspace/.gradle/workspace-tools/bin"
assert os.environ["PATH"] == original + ":/opt/spellsource-vfx/bin"
for name in ["python3", "pip", "pip3", "java", "gradle"]:
    assert shutil.which(name) == shutil.which(name, path=original), name
assert "WORKER_SENTINEL" not in os.environ
assert sys.flags.isolated
assert resource.getrlimit(resource.RLIMIT_CPU) == (12, 14)
assert resource.getrlimit(resource.RLIMIT_FSIZE) == (32 << 20, 32 << 20)
print(sum([1, 2, 3]))
`);
  expect(result).toEqual({exitCode:0, output:"6\n", truncated:false, timedOut:false});
  const long = run('print("x" * 20000)');
  expect(long.truncated).toBe(true);
  expect(long.output).toHaveLength(16384);
});

test("ordinary workspace calls receive no VFX code or environment changes", () => {
  const code = "assert 'write_vfx_study' not in globals()";
  expect(workspacePythonCode({code})).toBe(code);
  expect(run(code).exitCode).toBe(0);
  expect(workspacePythonInput.safeParse({code, vfxStudy: "../another-file"}).success).toBe(false);
  expect(() => workspacePythonCode({code: "x".repeat(32000), vfxStudy: "briarheart"})).toThrow("shorter call");
});

test.each([
  ["jade-benediction", "Jade Benediction"],
  ["sunstone-cleave", "Sunstone Cleave"],
  ["glacier-chisel", "Glacier Chisel"],
  ["briarheart", "Briarheart"],
])("only the requested %s source enters a new study folder", (vfxStudy, title) => {
  const request = workspacePythonInput.parse({vfxStudy, code: `
from pathlib import Path
from tempfile import TemporaryDirectory
with TemporaryDirectory() as tmp:
    folder = Path(tmp) / "study"
    script = write_vfx_study(folder)
    assert script == folder / "study.py"
    assert sorted(f.name for f in folder.iterdir()) == ["layered_casts.py", "study.py"]
    for path in folder.iterdir():
        compile(path.read_text(), str(path), "exec")
    assert "${title}" in script.read_text()
    script.write_text("artist edits")
    try:
        write_vfx_study(folder)
        raise AssertionError("An existing folder was reused")
    except FileExistsError:
        assert script.read_text() == "artist edits"
`});
  const code = workspacePythonCode(request);
  expect(workspacePythonInput.parse({code}).code).toBe(code);
  expect(run(code)).toEqual({exitCode: 0, output: "", truncated: false, timedOut: false});
});
