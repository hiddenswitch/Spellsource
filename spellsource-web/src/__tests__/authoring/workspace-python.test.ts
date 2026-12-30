/** @jest-environment node */
import {execFileSync} from "node:child_process";
import os from "node:os";
import {workspacePythonRunner} from "../../server/authoring/workspace-python";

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
