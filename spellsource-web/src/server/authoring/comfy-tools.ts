import { SpanKind } from "@opentelemetry/api";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { runWithChildSpan } from "../telemetry/tracing";
import {
  checkGraph,
  completeGraph,
  inputChoices,
  nodeAllowed,
  pixelReports,
  SERVER_NODE,
  type ComfyCatalogue,
  type ComfyGraph,
  type ComfyNodeInfo,
  type ComfyOutput,
} from "../../lib/comfy-graph";
import flux3Workflow from "../../lib/flux3-workflow.json";
import { formatComfyReferenceDataUrl } from "../../lib/art-reference";
import { sanitizeWorkshopToolError } from "../../lib/authoring-error-display";
import { followComfy, readComfyImage, submitComfyGraph, waitForComfy, WORKSHOP_ART_TIMEOUT_MS, type ComfyRequestOptions } from "../comfy-client";
import { resolveSpellsourceSkillsDir } from "../mastra/skills-catalog";

const GRAPH_BYTES = 256 * 1024;

const WORKFLOWS = {
  "krea2-pixel": {
    about: "Main Spellsource pixel-art sprite workflow (t2i): Krea 2 Turbo with krea2-sprites-s8-fit (step 35761) at 544×544 (68×68 cells at 8× scale, centering a 64×64 sprite with a 2-cell border margin) and native 8× sprite extraction.",
    outputs: [{ kind: "pixel_art", node: "native", slot: 0 }],
    requiredImages: [] as string[],
  },
  "krea2-pixel-ref": {
    about: "Main Spellsource reference-conditioned sprite workflow (ref+t2i): Krea 2 Turbo with krea2-sprites-s8-fit (step 35761) at 544×544 and TextEncodeQwenImageEditPlus (no VAE). Supply the reference picture as images.ref0 (and optional images.ref1 / images.ref2).",
    outputs: [{ kind: "pixel_art", node: "native", slot: 0 }],
    requiredImages: ["ref0"] as string[],
  },
  "flux3-pixel": {
    about: "Alternative pixel-art sprites with FLUX.3 Klein and the pixel-art LoRA, finished by PixelArtFixSprite.",
    outputs: [{ kind: "pixel_art", node: "native", slot: 0 }],
    requiredImages: [] as string[],
  },
  "moss_image-s16-c1024": {
    about: "MOSS Image Base with its 16× sprite LoRA at 1024×1024.",
    outputs: [{ kind: "pixel_art", node: "native", slot: 0 }],
    requiredImages: [] as string[],
  },
  "fibo2-s16-c1024": {
    about: "Fibo 2 Dev with its 16× sprite LoRA at 1024×1024.",
    outputs: [{ kind: "pixel_art", node: "native", slot: 0 }],
    requiredImages: [] as string[],
  },
  "ideogram-4": {
    about: "Concept art from a JSON caption you write, with exact layout, palette and lettering.",
    outputs: [{ kind: "concept_art", node: "image", slot: 0 }],
    requiredImages: [] as string[],
  },
  "ideogram-4.6": {
    about: "Concept art from plain language. The model writes its own caption.",
    outputs: [{ kind: "concept_art", node: "image", slot: 0 }, { kind: "text", node: "caption", slot: 0 }],
    requiredImages: [] as string[],
  },
  "ideogram-4.6-edit": {
    about: "Changes one picture from plain language and keeps the rest. Supply the picture as images.source.",
    outputs: [{ kind: "concept_art", node: "result", slot: 0 }, { kind: "text", node: "caption", slot: 0 }],
    requiredImages: ["source"] as string[],
  },
} as const satisfies Record<string, { about: string; outputs: ComfyOutput[]; requiredImages: string[] }>;
type WorkflowName = keyof typeof WORKFLOWS;
const workflowNames = Object.keys(WORKFLOWS) as [WorkflowName, ...WorkflowName[]];

export const inspectComfyDescription =
  "Look up what the image service can run: starter workflows, installed models, and ComfyUI nodes with their exact inputs and choices. Call with no arguments for the workflows and models, workflow for a complete graph to edit, query to search nodes, and nodes for full input details.";
