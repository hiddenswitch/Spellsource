export interface ComfyNode {
  class_type: string;
  inputs: Record<string, unknown>;
}
export type ComfyGraph = Record<string, ComfyNode>;

export interface ComfyNodeInfo {
  input?: { required?: Record<string, unknown[]>; optional?: Record<string, unknown[]> };
  output?: (string | string[])[];
  output_name?: string[];
  output_node?: boolean;
  python_module?: string;
  display_name?: string;
  description?: string;
  category?: string;
  api_node?: boolean;
}
export type ComfyCatalogue = Record<string, ComfyNodeInfo>;

export interface ComfyOutput {
  kind: "pixel_art" | "concept_art" | "text";
  node: string;
  slot: number;
}

/** Nodes the server adds around an authored graph. Their IDs start with this prefix. */
export const SERVER_NODE = "workshop_";

// Only the single-image board preset has been evaluated at this size.
export const BOARD_GUIDE_MAX_EDGE = 3840;
export const BOARD_GUIDE_MAX_PIXELS = BOARD_GUIDE_MAX_EDGE * 2400;

const MODEL_LOADERS = new Set(["UNETLoader", "CLIPLoader", "VAELoader", "LoraLoader", "LoraLoaderModelOnly"]);
// Code execution, network and language-model endpoints, unbounded loops, and downloads.
const DENIED_MODULES = /\.nodes_(eval|open_api|openai|api|language|remote_language|ideogram|loop|webcam|cosmos_upsampling|wan_prompt_expander)$/;
// Reading or writing files, and anything that keeps state on the worker.
// Loops and regular expressions can also occupy a worker without end. Many nodes report no module, so names decide too.
const DENIED_NAMES = /load|save|train|dataset|ur[il]|webcam|preview|upload|download|record|modelstate|evalpython|loop|regex/i;
// A text input that names a file or address, whatever the node calls itself.
const LOCATION_INPUT = /(^|_)(path|file|filename|folder|dir|directory|url|uri|decoder|checkpoint)s?$/i;
const DENIED_NODES = new Set(["Painter", "GLSLShader", "StringFormat", "TorchCompileModel", "QuantizeModel", "MultiGPU_WorkUnits"]);

const PIXEL_FIXERS = new Set(["PixelArtFixSprite", "PixelArtSnapAndKeySprite"]);
const pixelAdapters = new Map([
  ["krea2-sprites-s8-fit-global_step35761.safetensors", { modelUri: "models:/krea2-sprites-s8-fit/44", scale: 8 }],
  ["krea2-s8-c512-cv2.safetensors", { modelUri: "models:/krea2-s8-c512-cv2/108", scale: 8 }],
  ["moss_image-s16-c1024.safetensors", { modelUri: "models:/moss_image-s16-c1024/42", scale: 16 }],
  ["fibo2-s16-c1024.safetensors", { modelUri: "models:/fibo2-s16-c1024/2", scale: 16 }],
]);

const PIXEL_SCALE_LORA_RE =
  /(?:^|[-_/])(?:(?:krea2|flux[23]|moss_image|fibo2|qwen_image(?:21)?|pixeldit)(?:[-_][a-z0-9]+)*[-_]|(?:sprites|illustrations|pixel)[-_])s(4|8|16)(?:[-_.]|$)/i;
const KREA2_LORA_FILE_RE =
  /^(?:.*\/)?(krea2-[a-z0-9_-]+?)(?:-(global_step(\d+)|latest|final))?\.safetensors$/i;

export function loraPixelScale(loraName: string): 4 | 8 | 16 | undefined {
  const known = pixelAdapters.get(loraName);
  if (known) return known.scale as 4 | 8 | 16;
  const match = PIXEL_SCALE_LORA_RE.exec(loraName);
  if (!match) return undefined;
  return Number(match[1]) as 4 | 8 | 16;
}

export function pixelAdapter(graph: ComfyGraph) {
  for (const { inputs } of Object.values(graph)) {
    if (typeof inputs.lora_name !== "string") continue;
    const adapter = pixelAdapters.get(inputs.lora_name);
    if (adapter) return adapter;
    const scale = loraPixelScale(inputs.lora_name);
    if (scale) return { modelUri: inputs.lora_name, scale };
  }
}

export interface Krea2LoraStepEntry {
  tag: "latest" | "final" | "standalone" | `global_step${number}`;
  step?: number;
  lora: string;
}

