import { z } from "zod";

export const workspaceGradleInput = z.object({
  tasks: z
    .array(
      z
        .string()
        .max(180)
        .regex(/^:?(?:[a-zA-Z0-9_.-]+:)*[a-zA-Z][a-zA-Z0-9_]*$/)
    )
    .min(1)
    .max(8),
  testFilter: z
    .string()
    .max(250)
    .regex(/^[a-zA-Z0-9_.$*]+$/)
    .optional(),
});

export interface WorkspaceGradleResult {
  available?: boolean;
  exitCode: number;
  timedOut: boolean;
  output: string;
  truncated: boolean;
  logPath: string;
}

export const workspaceGradleDescription =
  "Run Gradle tasks offline in the designer's writable Spellsource Java checkout at /workspace/java-project when the optional Java workspace volume is mounted. The first run prepares it from /workspace/spellsource. Use project-qualified task paths and optionally a test class or method filter. The build log is saved in /workspace/artifacts.";

export function buildWorkspaceGradleRunner(options?: {
  javaVolumeDir?: string;
  workspaceDir?: string;
}): string {
  const javaVolumeDir = JSON.stringify(options?.javaVolumeDir ?? "/opt/spellsource-java");
  const workspaceDir = JSON.stringify(options?.workspaceDir ?? "/workspace");
  // This program runs only in the tenant's Kubernetes worker. Keep the build output off the exec websocket.
  return `
import collections, json, os, pathlib, shlex, signal, subprocess, sys, threading, uuid
request = json.loads(sys.stdin.readline())
workspace = pathlib.Path(${workspaceDir})
source = pathlib.Path(${javaVolumeDir})
prepare_script = source / "prepare-workspace.sh"
if not prepare_script.is_file():
    print(json.dumps({
        "available": False,
        "exitCode": 1,
        "timedOut": False,
        "output": "Offline Java workspace volume (/opt/spellsource-java) is not mounted in this sandbox pod. Use compile_card_script or validate_and_test_cards for in-sandbox Java/Groovy compilation and tests.",
        "logPath": "",
        "truncated": False,
    }))
    raise SystemExit(0)
home = str(workspace / ".gradle")
project = str(workspace / "java-project")
logs = workspace / "artifacts" / "gradle"
logs.mkdir(parents=True, exist_ok=True)
log = logs / (str(uuid.uuid4()) + ".log")
env = dict(os.environ, GRADLE_USER_HOME=home, GRADLE_RO_DEP_CACHE=str(source / "gradle-ro"))
script = (
    "sh " + shlex.quote(str(prepare_script)) + " " + shlex.quote(project) + " " + shlex.quote(home)
    + " && cd " + shlex.quote(project)
    + ' && exec sh ./gradlew --offline --no-daemon --max-workers=2 --console=plain "$@"'
)
command = ["sh", "-ec", script, "gradle", *request["tasks"]]
if request.get("testFilter"):
    command.extend(["--tests", request["testFilter"]])
with log.open("xb") as output:
    child = subprocess.Popen(command, env=env, cwd=str(workspace), stdin=subprocess.DEVNULL,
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
    print(json.dumps({"available":True, "exitCode":child.returncode, "timedOut":timed_out,
        "output":summary.decode("utf-8","replace"), "logPath":str(log),
        "truncated":logged > len(summary)}))
`;
}

export const workspaceGradleRunner = buildWorkspaceGradleRunner();