export const inspectComfyInputSchema = z.object({
  workflow: z.enum(workflowNames).optional().describe("Return this starter workflow."),
  query: z.string().trim().min(1).max(80).optional().describe("Words in a node's name, category or output type."),
  nodes: z.array(z.string().min(1).max(100)).max(12).optional().describe("Exact node names to describe."),
});

export const runComfyDescription =
  "Run a ComfyUI workflow you wrote or edited, in API format. Return sprites as pixel_art from PixelArtFixSprite; they get variation badges. Return Ideogram pictures as concept_art; they get private image URLs. Problems with the graph are reported by node before anything is queued. Activate author-comfyui-workflows first.";
export const runComfyInputSchema = z.object({
  brief: z.string().trim().min(1).max(400).describe("What the picture shows, in a few plain words."),
  workflow: z.record(z.string().min(1).max(60), z.object({
    class_type: z.string().min(1).max(100),
    inputs: z.record(z.string(), z.unknown()).default({}),
  })).describe("Nodes by ID. Link an input to another node with [nodeId, outputSlot]."),
  images: z.record(z.string().min(1).max(60), z.string().min(1)).optional()
    .describe("Reference pictures by node ID. Each value is a variation badge, a private image URL from this chat, or attached for the picture the designer attached. Link to them as [id, 0]."),
  outputs: z.array(z.object({
    kind: z.enum(["pixel_art", "concept_art", "text"]),
    node: z.string().min(1).max(60),
    slot: z.number().int().min(0).max(20).default(0),
  })).min(1).max(6).describe("The results to return."),
});

