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

const SPRITE_SCALE_LORA_RE = /(?:^|[-_])sprites-s(8|16)(?:[-_.]|$)/i;

export function pixelAdapter(graph: ComfyGraph) {
  for (const { inputs } of Object.values(graph)) {
    if (typeof inputs.lora_name !== "string") continue;
    const adapter = pixelAdapters.get(inputs.lora_name);
    if (adapter) return adapter;
    const match = SPRITE_SCALE_LORA_RE.exec(inputs.lora_name);
    if (match) return { modelUri: inputs.lora_name, scale: Number(match[1]) };
  }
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
  if (typeof inputs.lora_name === "string" && (/flux3-pixel/i.test(inputs.lora_name) || pixelAdapters.has(inputs.lora_name) || SPRITE_SCALE_LORA_RE.test(inputs.lora_name))) return true;
  return Object.values(inputs).some(value => isLink(value) && carriesRawPixelArt(graph, value[0], seen));
}

/** Problems that stop an authored graph from running. `images` are node IDs the server supplies. */
export function checkGraph(graph: ComfyGraph, catalogue: ComfyCatalogue, images: string[], outputs: ComfyOutput[]): string[] {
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
      const limit = LIMITS[name.split(".").at(-1)!];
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