export interface Krea2LoraRunSummary {
  run: string;
  scale: 4 | 8 | 16;
  latest?: string;
  final?: string;
  standalone?: string;
  steps: number[];
  checkpoints?: Krea2LoraStepEntry[];
}

export function installedLoraNames(catalogue: ComfyCatalogue): string[] {
  const raw =
    inputChoices(catalogue.LoraLoaderModelOnly?.input?.required?.lora_name) ??
    inputChoices(catalogue.LoraLoader?.input?.required?.lora_name) ??
    [];
  return raw.filter((item): item is string => typeof item === "string");
}

export function isIntermediateStepLora(loraName: string): boolean {
  return /-global_step\d+\.safetensors$/i.test(loraName);
}

const PREFERRED_KREA2_RUN_ORDER = [
  "krea2-sprites-s8-vl-mix",
  "krea2-sprites-s8-fit",
  "krea2-illustrations-s8-fit",
  "krea2-illustrations-s4-sota",
  "krea2-illustrations-s8-sota",
];

export function listKrea2Loras(
  catalogue: ComfyCatalogue,
  options?: { run?: string; includeCheckpoints?: boolean }
): Krea2LoraRunSummary[] {
  const groups = new Map<
    string,
    {
      run: string;
      scale: 4 | 8 | 16;
      latest?: string;
      final?: string;
      standalone?: string;
      stepsMap: Map<number, string>;
    }
  >();

  for (const lora of installedLoraNames(catalogue)) {
    const match = KREA2_LORA_FILE_RE.exec(lora);
    if (!match) continue;
    const run = match[1];
    const suffix = match[2]?.toLowerCase();
    const stepStr = match[3];
    const scale = loraPixelScale(lora) ?? 8;
    let group = groups.get(run);
    if (!group) {
      group = { run, scale, stepsMap: new Map() };
      groups.set(run, group);
    }
    if (stepStr !== undefined) {
      group.stepsMap.set(Number(stepStr), lora);
    } else if (suffix === "latest") {
      group.latest = lora;
    } else if (suffix === "final") {
      group.final = lora;
    } else {
      group.standalone = lora;
    }
  }

  const filterRaw = options?.run?.trim().toLowerCase();
  const normalizedFilter =
    filterRaw && filterRaw !== "all" && filterRaw !== "krea2"
      ? filterRaw.replace(/\.safetensors$/i, "")
      : undefined;

  const summaries: Krea2LoraRunSummary[] = [];
  for (const group of groups.values()) {
    if (normalizedFilter) {
      const lowerRun = group.run.toLowerCase();
      const withoutPrefix = lowerRun.replace(/^krea2-/, "");
      if (
        lowerRun !== normalizedFilter &&
        withoutPrefix !== normalizedFilter &&
        !lowerRun.includes(normalizedFilter)
      ) {
        continue;
      }
    }
    const steps = [...group.stepsMap.keys()].sort((a, b) => a - b);
    const checkpoints: Krea2LoraStepEntry[] | undefined = options?.includeCheckpoints
      ? [
          ...steps.map((step) => ({
            tag: `global_step${step}` as const,
            step,
            lora: group.stepsMap.get(step)!,
          })),
          ...(group.latest ? [{ tag: "latest" as const, lora: group.latest }] : []),
          ...(group.final ? [{ tag: "final" as const, lora: group.final }] : []),
          ...(group.standalone
            ? [{ tag: "standalone" as const, lora: group.standalone }]
            : []),
        ]
      : undefined;
    summaries.push({
      run: group.run,
      scale: group.scale,
      ...(group.latest ? { latest: group.latest } : {}),
      ...(group.final ? { final: group.final } : {}),
      ...(group.standalone ? { standalone: group.standalone } : {}),
      steps,
      ...(checkpoints ? { checkpoints } : {}),
    });
  }

  summaries.sort((a, b) => {
    const ai = PREFERRED_KREA2_RUN_ORDER.indexOf(a.run);
    const bi = PREFERRED_KREA2_RUN_ORDER.indexOf(b.run);
    if (ai !== -1 || bi !== -1) {
      return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
    }
    return a.run.localeCompare(b.run);
  });
  return summaries;
}

