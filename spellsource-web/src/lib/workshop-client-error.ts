import { isUnityMemoryFailure, UNITY_MEMORY_MESSAGE } from "./authoring-error-display";
import { graphqlHost } from "./config";

export const clientFailureSources = ["unity.boot", "unity.runtime", "unity.context", "unity.bridge", "match.request", "workshop.action"] as const;
type Source = (typeof clientFailureSources)[number];

const REPORT_CLIENT_ERROR_MUTATION =
  "mutation ReportAuthoringClientError($input: ReportAuthoringClientErrorInput!) { reportAuthoringClientError(input: $input) }";

export function reportClientFailure(
  source: Source,
  cause: unknown,
  details: {
    buildId?: string;
    heapBytes?: number;
    traceparent?: string;
    canvas?: HTMLCanvasElement;
    action?: string;
  } = {}
) {
  if (typeof window === "undefined" || typeof fetch !== "function") return;
  const { canvas, traceparent, action, buildId } = details;
  const error = cause instanceof Error ? cause : new Error(String(cause));
  const message = redactClientDiagnostic(error.message).slice(0, 4096);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (traceparent) headers.traceparent = traceparent;
  const endpoint = `${graphqlHost.replace(/\/+$/, "")}/graphql`;
  // Never serialize a connection, page URL, request body, or arbitrary bridge payload.
  void fetch(endpoint, {
    method: "POST",
    keepalive: true,
    headers,
    referrerPolicy: "no-referrer",
    body: JSON.stringify({
      operationName: "ReportAuthoringClientError",
      query: REPORT_CLIENT_ERROR_MUTATION,
      variables: {
        input: {
          source,
          buildId: buildId ?? null,
          action: action ?? null,
          name: error.name.slice(0, 100),
          message,
          stack: redactClientDiagnostic(cause instanceof Error ? error.stack ?? "" : String(cause)).slice(0, 8192),
          width: canvas?.width ?? null,
          height: canvas?.height ?? null,
          dpr: window.devicePixelRatio ?? null,
          heapBytes: details.heapBytes ?? null,
        },
      },
    }),
  })?.catch(() => undefined);
}

export function unityFailureHandler(show: (message: string) => void, report: (source: Source, cause: unknown) => void) {
  let failed = false;
  // The loader can surface a single abort via banner, promise rejection and window.error.
  return (source: Source, cause: unknown) => {
    const text = cause instanceof Error ? cause.message : String(cause);
    if (failed || /^ResizeObserver loop (completed with undelivered notifications\.|limit exceeded)/.test(text)) return true;
    failed = true;
    show(isUnityMemoryFailure(text) ? UNITY_MEMORY_MESSAGE : source === "unity.boot" ? "The game could not load. Reload to try again." : "The game stopped. Reload to restore your session.");
    report(source, cause);
    return true;
  };
}

// HTTP failures are owned by the API span. Only report failures that originated
// in the browser here, never an error reconstructed from a response body.
export function actionFailure(cause: unknown, fallback: string) {
  if (cause instanceof TypeError || cause instanceof SyntaxError || cause instanceof RangeError) {
    reportClientFailure("workshop.action", cause, { action: fallback });
  }
  return fallback;
}

export function redactClientDiagnostic(value: string) {
  return value.replace(/((?:https?|wss?):\/\/[^\s?#]+)[?#][^\s]*/gi, "$1")
    .replace(/\bBearer\s+[^\s"',}]+/gi, "Bearer [REDACTED]")
    .replace(/\b(accessToken|playerKey|playerSecret|resumeToken|joinToken)["']?\s*[=:]\s*["']?[^\s&"',}]+/gi, "$1=[REDACTED]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[REDACTED]");
}

// Scope these overrides to a single Emscripten module. Leave the browser console intact.
export function unityDiagnostics(report: (message: string) => void, fatal: (message: string) => void) {
  const seen = new Set<string>();
  let nextWindow = 0;
  return {
    print: () => {},
    printErr: (raw: unknown) => {
      const message = redactClientDiagnostic(String(raw)).trim().slice(0,4096);
      // Emscripten writes the short reason before raising the abort with its stack.
      // Give the loader the rest of this turn to report the richer error first.
      if (/^OOM$/i.test(message)) {
        setTimeout(() => fatal(message), 0);
        return;
      }
      if (isUnityMemoryFailure(message) || /\babort\(|WebAssembly\.RuntimeError/i.test(message)) return fatal(message);
      if (!message || /^(?:PlatformGetStacktrace|GraphQL error:|@?https?:|wasm-function|\s*at |invoke_)/i.test(message)) return;
      const now = Date.now();
      if (now >= nextWindow) { seen.clear(); nextWindow = now + 60_000; }
      if (seen.size >= 6 || seen.has(message)) return;
      seen.add(message);
      report(message);
    },
  };
}
