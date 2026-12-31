import type { CardsMap, ParticleHierarchySpec, Rfc6902PatchOp } from "../../lib/authoring-types";
import { applyRfc6902Patches, getJsonPointerValue, type ProjectEditableState, unescapeJsonPointerSegment } from "./core/rfc6902-patch";
import { checkActorEnvelope, prepareActorEvents } from "./actor-events";
import { compileStatusCompanion, prepareVfxHierarchy } from "./luau-vfx-compiler";

export class VfxValidationError extends Error {}

export async function validateStatusVisualJson(raw: unknown) {
  try {
    if (typeof raw !== "string") throw new Error("Expected statusVisualJson as a JSON string.");
    const spec = JSON.parse(raw);
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new Error("Expected a status visual object.");
    if (Object.keys(spec).some(key => key.toLowerCase() === "luaucompanion" && key !== "luauCompanion")) {
      throw new Error("Use the exact field name luauCompanion.");
    }
    if (spec.luauCompanion == null) return {statusVisualJson: raw, validation: undefined};
    const {compiled, validation} = await compileStatusCompanion(spec.luauCompanion);
    return {statusVisualJson: JSON.stringify({...spec, luauCompanion: compiled}), validation};
  } catch (err) {
    throw new VfxValidationError(err instanceof SyntaxError ? "Invalid status visual JSON." :
      err instanceof Error ? err.message : "Unable to validate the status companion.");
  }
}

export async function validateVfxJson(raw: unknown, cardKey?: string, probeTargetCardId?: string) {
  try {
    if (typeof raw !== "string") throw new Error("Expected particleHierarchyJson as a JSON string.");
    const hierarchy = JSON.parse(raw) as ParticleHierarchySpec;
    if (!hierarchy || typeof hierarchy !== "object" || Array.isArray(hierarchy)) {
      throw new Error("Expected a particle hierarchy object.");
    }
    if (Object.keys(hierarchy).some(key => key.toLowerCase() === "luauscript" && key !== "luauScript")) {
      throw new Error("Use the exact field name luauScript.");
    }
    if (Object.keys(hierarchy).some(key => key.toLowerCase() === "actorevents" && key !== "actorEvents")) {
      throw new Error("Use the exact field name actorEvents.");
    }
    if (Object.hasOwn(hierarchy, "actorEvents")) checkActorEnvelope(hierarchy);
    const {spec, validation} = await prepareVfxHierarchy(hierarchy, hierarchy.luauScript, probeTargetCardId, cardKey);
    if (Object.hasOwn(spec, "actorEvents")) {
      const {actorEvents, reports} = await prepareActorEvents(spec.actorEvents, cardKey, probeTargetCardId);
      return {hierarchyJson: JSON.stringify({...spec, actorEvents}), validation, actorEventValidation: reports};
    }
    return {hierarchyJson: validation ? JSON.stringify(spec) : raw, validation};
  } catch (err) {
    throw new VfxValidationError(err instanceof SyntaxError ? "Invalid particle hierarchy JSON." :
      err instanceof Error ? err.message : "Unable to validate Luau.");
  }
}

// Validate the values actually transmitted to GraphQL, including edits to just
// the art or its JSON string. Never trust a parallel proposed map over patches.
function revisionValidator() {
  // Identical source can take a different branch for each spell_card_id.
  const checked = new Map<string, { input: string; output: string }>();
  const rewrite = async (value: unknown, fields: string[], cardKey = "", property?: string): Promise<unknown> => {
    if (value == null || value === "") return value;
    if (!fields.length) {
      if (property === "statusVisualJson") return (await validateStatusVisualJson(value)).statusVisualJson;
      const previous = checked.get(cardKey);
      if (previous && previous.input === value) return previous.output;
      const { hierarchyJson } = await validateVfxJson(value, cardKey);
      checked.set(cardKey, {input: value as string, output: hierarchyJson});
      return hierarchyJson;
    }
    if (typeof value !== "object" || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    const [key, ...tail] = fields;
    let next = record;
    const keys = key === "*" ? Object.keys(record) : key === "effect" ? effectFields : [key];
    for (const field of keys) {
      if (!Object.hasOwn(record, field)) continue;
      const result = await rewrite(record[field], tail, key === "*" ? field : cardKey, field);
      if (result !== record[field]) next = { ...next, [field]: result };
    }
    return next;
  };
  return rewrite;
}

const effectFields = ["particleHierarchyJson", "statusVisualJson"];
const cardFields = ["*", "cardDesc", "art", "effect"];

export async function validateVfxCards(cards: CardsMap): Promise<CardsMap> {
  return await revisionValidator()(cards, cardFields) as CardsMap;
}

export async function validateVfxPatches(patches: Rfc6902PatchOp[], loadBase?: () => Promise<ProjectEditableState>) {
  const rewrite = revisionValidator();
  const result: Rfc6902PatchOp[] = [];
  let state: ProjectEditableState | undefined;
  let applied = 0;
  for (const patch of patches) {
    const [root, ...fields] = patch.path.slice(1).split("/").map(unescapeJsonPointerSegment);
    if (!["cards_map", "cardsMap"].includes(root) || patch.op === "remove" ||
        !fields.every((part, index) => index === 0 ||
          (index === 3 ? effectFields.includes(part) : cardFields[index] === part))) {
      result.push(patch);
      continue;
    }
    if (patch.op === "copy" || patch.op === "move") {
      const [fromRoot, ...from] = (patch.from ?? "").slice(1).split("/").map(unescapeJsonPointerSegment);
      if (!patch.from || !loadBase || !["cards_map", "cardsMap"].includes(fromRoot) || from.length !== fields.length ||
          !from.every((part, index) => index === 0 || fields[index] === part)) {
        throw new VfxValidationError("Provide the complete card or effect as a value to validate it.");
      }
      // Resolve against the pinned revision plus preceding edits. A copied plan
      // may take a different branch on the destination card. Write exactly the
      // value we checked, even if a concurrent revision changes the source.
      state ??= await loadBase();
      if (applied < result.length) {
        state = applyRfc6902Patches(state, result.slice(applied), {normalizeProjectRoot: true});
        applied = result.length;
      }
      const source = getJsonPointerValue(state, patch.from, true);
      const value = await rewrite(source, cardFields.slice(fields.length), fields[0], fields[3]);
      if (patch.op === "move" && from[0] !== fields[0]) result.push({op: "remove", path: patch.from});
      result.push({op: "add", path: patch.path, value});
    } else {
      result.push({ ...patch, value: await rewrite(patch.value, cardFields.slice(fields.length), fields[0], fields[3]) });
    }
  }
  return result;
}