export function resolveKrea2LoraChoice(
  catalogue: ComfyCatalogue,
  selection: {
    lora?: string;
    loraRun?: string;
    loraStep?: number | "latest" | "final";
    defaultRun?: string;
  }
): {
  lora: string;
  scale: 4 | 8 | 16;
  run: string;
  step?: number | "latest" | "final";
} {
  const allRuns = listKrea2Loras(catalogue, { includeCheckpoints: true });
  const installedSet = new Set(installedLoraNames(catalogue));

  if (
    selection.lora &&
    selection.loraStep === undefined &&
    selection.loraRun === undefined
  ) {
    const direct = selection.lora.endsWith(".safetensors")
      ? selection.lora
      : `${selection.lora}.safetensors`;
    if (installedSet.has(direct) && /^krea2[-_]/i.test(direct)) {
      const parsed = KREA2_LORA_FILE_RE.exec(direct);
      return {
        lora: direct,
        scale: loraPixelScale(direct) ?? 8,
        run: parsed?.[1] ?? direct.replace(/\.safetensors$/i, ""),
      };
    }
  }

  const rawRun = (
    selection.loraRun ??
    (selection.lora
      ? selection.lora
          .replace(/\.safetensors$/i, "")
          .replace(/-(?:latest|final|global_step\d+)$/i, "")
      : undefined) ??
    selection.defaultRun ??
    "krea2-sprites-s8-vl-mix"
  ).trim();
  const normalizedRun = rawRun.toLowerCase().startsWith("krea2-")
    ? rawRun.toLowerCase()
    : `krea2-${rawRun.toLowerCase()}`;

  const matchedRun =
    allRuns.find((r) => r.run.toLowerCase() === normalizedRun) ??
    allRuns.find((r) => r.run.toLowerCase() === rawRun.toLowerCase());

  if (!matchedRun) {
    const available = allRuns.map((r) => r.run).join(", ") || "none";
    throw new Error(
      `Krea 2 LoRA run "${rawRun}" is not installed. Available Krea 2 LoRA runs: ${available}.`
    );
  }

  const requestedStep = selection.loraStep ?? "latest";
  if (requestedStep === "latest") {
    const latestStep = matchedRun.steps.at(-1);
    const chosen =
      matchedRun.latest ??
      (latestStep !== undefined
        ? `${matchedRun.run}-global_step${latestStep}.safetensors`
        : undefined) ??
      matchedRun.final ??
      matchedRun.standalone;
    if (!chosen) {
      throw new Error(`Krea 2 LoRA run "${matchedRun.run}" has no installed checkpoints.`);
    }
    return { lora: chosen, scale: matchedRun.scale, run: matchedRun.run, step: "latest" };
  }

  if (requestedStep === "final") {
    if (!matchedRun.final) {
      const hint = matchedRun.latest
        ? ` Use loraStep: "latest"${
            matchedRun.steps.length ? ` (step ${matchedRun.steps.at(-1)})` : ""
          } or one of its ${matchedRun.steps.length} published steps.`
        : "";
      throw new Error(
        `Krea 2 LoRA run "${matchedRun.run}" does not have a final checkpoint installed.${hint}`
      );
    }
    return {
      lora: matchedRun.final,
      scale: matchedRun.scale,
      run: matchedRun.run,
      step: "final",
    };
  }

  const entry = matchedRun.checkpoints?.find((c) => c.step === requestedStep);
  if (!entry) {
    const nearest = [...matchedRun.steps]
      .sort((a, b) => Math.abs(a - requestedStep) - Math.abs(b - requestedStep))
      .slice(0, 5)
      .sort((a, b) => a - b);
    const rangeHint = matchedRun.steps.length
      ? ` Nearest available steps: ${nearest.join(", ")} (${matchedRun.steps.length} steps from ${matchedRun.steps[0]} to ${matchedRun.steps.at(-1)}).`
      : " No numeric global_step checkpoints are installed for this run.";
    throw new Error(
      `Training step ${requestedStep} is not installed for ${matchedRun.run}.${rangeHint}`
    );
  }
  return {
    lora: entry.lora,
    scale: matchedRun.scale,
    run: matchedRun.run,
    step: requestedStep,
  };
}
const LIMITS: Record<string, number> = { width: 2048, height: 2048, batch_size: 8, steps: 100, megapixels: 4, amount: 16 };
const MAX_NODES = 100;

