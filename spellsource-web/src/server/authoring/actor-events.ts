import sharp from "sharp";
import {z} from "zod";
import {actorEventNames, type ActorEvents, type ParticleHierarchySpec} from "../../lib/authoring-types";
import type {LuauValidation} from "../../lib/luau-validation";
import {prepareVfxHierarchy} from "./luau-vfx-compiler";

const binding = z.strictObject({
  mode: z.enum(["augment", "replace"]).default("augment"),
  tag: z.string().trim().min(1).max(128).optional(),
  hierarchy: z.record(z.string(), z.unknown()).optional(),
}).refine(b => b.tag || b.hierarchy, "Supply an Aseprite tag, a SpellVfx hierarchy or both.");

function checkNode(raw: unknown, depth = 0, spell = false): boolean {
  const node = raw as Record<string, unknown> | null;
  if (depth > 64 || typeof node?.name !== "string" || !node.name.trim() ||
      (node.children != null && !Array.isArray(node.children))) throw new Error("Invalid hierarchy root, children or depth.");
  let hasEmitter = !!node.particleSystem && typeof node.particleSystem === "object" && !Array.isArray(node.particleSystem);
  if (spell && (node.missileView as {enabled?:boolean})?.enabled === true && !!node.spriteRenderer)
    hasEmitter = true;
  if (Array.isArray(node.children)) for (const child of node.children) hasEmitter = checkNode(child, depth + 1, spell) || hasEmitter;
  return hasEmitter;
}

export function checkActorEnvelope(spec: ParticleHierarchySpec) {
  if (Object.hasOwn(spec, "root")) {
    if (spec.schemaVersion !== "1.0" || !["SpellVfx", "OngoingStatus"].includes(spec.effectCategory))
      throw new Error("Keep actorEvents beside a complete hierarchy or supply just {actorEvents}.");
    checkNode(spec.root);
  } else if (Object.keys(spec).some(key => key !== "actorEvents" && key !== "schemaVersion") ||
             (spec.schemaVersion !== undefined && spec.schemaVersion !== "1.0")) {
    throw new Error("Supply just {actorEvents} or a complete hierarchy with actorEvents.");
  }
}

async function checkSheets(textures: ParticleHierarchySpec["inlineTextures"]) {
  if (!Array.isArray(textures)) throw new Error("Expected an array of inlineTextures.");
  const names = new Set<string>();
  for (const sheet of textures) {
    if (typeof sheet?.name !== "string" || !sheet.name.trim() || names.has(sheet.name) ||
        sheet.pixelsPerUnit !== 50 || !Number.isInteger(sheet.gridCols) || sheet.gridCols < 1 ||
        !Number.isInteger(sheet.gridRows) || sheet.gridRows < 1 || !sheet.base64Png ||
        typeof sheet.base64Png !== "string") {
      throw new Error("Use uniquely named 50-PPU PNGs with a positive integer grid.");
    }
    names.add(sheet.name);
    const image = await sharp(Buffer.from(sheet.base64Png, "base64"), {limitInputPixels: 4194304}).metadata();
    if (image.format !== "png" || image.width % sheet.gridCols || image.height % sheet.gridRows) {
      throw new Error("The PNG sheet must divide exactly into whole-pixel cels.");
    }
  }
}

/** One independent effect per hook, with the same native probes as a spell.
 * Never accept a nested event dispatcher or trust stored bytecode. */
export async function prepareActorEvents(raw: unknown, cardKey?: string, probeTargetCardId?: string) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Object.keys(raw).length) {
    throw new Error("Supply a nonempty actorEvents map.");
  }
  const actorEvents: ActorEvents = {};
  const reports: Record<string, LuauValidation> = {};
  for (const [name, value] of Object.entries(raw)) {
    const event = actorEventNames.find(key => key === name);
    if (!event) throw new Error("Unknown actorEvents key. Use " + actorEventNames.join(", ") + ".");
    try {
      const {mode, tag, hierarchy} = binding.parse(value);
      const entry: NonNullable<ActorEvents[typeof event]> = {mode, ...(tag && {tag})};
      if (hierarchy) {
        if (Object.keys(hierarchy).some(k => k.toLowerCase() === "actorevents"))
          throw new Error("No recursive actorEvents are allowed.");
        if (Object.keys(hierarchy).some(k => k.toLowerCase() === "luauscript" && k !== "luauScript"))
          throw new Error("Use the exact field name luauScript.");
        if (hierarchy.schemaVersion !== "1.0" || hierarchy.effectCategory !== "SpellVfx")
          throw new Error("Use a one-shot SpellVfx hierarchy with schemaVersion 1.0.");
        if (!checkNode(hierarchy.root, 0, event === "cast") && hierarchy.luauScript == null)
          throw new Error("The hierarchy needs a particleSystem emitter or a Luau plan.");
        const textures = hierarchy.inlineTextures ?? [];
        const spec = {...hierarchy, inlineTextures: textures} as ParticleHierarchySpec;
        if (spec.luauScript != null && spec.luauScript.apiVersion !== 3)
          throw new Error("Actor programs require apiVersion 3 and plan_launch(ctx,p).");
        await checkSheets(spec.inlineTextures);
        const built = await prepareVfxHierarchy(spec, spec.luauScript, probeTargetCardId, cardKey);
        entry.hierarchy = built.spec;
        if (built.validation) reports[event] = built.validation;
      }
      actorEvents[event] = entry;
    } catch (error) {
      throw new Error("actorEvents." + event + " — " + (error instanceof Error ? error.message : "Invalid binding."));
    }
  }
  return {actorEvents, reports};
}

/** A tool edit replaces the named bindings. Leave other hooks and any independent
 * portrait, cast or status root untouched. Explicit full-card JSON edits can remove hooks. */
export function mergeActorEvents(previous: string | undefined, incoming: ParticleHierarchySpec) {
  checkActorEnvelope(incoming);
  const prior = previous ? JSON.parse(previous) : {};
  if (!incoming.actorEvents || typeof incoming.actorEvents !== "object" || Array.isArray(incoming.actorEvents)
      || !Object.keys(incoming.actorEvents).length) throw new Error("Supply a nonempty actorEvents map.");
  return {
    ...(incoming.root ? {} : prior), ...incoming,
    actorEvents: {...prior.actorEvents, ...incoming.actorEvents},
  };
}
