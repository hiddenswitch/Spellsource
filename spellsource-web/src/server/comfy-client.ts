import { context as otelContext, trace as otelTrace } from "@opentelemetry/api";
import { suppressTracing } from "@opentelemetry/core";
import { comfyHeaders } from "./comfy-identity";
import { getServerConfig } from "./config";
import { injectActiveTraceHeaders, isNativeFetchInstrumented } from "./telemetry/tracing";
import type { ArtProgress } from "../lib/authoring-chat-stream";
import { isTransientNetworkError } from "../lib/authoring-error-display";
import type { ComfyCatalogue, ComfyGraph } from "../lib/comfy-graph";

// A cold worker can spend over 30 minutes queued and loading model weights.
// Bound the whole Workshop job separately from each status request.
export const WORKSHOP_ART_TIMEOUT_MS = 90 * 60_000;
const REQUEST_MS = 30_000;
const POLL_MS = 1_500;
const PROGRESS_MS = 1_000;
const CATALOGUE_REQUEST_MS = 15_000;
const CATALOGUE_MS = 5 * 60_000;

/** Who a request is for, and how to follow or stop it. */
export interface ComfyRequestOptions {
  accessToken?: string;
  signal?: AbortSignal;
  onProgress?: (progress: ArtProgress) => void;
}

export type ComfyOutputs = Record<string, { images?: { filename: string; subfolder?: string }[]; text?: unknown }>;

/** ComfyUI refused the graph. The message names the nodes and inputs at fault. */
export class ComfyRejection extends Error {}

interface NodeErrors { [node: string]: { class_type?: string; errors?: { message?: string; details?: string }[] } }

function rejection(body: { node_errors?: NodeErrors; extra_info?: { node_errors?: NodeErrors } }): string {
  const errors = Object.entries(body.node_errors ?? body.extra_info?.node_errors ?? {});
  const lines = errors.flatMap(([id, node]) => (node.errors ?? []).map(error =>
    `${id} (${node.class_type}): ${error.message}${error.details ? ": " + error.details : ""}`.slice(0, 600)));
  return lines.length ? lines.slice(0, 12).join("\n") : "ComfyUI rejected the workflow.";
}

function preAcceptFailure(error: unknown): boolean {
  return isTransientNetworkError(error, { preAcceptOnly: true });
}

function transientReadFailure(error: unknown, callerSignal?: AbortSignal): boolean {
  return isTransientNetworkError(error, { callerSignal });
}

export class ArtOffline extends Error {
  constructor() { super("Workshop couldn't connect to the art service. Please try again shortly."); }
}

// /health checks the upstream ComfyUI frontend too. Wait for readiness without
// submitting graphs, fetching private outputs or holding a stale credential.
async function waitForGateway(signal?: AbortSignal) {
  return otelContext.with(suppressTracing(otelContext.active()), async () => {
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      await pause(5_000, signal);
      try {
        const probe = AbortSignal.timeout(4_000);
        const response = await fetch(getServerConfig().comfy.url + "/health", {
          redirect: "error", cache: "no-store", signal: signal ? AbortSignal.any([signal, probe]) : probe,
        });
        await response.body?.cancel();
        if (response.ok) return;
      } catch {
        signal?.throwIfAborted();
      }
    }
    throw new ArtOffline();
  });
}