function starterWorkflow(name: WorkflowName): ComfyGraph {
  if (name !== "flux3-pixel") {
    const file = path.join(resolveSpellsourceSkillsDir(), "author-comfyui-workflows", "references", "workflows", name + ".json");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  const graph: ComfyGraph = JSON.parse(JSON.stringify(flux3Workflow));
  graph.positive.inputs.text = "Spellsource pixel art character sprite illustration of a brass owl librarian. The sprite stands alone on a flat fuchsia background with empty space on every side.";
  graph.sampler.inputs.seed = 42;
  graph.sampler.inputs.positive = ["positive", 0];
  graph.sampler.inputs.negative = ["zero", 0];
  graph.native.inputs.background_hex = "#ff00ff";
  for (const id of ["ref0", "ref1", "references", "hash", "uris", "save", "report"]) delete graph[id];
  return graph;
}

const MODEL_INPUTS = { diffusion_models: ["UNETLoader", "unet_name"], text_encoders: ["CLIPLoader", "clip_name"],
  vae: ["VAELoader", "vae_name"], loras: ["LoraLoader", "lora_name"] } as const;

function installedModels(catalogue: ComfyCatalogue) {
  return Object.fromEntries(Object.entries(MODEL_INPUTS).map(([kind, [node, input]]) =>
    [kind, inputChoices(catalogue[node]?.input?.required?.[input]) ?? []]));
}

function describeNode(name: string, info: ComfyNodeInfo) {
  const describe = (inputs: Record<string, unknown[]> = {}) => Object.fromEntries(Object.entries(inputs).map(([key, spec]) => {
    const choices = inputChoices(spec);
    return [key, choices ? { choices: choices.slice(0, 80), default: (spec[1] as { default?: unknown } | undefined)?.default }
      : spec[1] && Object.keys(spec[1]).length ? { type: spec[0], ...(spec[1] as object) } : { type: spec[0] }];
  }));
  return {
    name, title: info.display_name, about: info.description || undefined, category: info.category,
    required: describe(info.input?.required), optional: describe(info.input?.optional),
    outputs: (info.output ?? []).map((type, slot) => ({ slot, type, name: info.output_name?.[slot] })),
  };
}

export function inspectComfy(catalogue: ComfyCatalogue, raw: z.input<typeof inspectComfyInputSchema>) {
  const { workflow, query, nodes } = inspectComfyInputSchema.parse(raw);
  const usable = Object.entries(catalogue).filter(([name, info]) => nodeAllowed(name, info));
  const result: Record<string, unknown> = {};
  if (workflow) {
    const graph = starterWorkflow(workflow);
    const missing = checkGraph(graph, catalogue, [...WORKFLOWS[workflow].requiredImages], [...WORKFLOWS[workflow].outputs]);
    Object.assign(result, { workflow: graph, outputs: WORKFLOWS[workflow].outputs, ...(missing.length ? { unavailable: missing } : {}) });
  }
  if (query) {
    const words = query.toLowerCase().split(/\s+/);
    const matches = usable.filter(([name, info]) => {
      const text = [name, info.display_name, info.category, info.description, ...(info.output ?? [])].join(" ").toLowerCase();
      return words.every(word => text.includes(word));
    });
    result.matches = matches.slice(0, 40).map(([name, info]) => ({ name, title: info.display_name, category: info.category, outputs: info.output }));
    if (matches.length > 40) result.more = matches.length - 40;
  }
  if (nodes) {
    result.nodes = nodes.map(name => {
      const info = Object.hasOwn(catalogue, name) ? catalogue[name] : undefined;
      return info && nodeAllowed(name, info) ? describeNode(name, info) : { name, unavailable: true };
    });
  }
  if (!workflow && !query && !nodes) {
    result.workflows = workflowNames.map(name => ({ name, about: WORKFLOWS[name].about }));
    result.models = installedModels(catalogue);
    result.nodeCount = usable.length;
  }
  return result;
}

/** Sprites are enlarged on a flat matte so each art pixel stays an 8x8 block. Other pictures keep their size. */
export async function comfyReference(bytes: Buffer, sprite: boolean): Promise<string> {
  return formatComfyReferenceDataUrl(bytes, {
    sprite,
    matteRole: sprite ? "prop" : "style",
    autoOrient: true,
  });
}

export interface ComfyPicture {
  kind: "pixel_art" | "concept_art";
  bytes: Buffer;
  width: number;
  height: number;
  rankScore?: number;
  /** A sprite whose background the fixer could not remove. */
  opaque?: boolean;
}

export function prepareComfyRun(raw: z.input<typeof runComfyInputSchema>, catalogue: ComfyCatalogue) {
  const input = runComfyInputSchema.parse(raw);
  const graph = input.workflow as ComfyGraph;
  const problems = JSON.stringify(graph).length > GRAPH_BYTES ? ["The workflow is larger than 256 KB."]
    : checkGraph(graph, catalogue, Object.keys(input.images ?? {}), input.outputs);
  if (problems.length) throw new Error("The workflow did not run.\n" + problems.slice(0, 20).join("\n"));
  return { ...input, graph };
}

export async function runComfyGraph(graph: ComfyGraph, images: Record<string, string>, outputs: ComfyOutput[], options: ComfyRequestOptions = {}) {
  return runWithChildSpan(
    "comfy.job",
    {
      kind: SpanKind.CLIENT,
      attributes: {
        "comfy.output_count": outputs.length,
      },
    },
    async (span) => {
      try {
        const complete = completeGraph(graph, images, outputs);
        const id = await submitComfyGraph(complete, options);
        span.setAttribute("comfy.prompt_id", id);
        const unfollow = followComfy(id, complete, options);
        const results = await waitForComfy(id, Date.now() + WORKSHOP_ART_TIMEOUT_MS, options).finally(unfollow);
        options.onProgress?.({ stage: "saving", promptId: id });
        const pictures: ComfyPicture[] = [];
        const texts: string[] = [];
        for (const [index, { kind, node }] of outputs.entries()) {
          const result = results[SERVER_NODE + index];
          if (kind === "text") {
            const text = result?.text;
            texts.push(String(Array.isArray(text) ? text[0] : text ?? ""));
            continue;
          }
          if (!result?.images?.length) throw new Error(`Output ${node} returned no picture.`);
          const reports = pixelReports(results[SERVER_NODE + index + "_report"]);
          for (const [position, file] of result.images.entries()) {
            const bytes = await readComfyImage(file, options);
            const picture = sharp(bytes);
            const { width = 0, height = 0 } = await picture.metadata();
            pictures.push({ kind, bytes, width, height, rankScore: reports[position]?.rank_score,
              ...(kind === "pixel_art" && graph[node].inputs.background_source !== "none" && (await picture.stats()).isOpaque ? { opaque: true } : {}) });
          }
        }
        return { id, pictures, texts };
      } catch (error) {
        options.signal?.throwIfAborted();
        throw sanitizeWorkshopToolError(error, "run_comfy_workflow");
      }
    }
  );
}