export function nodeAllowed(name: string, info: ComfyNodeInfo): boolean {
  if (MODEL_LOADERS.has(name)) return true;
  return !(info.api_node || info.output_node || DENIED_NODES.has(name) || DENIED_NAMES.test(name) ||
    DENIED_MODULES.test(info.python_module ?? "") ||
    Object.entries({ ...info.input?.required, ...info.input?.optional }).some(([input, spec]) => spec[0] === "STRING" && LOCATION_INPUT.test(input)));
}

const isLink = (value: unknown): value is [string, number] =>
  Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && Number.isInteger(value[1]);

/** The choices of a list input, in either of ComfyUI's two notations. */
export function inputChoices(spec: unknown[] | undefined): unknown[] | undefined {
  if (Array.isArray(spec?.[0])) return spec[0];
  const options = (spec?.[1] as { options?: unknown } | undefined)?.options;
  return spec?.[0] === "COMBO" && Array.isArray(options) ? options : undefined;
}

function compatible(output: unknown, input: unknown): boolean {
  if (typeof output !== "string" || typeof input !== "string") return true;
  if (output === "*" || input === "*" || output.startsWith("COMFY_") || input.startsWith("COMFY_") || input === "COMBO") return true;
  const accepted = input.split(",");
  return output.split(",").some(type => accepted.includes(type));
}

/** True when pixel-art model output reaches this node without passing through the pixel fixer. */
function carriesRawPixelArt(graph: ComfyGraph, id: string, seen = new Set<string>()): boolean {
  if (seen.has(id) || !graph[id]) return false;
  seen.add(id);
  const { class_type, inputs } = graph[id];
  if (PIXEL_FIXERS.has(class_type)) return false;
  if (
    typeof inputs.lora_name === "string" &&
    (/flux3-pixel/i.test(inputs.lora_name) ||
      pixelAdapters.has(inputs.lora_name) ||
      Boolean(loraPixelScale(inputs.lora_name)))
  )
    return true;
  return Object.values(inputs).some(value => isLink(value) && carriesRawPixelArt(graph, value[0], seen));
}

/** Problems that stop an authored graph from running. `images` are node IDs the server supplies. */
export function checkGraph(graph: ComfyGraph, catalogue: ComfyCatalogue, images: string[], outputs: ComfyOutput[], preset?: "krea2-battlefield"): string[] {
  const problems: string[] = [];
  const ids = Object.keys(graph);
  if (!ids.length) problems.push("The workflow has no nodes.");
  if (ids.length > MAX_NODES) problems.push(`The workflow has ${ids.length} nodes. The limit is ${MAX_NODES}.`);
  for (const id of [...ids, ...images]) {
    if (id.startsWith(SERVER_NODE)) problems.push(`Node ID ${id} is reserved. Rename it.`);
  }
  for (const id of images) if (graph[id]) problems.push(`Image ${id} has the same ID as a node.`);

  const outputType = (id: string, slot: number): unknown =>
    images.includes(id) ? ["IMAGE", "MASK"][slot] : catalogue[graph[id]?.class_type]?.output?.[slot];

  for (const [id, node] of Object.entries(graph)) {
    const info = Object.hasOwn(catalogue, node.class_type) ? catalogue[node.class_type] : undefined;
    if (!info) {
      problems.push(`${id}: there is no node called ${node.class_type}.`);
      continue;
    }
    if (!nodeAllowed(node.class_type, info)) {
      problems.push(`${id}: ${node.class_type} is unavailable here. Pass reference pictures in images and results in outputs.`);
      continue;
    }
    const required = info.input?.required ?? {};
    const declared = { ...required, ...info.input?.optional };
    for (const [name, spec] of Object.entries(required)) {
      const defaults = (spec[1] as { default?: unknown } | undefined)?.default;
      if (!(name in node.inputs) && defaults === undefined && spec[0] !== "COMFY_AUTOGROW_V3") {
        problems.push(`${id}: ${node.class_type} needs the input ${name}.`);
      }
    }
    for (const [name, value] of Object.entries(node.inputs)) {
      const spec = declared[name];
      if (!spec && !Object.hasOwn(declared, name.split(".")[0])) {
        problems.push(`${id}: ${node.class_type} has no input called ${name}.`);
        continue;
      }
      if (isLink(value)) {
        const [source, slot] = value;
        if (!graph[source] && !images.includes(source)) problems.push(`${id}.${name}: there is no node ${source}.`);
        else if (images.includes(source) || catalogue[graph[source].class_type]) {
          const type = outputType(source, slot);
          if (type === undefined) problems.push(`${id}.${name}: ${source} has no output ${slot}.`);
          else if (spec && !compatible(type, spec[0])) problems.push(`${id}.${name}: expected ${String(spec[0])} and got ${String(type)}.`);
        }
        continue;
      }
      const choices = inputChoices(spec);
      if (choices && !choices.includes(value)) {
        problems.push(`${id}.${name}: ${JSON.stringify(value)} is not one of ${JSON.stringify(choices.slice(0, 40))}.`);
      }
      // Only the server-built, single-image battlefield graph uses a larger latent.
      const boardSize = preset === "krea2-battlefield" && id === "latent" && node.class_type === "EmptyLatentImage"
        && node.inputs.batch_size === 1 && (name === "width" || name === "height");
      if (boardSize && name === "width" && Number(value) * Number(node.inputs.height) > BOARD_GUIDE_MAX_PIXELS)
        problems.push("The battlefield sketch exceeds 3840 × 2400 pixels in area.");
      const limit = boardSize ? BOARD_GUIDE_MAX_EDGE : LIMITS[name.split(".").at(-1)!];
      if (limit && typeof value === "number" && value > limit) problems.push(`${id}.${name}: the limit is ${limit}.`);
    }
  }

  if (!outputs.some(output => output.kind !== "text")) problems.push("Choose at least one picture in outputs.");
  for (const { kind, node, slot } of outputs) {
    const type = outputType(node, slot);
    if (type === undefined) {
      problems.push(`Output ${node} has no result ${slot}.`);
      continue;
    }
    if (kind === "text") continue;
    if (!compatible(type, "IMAGE")) problems.push(`Output ${node} is ${String(type)}, not a picture.`);
    if (kind === "pixel_art" && (!PIXEL_FIXERS.has(graph[node]?.class_type) || slot !== 0)) {
      problems.push(`Output ${node}: pixel art must be the native_image (slot 0) of PixelArtFixSprite.`);
    }
    if (kind === "concept_art" && carriesRawPixelArt(graph, node)) {
      problems.push(`Output ${node} uses the pixel-art model. Pass it through PixelArtFixSprite and return it as pixel_art.`);
    }
  }
  return [...new Set(problems)];
}