// For POST, only retry failures confirmed before upstream accepted the graph
// (connect timeout, ECONNREFUSED, or explicit 503 starting). Idempotent reads
// also recover from socket resets, request timeouts and 502/503/504 gateways.
async function artRequest(path: string, options: ComfyRequestOptions, init: RequestInit = {}) {
  const method = (init.method ?? "GET").toUpperCase();
  const isPost = method === "POST";
  const maxRetries = isPost ? 2 : 3;
  for (let attempt = 0; ; attempt++) {
    options.signal?.throwIfAborted();
    const headers: Record<string, string> = {
      ...(init.headers as Record<string, string> | undefined),
      ...(await comfyHeaders(options.accessToken)),
    };
    if (!isNativeFetchInstrumented()) {
      injectActiveTraceHeaders(headers);
    }
    try {
      const isCataloguePath = path === "/object_info" || path.startsWith("/object_info?");
      const signal = AbortSignal.timeout(isCataloguePath ? CATALOGUE_REQUEST_MS : REQUEST_MS);
      const response = await fetch(getServerConfig().comfy.url + path, {
        ...init, headers, redirect: "error", signal: options.signal ? AbortSignal.any([options.signal, signal]) : signal,
      });
      const retryableStatus = isPost ? response.status === 503 : [502, 503, 504].includes(response.status);
      if (!retryableStatus) return response;
      await response.body?.cancel();
      if (attempt >= maxRetries) throw new ArtOffline();
      console.warn(`Workshop art service returned HTTP ${response.status}, waiting for gateway readiness`, method);
      options.onProgress?.({ stage: "waiting" });
      await waitForGateway(options.signal);
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof ArtOffline) throw error;
      const retryable = isPost ? preAcceptFailure(error) : transientReadFailure(error, options.signal);
      if (!retryable) throw error;
      if (attempt >= maxRetries) throw new ArtOffline();
      console.warn("Workshop art request interrupted transiently, waiting for gateway readiness", method);
      options.onProgress?.({stage: "waiting"});
      await waitForGateway(options.signal);
    }
  }
}

export async function submitComfyGraph(graph: ComfyGraph, options: ComfyRequestOptions = {}): Promise<string> {
  const response = await artRequest("/api/v1/prompts", options, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Prefer: "respond-async" },
    body: JSON.stringify(graph),
  });
  if (response.status === 400) throw new ComfyRejection(rejection(await response.json().catch(() => ({}))));
  if (response.status !== 202) throw new Error(`ComfyUI rejected the workflow (HTTP ${response.status})`);
  const id: unknown = (await response.json()).prompt_id;
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Invalid ComfyUI prompt ID");
  otelTrace.getActiveSpan()?.setAttribute("comfy.prompt_id", id);
  options.onProgress?.({ stage: "waiting", promptId: id });
  return id;
}

