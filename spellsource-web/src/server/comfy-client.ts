import { comfyUrl } from "../lib/config";
import type { ComfyCatalogue, ComfyGraph } from "../lib/comfy-graph";

const REQUEST_MS = 30_000;
const POLL_MS = 1_500;
const CATALOGUE_REQUEST_MS = 15_000;
const CATALOGUE_MS = 5 * 60_000;

export type ComfyOutputs = Record<string, { images?: { filename: string; subfolder?: string }[]; text?: unknown }>;

/** ComfyUI refused the graph. The message names the nodes and inputs at fault. */
export class ComfyRejection extends Error {}

const timeout = (signal?: AbortSignal) =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]) : AbortSignal.timeout(REQUEST_MS);

interface NodeErrors { [node: string]: { class_type?: string; errors?: { message?: string; details?: string }[] } }

function rejection(body: { node_errors?: NodeErrors; extra_info?: { node_errors?: NodeErrors } }): string {
  const errors = Object.entries(body.node_errors ?? body.extra_info?.node_errors ?? {});
  const lines = errors.flatMap(([id, node]) => (node.errors ?? []).map(error =>
    `${id} (${node.class_type}): ${error.message}${error.details ? ": " + error.details : ""}`.slice(0, 600)));
  return lines.length ? lines.slice(0, 12).join("\n") : "ComfyUI rejected the workflow.";
}

export async function submitComfyGraph(graph: ComfyGraph, signal?: AbortSignal): Promise<string> {
  const response = await fetch(comfyUrl + "/api/v1/prompts", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Prefer: "respond-async" },
    body: JSON.stringify(graph),
    signal: timeout(signal),
  });
  if (response.status === 400) throw new ComfyRejection(rejection(await response.json().catch(() => ({}))));
  if (response.status !== 202) throw new Error(`ComfyUI rejected the workflow (HTTP ${response.status})`);
  const id: unknown = (await response.json()).prompt_id;
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Invalid ComfyUI prompt ID");
  return id;
}

/** The outputs of a finished graph, or undefined while it waits or runs. */
export async function readComfyOutputs(id: string, signal?: AbortSignal): Promise<ComfyOutputs | undefined> {
  const response = await fetch(`${comfyUrl}/api/v1/prompts/${id}`, { signal: timeout(signal) });
  if (response.status === 204) return undefined;
  if (response.status === 404) throw new ComfyRejection("Art request expired");
  if (response.status === 500) throw new ComfyRejection("ComfyUI could not render this request");
  if (!response.ok) throw new Error(`Art status service returned ${response.status}`);
  return response.json();
}

export async function waitForComfy(id: string, deadline: number, signal?: AbortSignal): Promise<ComfyOutputs> {
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const outputs = await readComfyOutputs(id, signal);
    if (outputs) return outputs;
    await pause(POLL_MS, signal);
  }
  throw new Error("Timed out waiting for generated art");
}

export function pause(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => { clearTimeout(timer); reject(signal!.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, milliseconds);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

export async function readComfyImage(file: { filename: string; subfolder?: string }): Promise<Buffer> {
  const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder ?? "", type: "output" });
  const image = await fetch(`${comfyUrl}/view?${query}`, { signal: AbortSignal.timeout(REQUEST_MS) });
  if (!image.ok) throw new Error("Failed to retrieve generated sprite");
  return withoutPngText(Buffer.from(await image.arrayBuffer()));
}

/** ComfyUI writes the whole graph, private reference pictures included, into the text of each PNG. */
export function withoutPngText(png: Buffer): Buffer {
  const kept = [png.subarray(0, 8)];
  for (let start = 8; start < png.length;) {
    const end = start + 12 + (start + 8 <= png.length ? png.readUInt32BE(start) : 0);
    if (!["tEXt", "zTXt", "iTXt", "eXIf"].includes(png.toString("latin1", start + 4, start + 8))) kept.push(png.subarray(start, end));
    start = end;
  }
  return Buffer.concat(kept);
}

let cached: { expires: number; catalogue: Promise<ComfyCatalogue> } | undefined;

async function readCatalogue(attempts = 3): Promise<ComfyCatalogue> {
  try {
    const response = await fetch(comfyUrl + "/object_info", { signal: AbortSignal.timeout(CATALOGUE_REQUEST_MS) });
    if (!response.ok) throw new Error(`ComfyUI node list returned ${response.status}`);
    return await response.json();
  } catch (error) {
    if (attempts <= 1) throw error;
    return readCatalogue(attempts - 1);
  }
}

/** The nodes, inputs and model names the running ComfyUI accepts. An unreachable ComfyUI leaves the last list in use. */
export function comfyCatalogue(): Promise<ComfyCatalogue> {
  if (cached && cached.expires > Date.now()) return cached.catalogue;
  const previous = cached?.catalogue;
  const catalogue = readCatalogue().catch(error => {
    cached = undefined;
    if (!previous) throw error;
    cached = { expires: 0, catalogue: previous };
    return previous;
  });
  cached = { expires: Date.now() + CATALOGUE_MS, catalogue };
  return catalogue;
}
