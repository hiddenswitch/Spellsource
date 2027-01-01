import { SpanKind } from "@opentelemetry/api";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { cardSpriteSlots } from "../../lib/assigned-card-art";
import { runWithChildSpan } from "../telemetry/tracing";
import {
  checkGraph,
  completeGraph,
  inputChoices,
  installedLoraNames,
  isIntermediateStepLora,
  listKrea2Loras,
  loraPixelScale,
  nodeAllowed,
  pixelReports,
  resolveKrea2LoraChoice,
  SERVER_NODE,
  type ComfyCatalogue,
  type ComfyGraph,
  type ComfyNodeInfo,
  type ComfyOutput,
} from "../../lib/comfy-graph";
import flux3Workflow from "../../lib/flux3-workflow.json";
import { formatComfyReferenceDataUrl } from "../../lib/art-reference";
import { configureParticleGraph, particleCell, particleLora } from "../../lib/art-prompt";
import { sanitizeWorkshopToolError } from "../../lib/authoring-error-display";
import { followComfy, readComfyImage, submitComfyGraph, waitForComfy, WORKSHOP_ART_TIMEOUT_MS, type ComfyRequestOptions } from "../comfy-client";
import { resolveSpellsourceSkillsDir } from "../mastra/skills-catalog";

import {boardPrompt, layoutPath, type BoardLayout} from "./battlefield-layout";

const GRAPH_BYTES = 256 * 1024;

const WORKFLOWS = {
  "krea2-battlefield": {
    about: "Full-bleed Krea 2 s4 battlefield. Provide layoutPath from Blender beside colored_sketch.png and a scene description. Size, camera, guide and opaque 4× lattice are automatic.",
    outputs: [{kind: "pixel_art", node: "native", slot: 0}],
    requiredImages: ["ref0"] as string[],
  },
  "krea2-pixel": {
    about: "Krea 2 Turbo sprites at 544×544 by default. For one VFX mark set particleSize 1–8 for the final LoRA on a 128×128 canvas. Prefer a tiny guide via krea2-pixel-ref.",
    outputs: [{ kind: "pixel_art", node: "native", slot: 0 }],
    requiredImages: [] as string[],
  },
  "krea2-pixel-ref": {
    about: "Krea 2 with images.ref0. Normally uses TextEncodeQwenImageEditPlus at 544×544. For particles set particleSize 1–8 and supply one tiny 1× PNG guide in ref0 for a guided 128×128 pass.",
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
    about: "Fast concept art directly from a bare minified Ideogram 4.6 T2I JSON caption you write per spellsource-art/references/ideogram-4-prompting.md (no slow magic-prompt LLM rewrite).",
    outputs: [{ kind: "concept_art", node: "image", slot: 0 }],
    requiredImages: [] as string[],
  },
  "ideogram-4.6-edit": {
    about: "Edits one picture directly from a bare minified Ideogram 4.6 instruction_caption JSON you write per spellsource-art/references/ideogram-4-prompting.md. Supply the picture as images.source.",
    outputs: [{ kind: "concept_art", node: "result", slot: 0 }],
    requiredImages: ["source"] as string[],
  },
} as const satisfies Record<string, { about: string; outputs: ComfyOutput[]; requiredImages: string[] }>;
type WorkflowName = keyof typeof WORKFLOWS;
const workflowNames = Object.keys(WORKFLOWS) as [WorkflowName, ...WorkflowName[]];

export const inspectComfyDescription =
  "Look up what the image service can run: starter workflows, installed models, Krea 2 LoRA training runs and available training steps, and ComfyUI nodes with their exact inputs and choices. Call with no arguments for workflows, models and Krea 2 step summaries, loraRun to list exact Krea 2 training-step checkpoints, workflow for a complete graph to edit, query to search nodes, and nodes for full input details.";
export const inspectComfyInputSchema = z.object({
  workflow: z.enum(workflowNames).optional().describe("Return this starter workflow."),
  query: z.string().trim().min(1).max(80).optional().describe("Words in a node's name, category or output type."),
  nodes: z.array(z.string().min(1).max(100)).max(12).optional().describe("Exact node names to describe."),
  loraRun: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .describe(
      "List available Krea 2 LoRA training-step checkpoints ('all' for every Krea 2 run, or a run name/substring such as 'krea2-sprites-s8-vl-mix', 'krea2-sprites-s8-fit', or 'krea2-illustrations-s4-sota')."
    ),
  refresh: z
    .boolean()
    .optional()
    .describe("Force a fresh /object_info listing from ComfyUI to pick up newly exported training steps."),
});

