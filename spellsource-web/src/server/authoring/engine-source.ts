import { setTimeout as delay } from "node:timers/promises";
import sandboxRuntime from "./sandbox-runtime.json";

// A cold index download and the first embedding can take longer than 30 seconds.
// Share one budget across both requests so an interrupted lookup cannot restart the clock.
const SOURCE_DEADLINE_MS = 90_000;

function transientConnectionError(error: unknown): boolean {
  const code = (error as { cause?: { code?: string } } | null)?.cause?.code;
  return code === "ECONNRESET" || code === "UND_ERR_SOCKET" || code === "UND_ERR_CONNECT_TIMEOUT";
}

async function fetchSource(url: URL, signal: AbortSignal) {
  const request = () => fetch(url, { signal, redirect: "error", cache: "no-store" });
  signal.throwIfAborted();
  try {
    const response = await request();
    if (![502, 503, 504].includes(response.status)) return response;
    await response.body?.cancel();
  } catch (error) {
    if (!transientConnectionError(error)) throw error;
  }
  await delay(500, undefined, { signal });
  return request();
}

export async function queryEngineSource(
  operation: "read" | "search",
  params: Record<string, string>,
  revision?: string,
  abortSignal?: AbortSignal
) {
  const commit = revision ?? (process.env.AUTHORING_ENGINE_COMMIT || sandboxRuntime.sourceRevision);
  const origin = process.env.AUTHORING_SOURCE_URL || "http://spellsource-authoring-source.appmana.svc.cluster.local:8080";
  const url = new URL("/api/authoring/source/" + operation, origin);
  url.search = new URLSearchParams({ ...params, commit }).toString();
  const deadline = AbortSignal.timeout(SOURCE_DEADLINE_MS);
  const signal = abortSignal ? AbortSignal.any([abortSignal, deadline]) : deadline;
  try {
    const response = await fetchSource(url, signal);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Engine source ${operation} failed (HTTP ${response.status}) at ${commit}`);
    }
    const result = await response.json();
    const exactCommit = commit === "develop" ? result[0]?.commit : commit;
    return { summaryText: exactCommit ? `Engine source at ${exactCommit}` : "No matching source", structured: { commit: exactCommit ?? null, result } };
  } catch (error) {
    abortSignal?.throwIfAborted();
    if (deadline.aborted) throw new Error(`Engine source ${operation} timed out at ${commit}. Try again once the index is ready.`);
    throw error;
  }
}
