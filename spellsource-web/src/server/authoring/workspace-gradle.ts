import { z } from "zod";

export const workspaceGradleInput = z.object({
  tasks: z.array(z.string().max(180).regex(/^:?(?:[a-zA-Z0-9_.-]+:)*[a-zA-Z][a-zA-Z0-9_]*$/)).min(1).max(8),
  testFilter: z.string().max(250).regex(/^[a-zA-Z0-9_.$*]+$/).optional(),
});
export const workspaceGradleDescription = "Run Gradle tasks offline in the designer's writable Spellsource Java checkout at /workspace/java-project. The first run prepares it from /workspace/spellsource. Use project-qualified task paths and optionally a test class or method filter. The build log is saved in /workspace/artifacts.";

// This program runs only in the tenant's Kubernetes worker. Keep the build output off the exec websocket.
export const workspaceGradleRunner = `
import collections, json, os, pathlib, signal, subprocess, sys, threading, uuid
request = json.loads(sys.stdin.readline())
home = "/workspace/.gradle"
source = "/opt/spellsource-java"
logs = pathlib.Path("/workspace/artifacts/gradle")
logs.mkdir(exist_ok=True)
log = logs / (str(uuid.uuid4()) + ".log")
env = dict(os.environ, GRADLE_USER_HOME=home, GRADLE_RO_DEP_CACHE=source + "/gradle-ro")
command = ["sh", "-ec", 'sh /opt/spellsource-java/prepare-workspace.sh /workspace/java-project /workspace/.gradle && cd /workspace/java-project && exec sh ./gradlew --offline --no-daemon --max-workers=2 --console=plain "$@"', "gradle", *request["tasks"]]
if request.get("testFilter"):
    command.extend(["--tests", request["testFilter"]])
with log.open("xb") as output:
    child = subprocess.Popen(command, env=env, cwd="/workspace", stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
    tail = collections.deque(maxlen=4)
    logged = 0
    def drain():
        global logged
        for chunk in iter(lambda: child.stdout.read(4096), b""):
            tail.append(chunk)
            if logged < 8 * 1024 * 1024:
                output.write(chunk)
            logged += len(chunk)
    reader = threading.Thread(target=drain, daemon=True)
    reader.start()
    timed_out = False
    try:
        child.wait(timeout=240)
    except subprocess.TimeoutExpired:
        timed_out = True
    finally:
        try: os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError: pass
        child.wait()
    reader.join(timeout=4)
    summary = b"".join(tail)
    if logged > 8 * 1024 * 1024:
        output.write(b"\\n[Log truncated. Final output follows.]\\n" + summary)
    print(json.dumps({"exitCode":child.returncode, "timedOut":timed_out,
        "output":summary.decode("utf-8","replace"), "logPath":str(log),
        "truncated":logged > len(summary)}))
`;