/** Best-effort upstream GPU prompt cancellation, independent of any already-aborted caller signal. */
export async function cancelComfyPrompt(
  id: string,
  options: Pick<ComfyRequestOptions, "accessToken"> = {}
): Promise<boolean> {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return false;
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(await comfyHeaders(options.accessToken)),
    };
    if (!isNativeFetchInstrumented()) {
      injectActiveTraceHeaders(headers);
    }
    const response = await fetch(`${getServerConfig().comfy.url}/api/v1/prompts/${id}`, {
      method: "DELETE",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

/** The outputs of a finished graph, or undefined while it waits or runs. */
export async function readComfyOutputs(id: string, options: ComfyRequestOptions = {}): Promise<ComfyOutputs | undefined> {
  return otelContext.with(suppressTracing(otelContext.active()), async () => {
    const response = await artRequest(`/api/v1/prompts/${id}`, options);
    if (response.status === 204) return undefined;
    if (response.status === 404) throw new ComfyRejection("Art request expired");
    if (response.status === 500) throw new ComfyRejection("ComfyUI could not render this request");
    if (!response.ok) throw new Error(`Art status service returned ${response.status}`);
    return response.json();
  });
}

export async function withComfyPromptAbortCancel<T>(
  id: string,
  options: Pick<ComfyRequestOptions, "accessToken" | "signal">,
  run: () => Promise<T>
): Promise<T> {
  if (!options.signal) {
    return run();
  }
  let cancelSent = false;
  const sendCancel = () => {
    if (cancelSent) return;
    cancelSent = true;
    void cancelComfyPrompt(id, { accessToken: options.accessToken });
  };
  if (options.signal.aborted) {
    sendCancel();
    options.signal.throwIfAborted();
  }
  options.signal.addEventListener("abort", sendCancel, { once: true });
  try {
    return await run();
  } finally {
    options.signal.removeEventListener("abort", sendCancel);
    if (options.signal.aborted) sendCancel();
  }
}

export async function waitForComfy(id: string, deadline: number, options: ComfyRequestOptions = {}): Promise<ComfyOutputs> {
  return withComfyPromptAbortCancel(id, options, async () => {
    while (Date.now() < deadline) {
      options.signal?.throwIfAborted();
      const outputs = await readComfyOutputs(id, options);
      if (outputs) return outputs;
      await pause(POLL_MS, options.signal);
    }
    throw new Error("Timed out waiting for generated art");
  });
}

interface NodeProgress { value: number; max: number; state: "running" | "finished" | "error"; real_node_id?: string }

/** A sampler counts its steps once the model is in memory. Until then it reports a single step. */
export function artProgress(graph: ComfyGraph, nodes: Record<string, NodeProgress>): ArtProgress {
  const sampling = Object.entries(nodes).filter(([id, node]) =>
    node.max > 1 && graph[node.real_node_id ?? id]?.class_type.includes("Sampler")).map(([, node]) => node);
  const active = sampling.find(node => node.state === "running");
  if (active) return { stage: "drawing", step: active.value, steps: active.max };
  return { stage: sampling.length ? "finishing" : "loading" };
}

async function* serverEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: string }> {
  let buffer = "";
  for await (const text of body.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>) as unknown as AsyncIterable<string>) {
    const messages = (buffer + text).split("\n\n");
    buffer = messages.pop()!;
    for (const message of messages) {
      const fields = Object.fromEntries(message.split("\n").map(line => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]));
      if (fields.event) yield { event: fields.event, data: fields.data };
    }
  }
}

/** Reports a graph's progress until the returned function is called. Progress is optional, so losing it never fails the request. */
export function followComfy(id: string, graph: ComfyGraph, options: ComfyRequestOptions): () => void {
  const { onProgress } = options;
  if (!onProgress) return () => undefined;
  const stop = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal;
  let last: ArtProgress = {};
  let reportedAt = 0;
  const report = (next: ArtProgress) => {
    if (signal.aborted || (next.stage === last.stage && (next.step === last.step || Date.now() - reportedAt < PROGRESS_MS))) return;
    last = next;
    reportedAt = Date.now();
    onProgress(next);
  };
  report({ stage: "waiting" });
  void otelContext.with(suppressTracing(otelContext.active()), async () => {
    while (!signal.aborted) {
      try {
        const response = await fetch(`${getServerConfig().comfy.url}/api/v1/prompts/${id}/events`, { redirect:"error", headers: await comfyHeaders(options.accessToken), signal });
        if (response.status === 404) return;
        if (response.ok && response.body) for await (const { event, data } of serverEvents(response.body)) {
          if (event === "execution_start") report({ stage: "loading" });
          else if (event === "progress_state") report(artProgress(graph, JSON.parse(data).nodes));
          else if (event === "finished") return report({ stage: "saving" });
        }
      } catch (error) {
        if (!signal.aborted) console.warn("Lost art progress:", error instanceof Error ? error.message : error);
      }
      await pause(POLL_MS, signal).catch(() => undefined);
    }
  });
  return () => stop.abort();
}

export function pause(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => { clearTimeout(timer); reject(signal!.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, milliseconds);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

export async function readComfyImage(file: { filename: string; subfolder?: string }, options: ComfyRequestOptions = {}): Promise<Buffer> {
  const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder ?? "", type: "output" });
  const image = await artRequest(`/view?${query}`, options);
  if (!image.ok) throw new Error("Failed to retrieve generated sprite");
  return withoutPngText(Buffer.from(await image.arrayBuffer()));
}