export const runComfyDescription =
  "Run ComfyUI with preset + prompt or workflow + outputs. With a cardKey, one finished sprite applies directly to the draft. Check applied and notApplied. Use previewOnly for studies. Concepts receive private URLs. Supports Krea 2 LoRA training-step selection via loraStep / loraRun (query available steps with inspect_comfy). For distinctive 4–8 px VFX motifs prefer krea2-pixel-ref with particleSize and a small PNG guide in images.ref0. Hand-place 1–3 px accents and decay cels. Returns private particle cells, ink measurements and drafts. For a custom playable environment use krea2-battlefield with layoutPath. Activate spellsource-art first.";
export const generatedArtTarget = {
  artSlot: z.enum(cardSpriteSlots).optional().describe("Draft destination. Defaults to sprite. Use battlefieldCardSprite for the pedestal, battlefieldSprite for the creature."),
  previewOnly: z.boolean().optional().describe("Keep the result unassigned for a study or choice."),
};

export const runComfyInputSchema = z.object({
  ...generatedArtTarget,
  layoutPath: layoutPath.optional().describe("Only for krea2-battlefield. Give the exported layout.json beside colored_sketch.png. Write just the scene in prompt and omit images and dimensions."),
  preset: z.enum(workflowNames).optional().describe("Starter preset to run without supplying a full workflow graph (e.g. 'krea2-pixel', 'krea2-pixel-ref', 'ideogram-4.6', 'ideogram-4.6-edit', 'ideogram-4', 'flux3-pixel')."),
  prompt: z.string().trim().min(1).max(4000).optional().describe("Direct prompt text for preset mode: write per spellsource-art/references/caption-guide.md for sprites, or a bare minified JSON caption per spellsource-art/references/ideogram-4-prompting.md for ideogram-4.6 / ideogram-4.6-edit / ideogram-4."),
  brief: z.string().trim().min(1).max(400).optional().describe("Short label for what the picture shows (defaults to prompt or preset)."),
  lora: z.string().trim().min(1).max(200).optional().describe("Optional LoRA filename override in preset mode (e.g. 'krea2-sprites-s8-vl-mix-latest.safetensors'). Call inspect_comfy() to list installed LoRAs and Krea 2 steps."),
  loraRun: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .describe(
      "Optional Krea 2 LoRA training run family for preset mode (defaults to 'krea2-sprites-s8-vl-mix'; e.g. 'krea2-sprites-s8-fit', 'krea2-illustrations-s8-fit', 'krea2-illustrations-s4-sota')."
    ),
  loraStep: z
    .union([z.number().int().min(1), z.enum(["latest", "final"])])
    .optional()
    .describe(
      "Optional Krea 2 LoRA training step to sample in preset mode (an available integer global_step from inspect_comfy, 'latest', or 'final')."
    ),
  batchSize: z.number().int().min(1).max(8).optional().describe("Number of variations to generate in preset mode (1-8, default 1)."),
  particleSize: z.number().int().min(1).max(particleCell).optional().describe("Maximum painted width and height in an 8×8 VFX cell. Selects the final Krea 2 LoRA and 128×128 canvas. For krea2-pixel-ref supply one 1× guide PNG from /workspace/artifacts in images.ref0. Both PNG dimensions including padding must fit particleSize. Try a 4×5 guide for a 6×6 chip. Text alone uses krea2-pixel. No card assignment."),
  width: z.number().int().min(64).max(2048).optional().describe("Krea canvas width in preset mode. Use 128 for particleSize, 192 for tokens/items, 352 for small minions, 544 for minions/heroes (default), 1024 for bosses."),
  height: z.number().int().min(64).max(2048).optional().describe("Match width for square Krea 2 canvases. Particle mode defaults to 128×128."),
  seed: z.number().int().min(0).optional().describe("Optional explicit seed in preset mode (random if omitted)."),
  backgroundSource: z.enum(["border", "none"]).optional().describe("PixelArtFixSprite background removal in preset mode ('border' for transparent sprites, 'none' for full scenes)."),
  backgroundHex: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Flat background hex named in the prompt ('#ff00ff' fuchsia or '#aaff00' highlighter green)."),
  projection: z.enum(["orthogonal", "iso_2to1"]).optional().describe("PixelArtFixSprite projection in preset mode ('orthogonal' or 'iso_2to1' for 2:1 dimetric)."),
  cardKey: z.string().trim().min(1).max(120).optional().describe("Apply a single finished sprite to this draft card immediately. Omit for standalone art. Multiple variations stay unassigned."),
  workflow: z.record(z.string().min(1).max(60), z.object({
    class_type: z.string().min(1).max(100),
    inputs: z.record(z.string(), z.unknown()).default({}),
  })).optional().describe("Custom ComfyUI API-format graph (omit when using preset mode). Link inputs with [nodeId, outputSlot]."),
  images: z.record(z.string().min(1).max(60), z.string().min(1)).optional()
    .describe("Reference pictures by node ID. Use a variation badge, private chat URL, or 'attached'. In particle mode ref0 can also be a /workspace/artifacts/guide.png path."),
  outputs: z.array(z.object({
    kind: z.enum(["pixel_art", "concept_art", "text"]),
    node: z.string().min(1).max(60),
    slot: z.number().int().min(0).max(20).default(0),
  })).min(1).max(6).optional().describe("Results to return (auto-filled in preset mode; required for custom workflow mode)."),
});

