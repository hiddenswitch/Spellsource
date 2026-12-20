export interface BoundedSubprocessPythonOptions {
  timeoutSeconds: number;
  indent?: string;
  childVar?: string;
  timedOutVar?: string;
}

/**
 * Shared Python process-group wait + unconditional `SIGKILL` cleanup block used by
 * in-sandbox Gradle and Python runners.
 */
export function buildBoundedSubprocessPythonScript(
  options: BoundedSubprocessPythonOptions
): string {
  const pad = options.indent ?? "    ";
  const child = options.childVar ?? "child";
  const timedOut = options.timedOutVar ?? "timed_out";
  return [
    `${pad}${timedOut} = False`,
    `${pad}try:`,
    `${pad}    ${child}.wait(timeout=${options.timeoutSeconds})`,
    `${pad}except subprocess.TimeoutExpired:`,
    `${pad}    ${timedOut} = True`,
    `${pad}finally:`,
    `${pad}    try: os.killpg(${child}.pid, signal.SIGKILL)`,
    `${pad}    except ProcessLookupError: pass`,
    `${pad}    ${child}.wait()`,
  ].join("\n");
}
