import { z } from "zod";

export const workspacePythonInput = z.object({code: z.string().min(1).max(32768)});
export const workspacePythonDescription = "Run a short Python data-processing step in the signed-in designer's isolated coding workspace. Read design files under /workspace/uploads and the public engine under /workspace/spellsource when mounted. Write reusable files under /workspace/artifacts. Print a small result or paths for subsequent calls.";

// The wrapper runs inside the tenant pod. Only the wrapper emits the JSON-line RPC response.
export const workspacePythonRunner = `
import json, os, resource, signal, subprocess, sys, tempfile
code = json.loads(sys.stdin.readline())["code"]
def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (12, 14))
    resource.setrlimit(resource.RLIMIT_FSIZE, (32 << 20, 32 << 20))
with tempfile.TemporaryFile() as output:
    child = subprocess.Popen([sys.executable, "-I", "-c", code], cwd="/workspace",
        env={"PATH": os.defpath + ":/workspace/.gradle/workspace-tools/bin", "HOME": "/tmp", "TMPDIR": "/tmp"},
        stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
        start_new_session=True, preexec_fn=limits)
    timed_out = False
    try:
        child.wait(timeout=15)
    except subprocess.TimeoutExpired:
        timed_out = True
    finally:
        try: os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError: pass
        child.wait()
    output.seek(0)
    data = output.read(16385)
    print(json.dumps({"exitCode": child.returncode, "timedOut": timed_out,
        "output": data[:16384].decode("utf-8", "replace"), "truncated": len(data) > 16384}))
`;
