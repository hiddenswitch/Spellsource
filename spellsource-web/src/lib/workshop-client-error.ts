import { isUnityMemoryFailure, UNITY_MEMORY_MESSAGE } from "./authoring-error-display";

export const clientFailureSources = ["unity.boot", "unity.runtime", "unity.context", "unity.bridge", "match.request", "workshop.action"] as const;
type Source = (typeof clientFailureSources)[number];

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
  const message = error.message.slice(0, 4096);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (traceparent) headers.traceparent = traceparent;
  // Never serialize a connection, page URL, request body, or arbitrary bridge payload.
  void fetch("/api/authoring/client-error", {
    method: "POST",
    keepalive: true,
    headers,
    referrerPolicy: "no-referrer",
    body: JSON.stringify({
      source, buildId, action, name: error.name.slice(0, 100), message,
      stack: (cause instanceof Error ? error.stack : String(cause))?.slice(0, 8192),
      width: canvas?.width, height: canvas?.height, dpr: window.devicePixelRatio, heapBytes: details.heapBytes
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
