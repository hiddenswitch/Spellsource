import { setTimeout as delay } from "node:timers/promises";
import {
  isTransientNetworkError,
  SEARCH_OFFLINE_MESSAGE,
  sanitizeWorkshopToolError,
} from "../../lib/authoring-error-display";
import { getServerConfig } from "../config";
import sandboxRuntime from "./sandbox-runtime.json";

// A cold index download and the first embedding can take longer than 30 seconds.
// Share one budget across both requests so an interrupted lookup cannot restart the clock.
const SOURCE_DEADLINE_MS = 90_000;

export class SearchOffline extends Error {
  constructor(message = SEARCH_OFFLINE_MESSAGE) {
    super(message);
    this.name = "SearchOffline";
  }
}

function isTransientSourceError(error: unknown, callerSignal?: AbortSignal): boolean {
  return isTransientNetworkError(error, {
    callerSignal,
    includeDnsAndHostErrors: true,
  });
}

async function fetchSource(url: URL, signal: AbortSignal, callerSignal?: AbortSignal) {
  const request = () => fetch(url, { signal, redirect: "error", cache: "no-store" });
  signal.throwIfAborted();
  try {
    const response = await request();
    if (![502, 503, 504].includes(response.status)) return response;
    await response.body?.cancel();
  } catch (error) {
    if (signal.aborted || !isTransientSourceError(error, callerSignal)) throw error;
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
  const { engineSource } = getServerConfig().authoring;
  const commit = revision ?? (engineSource.commit || sandboxRuntime.sourceRevision);
  const url = new URL("/api/authoring/source/" + operation, engineSource.url);
  url.search = new URLSearchParams({ ...params, commit }).toString();
  const deadline = AbortSignal.timeout(SOURCE_DEADLINE_MS);
  const signal = abortSignal ? AbortSignal.any([abortSignal, deadline]) : deadline;
  try {
    const response = await fetchSource(url, signal, abortSignal);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Engine source ${operation} failed (HTTP ${response.status}) at ${commit}`);
    }
    const result = await response.json();
    const exactCommit = commit === "develop" ? result[0]?.commit : commit;
    return {
      summaryText: exactCommit ? `Engine source at ${exactCommit}` : "No matching source",
      structured: { commit: exactCommit ?? null, result },
    };
  } catch (error) {
    abortSignal?.throwIfAborted();
    if (deadline.aborted) {
      throw new Error(
        `Engine source ${operation} timed out at ${commit}. Try again once the index is ready.`
      );
    }
    if (error instanceof SearchOffline) throw error;
    if (isTransientSourceError(error, abortSignal)) throw new SearchOffline();
    throw sanitizeWorkshopToolError(
      error,
      operation === "search" ? "search_spellsource" : "read_spellsource_source"
    );
  }
}