/** ComfyUI writes the whole graph, private reference pictures included, into the text of each PNG. */
export function withoutPngText(png: Buffer): Buffer {
  const kept = [png.subarray(0, 8)];
  for (let start = 8; start < png.length;) {
    const end = start + 12 + (start + 8 <= png.length ? png.readUInt32BE(start) : 0);
    if (end > png.length) throw new Error("Incomplete PNG");
    const type = png.toString("latin1", start + 4, start + 8);
    if (!["tEXt", "zTXt", "iTXt", "eXIf"].includes(type)) kept.push(png.subarray(start, end));
    if (type === "IEND") return Buffer.concat(kept);
    start = end;
  }
  throw new Error("Missing PNG end");
}

export interface ComfyCatalogueOptions extends ComfyRequestOptions {
  /** Force a fresh `/object_info` read (e.g. when looking up a newly published LoRA checkpoint). */
  forceRefresh?: boolean;
}

interface CatalogueCacheEntry {
  expires: number;
  value?: ComfyCatalogue;
  inflight?: Promise<ComfyCatalogue>;
}

const catalogueCache = new Map<string, CatalogueCacheEntry>();

export function resetComfyCatalogueCacheForTesting(): void {
  catalogueCache.clear();
}

function isValidComfyCatalogue(payload: unknown): payload is ComfyCatalogue {
  return Boolean(payload && typeof payload === "object" && !Array.isArray(payload));
}

async function readCatalogue(
  options: ComfyRequestOptions,
  attempts = 3,
  path = "/object_info"
): Promise<ComfyCatalogue> {
  try {
    const response = await artRequest(path, options);
    if (!response.ok) throw new Error(`ComfyUI node list returned ${response.status}`);
    const parsed: unknown = await response.json();
    if (!isValidComfyCatalogue(parsed)) {
      throw new Error("ComfyUI node list returned an invalid payload");
    }
    return parsed;
  } catch (error) {
    if (error instanceof ArtOffline || options.signal?.aborted || attempts <= 1) throw error;
    return readCatalogue(options, attempts - 1, path);
  }
}

/**
 * The nodes, inputs and model names the running ComfyUI accepts.
 * Cached across authenticated requests (while still enforcing caller token exchange in
 * `exchange` mode), with single-flight coalescing and last-known-good fallback if ComfyUI
 * is momentarily restarting or busy.
 */
export async function comfyCatalogue(
  options: ComfyCatalogueOptions = {}
): Promise<ComfyCatalogue> {
  options.signal?.throwIfAborted();
  const cfg = getServerConfig();
  if (cfg.comfy.authMode === "exchange") {
    await comfyHeaders(options.accessToken);
  }
  const cacheKey = `${cfg.comfy.url}|${cfg.comfy.authMode}`;
  const existing = catalogueCache.get(cacheKey);
  const now = Date.now();

  if (!options.forceRefresh) {
    if (existing?.value && existing.expires > now) {
      return existing.value;
    }
    if (existing?.inflight) {
      return existing.inflight;
    }
  }

  const previous = existing?.value;
  const path = options.forceRefresh ? "/object_info?refresh=1" : "/object_info";
  const inflight = readCatalogue(options, 3, path).then(
    (fresh) => {
      catalogueCache.set(cacheKey, {
        expires: Date.now() + CATALOGUE_MS,
        value: fresh,
      });
      return fresh;
    },
    (error) => {
      if (options.signal?.aborted) {
        if (previous) {
          catalogueCache.set(cacheKey, { expires: 0, value: previous });
        } else {
          catalogueCache.delete(cacheKey);
        }
        throw error;
      }
      if (!previous) {
        catalogueCache.delete(cacheKey);
        throw error;
      }
      catalogueCache.set(cacheKey, { expires: 0, value: previous });
      return previous;
    }
  );

  catalogueCache.set(cacheKey, {
    expires: existing?.expires ?? 0,
    value: previous,
    inflight,
  });
  return inflight;
}