/** Adds the pictures the graph reads and the nodes that return its results. */
export function completeGraph(graph: ComfyGraph, images: Record<string, string>, outputs: ComfyOutput[]): ComfyGraph {
  const complete: ComfyGraph = JSON.parse(JSON.stringify(graph));
  for (const [id, url] of Object.entries(images)) complete[id] = { class_type: "LoadImageFromURL", inputs: { value: url } };
  outputs.forEach(({ kind, node, slot }, index) => {
    const id = SERVER_NODE + index;
    if (kind === "text") {
      complete[id] = { class_type: "PreviewAny", inputs: { source: [node, slot] } };
      return;
    }
    Object.assign(complete, saveImageNodes(id, [node, slot]));
    if (kind === "pixel_art") complete[id + "_report"] = { class_type: "PreviewAny", inputs: { source: [node, 2] } };
  });
  return complete;
}

function saveImageNodes(id: string, images: [string, number]): ComfyGraph {
  return {
    [id + "_hash"]: { class_type: "HashImage", inputs: { images } },
    [id + "_uris"]: {
      class_type: "UriFormat",
      inputs: {
        images, image_hashes: [id + "_hash", 0], uri_template: "{output}/{image_hash}.png", metadata_uri_extension: ".json",
        image_hash_format_name: "image_hash", uuid_format_name: "uuid4", batch_index_format_name: "batch_index", output_dir_format_name: "output",
      },
    },
    [id]: { class_type: "SaveImagesResponse", inputs: { images, uris: [id + "_uris", 0], pil_save_format: "png" } },
  };
}

export interface PixelReport {
  background_colour?: string;
  rank_score?: number;
  rule_pass?: boolean;
  degenerate_warning?: string | null;
  native_shape?: [number, number];
  grid?: Record<string, unknown>;
}

/** Reads the report PixelArtFixSprite writes for each picture in a batch. */
export function pixelReports(output: unknown): PixelReport[] {
  const text = (output as { text?: unknown } | undefined)?.text;
  const source = Array.isArray(text) ? text[0] : text;
  if (typeof source !== "string") return [];
  try {
    const reports: unknown = JSON.parse(source);
    return Array.isArray(reports) ? reports : [];
  } catch {
    return [];
  }
}