function starterWorkflow(name: WorkflowName): ComfyGraph {
  if (name === "krea2-battlefield") {
    const graph = starterWorkflow("krea2-pixel-ref");
    graph.adapter.inputs.lora_name = "krea2-illustrations-s4-sota-latest.safetensors";
    Object.assign(graph.native.inputs, {scale:4, upscale_factor:4, background_source:"none", background_hex:"",
      alpha_mode:"rgb", grid_method:"measured-ppa", reject_degenerate:false});
    Object.assign(graph.latent.inputs, {width:2048, height:1152, batch_size:1});
    graph.positive.inputs.prompt = "Use the top-down orthographic colored blockout sketch reference for spatial layout, camera geometry, and basic local colors. Clean indie pixel art, drawn 2048x1152 px at 4x scale, of a 512x288-pixel full-bleed scene of a quiet courtyard.";
    return graph;
  }
  if (name !== "flux3-pixel") {
    const file = path.join(resolveSpellsourceSkillsDir(), "spellsource-art", "references", "workflows", name + ".json");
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
  return Object.fromEntries(
    Object.entries(MODEL_INPUTS).map(([kind, [node, input]]) => {
      const choices = inputChoices(catalogue[node]?.input?.required?.[input]) ?? [];
      if (kind !== "loras") return [kind, choices];
      // Keep top-level LoRAs (-latest, -final, standalone, and the promoted default s8-fit step)
      // concise here while `krea2Loras` enumerates every run's training step integers cleanly.
      const filtered = choices.filter(
        (item) =>
          typeof item !== "string" ||
          item === "krea2-sprites-s8-fit-global_step35761.safetensors" ||
          !isIntermediateStepLora(item)
      );
      return [kind, filtered];
    })
  );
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
  const { workflow, query, nodes, loraRun } = inspectComfyInputSchema.parse(raw);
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
  if (loraRun) {
    result.krea2Loras = listKrea2Loras(catalogue, {
      run: loraRun,
      includeCheckpoints: true,
    });
  }
  if (!workflow && !query && !nodes && !loraRun) {
    result.workflows = workflowNames.map(name => ({ name, about: WORKFLOWS[name].about }));
    result.models = installedModels(catalogue);
    result.krea2Loras = listKrea2Loras(catalogue);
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

function applyPresetOverrides(
  graph: ComfyGraph,
  input: z.output<typeof runComfyInputSchema>,
  catalogue: ComfyCatalogue
): ComfyGraph {
  const isKreaPreset = input.preset === "krea2-battlefield" || input.preset === "krea2-pixel" || input.preset === "krea2-pixel-ref";
  if ((input.loraStep !== undefined || input.loraRun !== undefined) && !isKreaPreset) {
    throw new Error("Use loraStep and loraRun with a Krea 2 preset ('krea2-pixel' or 'krea2-pixel-ref').");
  }
  const resolvedKrea =
    input.loraStep !== undefined || input.loraRun !== undefined
      ? resolveKrea2LoraChoice(catalogue, {
          lora: input.lora,
          loraRun: input.loraRun,
          loraStep: input.loraStep,
          defaultRun: input.preset === "krea2-battlefield" ? "krea2-illustrations-s4-sota" : "krea2-sprites-s8-vl-mix",
        })
      : undefined;
  const effectiveLora = resolvedKrea?.lora ?? input.lora;
  const detectedScale = effectiveLora ? loraPixelScale(effectiveLora) : undefined;
  const seed = input.seed ?? Math.floor(Math.random() * 2_147_483_647);
  for (const node of Object.values(graph)) {
    const inputs = node.inputs;
    if (input.prompt) {
      if (node.class_type === "Ideogram46MagicPrompt" && "prompt" in inputs) {
        inputs.prompt = input.prompt;
      } else if (node.class_type === "TextEncodeQwenImageEditPlus" && "prompt" in inputs) {
        inputs.prompt = input.prompt;
      } else if (
        (node.class_type === "CLIPTextEncode" ||
          node.class_type === "TextEncodeQwenImageEditPlus") &&
        typeof inputs.text === "string"
      ) {
        inputs.text = input.prompt;
      }
    }
    if (
      effectiveLora &&
      (node.class_type === "LoraLoader" || node.class_type === "LoraLoaderModelOnly") &&
      "lora_name" in inputs &&
      String(inputs.lora_name ?? "").indexOf("magic_prompt") === -1
    ) {
      inputs.lora_name = effectiveLora;
    }
    if (typeof inputs.seed === "number") inputs.seed = seed;
    if (typeof inputs.noise_seed === "number") inputs.noise_seed = seed;
    if (input.batchSize && "batch_size" in inputs) inputs.batch_size = input.batchSize;
    if (input.width && "width" in inputs) inputs.width = input.width;
    if (input.height && "height" in inputs) inputs.height = input.height;
    if (node.class_type === "PixelArtFixSprite") {
      if (detectedScale && input.particleSize === undefined) {
        inputs.scale = detectedScale;
        if ("upscale_factor" in inputs) inputs.upscale_factor = detectedScale;
      }
      if (input.backgroundSource) inputs.background_source = input.backgroundSource;
      if (input.backgroundHex) inputs.background_hex = input.backgroundHex;
      if (input.projection) inputs.projection = input.projection;
    }
  }
  if (input.particleSize !== undefined) {
    const guided = input.preset === "krea2-pixel-ref";
    const installedSet = new Set(installedLoraNames(catalogue));
    const allowedParticleLora =
      !effectiveLora ||
      effectiveLora === particleLora ||
      (/^krea2[-_]/i.test(effectiveLora) &&
        (loraPixelScale(effectiveLora) ?? 8) === 8 &&
        installedSet.has(effectiveLora));
    if (
      (!guided && input.preset !== "krea2-pixel") ||
      !input.prompt ||
      input.cardKey ||
      !allowedParticleLora ||
      input.outputs
    ) {
      throw new Error(
        "Use particleSize with a Krea 2 s8 pixel preset and prompt. Omit cardKey and output overrides."
      );
    }
    if (Object.keys(input.images ?? {}).length !== Number(guided) || (guided && !input.images?.ref0)) {
      throw new Error("Use just images.ref0 for a particle guide with krea2-pixel-ref, or no images with krea2-pixel.");
    }
    configureParticleGraph(
      graph,
      { ...input, particleSize: input.particleSize, loraName: effectiveLora },
      input.prompt,
      guided
    );
  }
  return graph;
}

export function prepareComfyRun(raw: z.input<typeof runComfyInputSchema>, catalogue: ComfyCatalogue, layout?: BoardLayout) {
  const input = runComfyInputSchema.parse(raw);
  if (input.preset === "krea2-battlefield") {
    if (!layout || !input.layoutPath || !input.prompt || input.workflow || input.cardKey || input.particleSize ||
        input.width || input.height || input.images || input.outputs || input.lora || input.loraRun || input.backgroundSource ||
        input.backgroundHex || input.projection || (input.batchSize ?? 1) !== 1)
      throw new Error("Use krea2-battlefield with layoutPath, scene prompt, optional seed and loraStep only. The exported camera determines the canvas.");
    input.brief ??= input.prompt.slice(0,400);
    input.prompt = boardPrompt(layout, input.prompt);
    input.width = layout.width*4;
    input.height = layout.height*4;
    input.projection = layout.camera === "dimetric" ? "iso_2to1" : "orthogonal";
    input.images = {ref0:input.layoutPath};
  } else if (input.layoutPath || layout) throw new Error("layoutPath requires krea2-battlefield.");
  if (
    input.workflow &&
    (input.particleSize !== undefined || input.loraStep !== undefined || input.loraRun !== undefined)
  ) {
    throw new Error("particleSize, loraStep, and loraRun require a Krea 2 preset.");
  }
  if (!input.workflow && !input.preset) {
    throw new Error("Provide either a starter preset or a custom workflow graph.");
  }
  const graph: ComfyGraph = input.workflow
    ? (input.workflow as ComfyGraph)
    : applyPresetOverrides(starterWorkflow(input.preset!), input, catalogue);
  const outputs: ComfyOutput[] = input.outputs?.length
    ? input.outputs
    : input.preset
    ? [...WORKFLOWS[input.preset].outputs]
    : [];
  if (!outputs.length) {
    throw new Error("Specify outputs for a custom workflow graph.");
  }
  const brief = (input.brief ?? input.prompt ?? input.preset ?? "Generated artwork").slice(0, 400);
  const problems = JSON.stringify(graph).length > GRAPH_BYTES ? ["The workflow is larger than 256 KB."]
    : checkGraph(graph, catalogue, Object.keys(input.images ?? {}), outputs, layout ? "krea2-battlefield" : undefined);
  if (problems.length) throw new Error("The workflow did not run.\n" + problems.slice(0, 20).join("\n"));
  return { ...input, brief, graph, outputs };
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
