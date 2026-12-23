import {revisionCards} from "../../../lib/revision-cards";
import type {
  CardsMap,
  Rfc6902PatchOp,
  RogueEncounterSpec,
  TestsMap,
} from "../../../lib/authoring-types";

export function escapeJsonPointerSegment(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

export function unescapeJsonPointerSegment(segment: string): string {
  return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

function parsePointer(pointer: string): string[] {
  if (pointer === "") return [];
  if (/~([^01]|$)/.test(pointer)) throw new Error("Invalid JSON Pointer escape.");
  if (!pointer.startsWith("/")) {
    throw new Error(`Invalid JSON Pointer '${pointer}' (must be empty or start with '/').`);
  }
  return pointer.slice(1).split("/").map(unescapeJsonPointerSegment);
}

function normalizeRootSegment(seg: string): string {
  if (seg === "cards_map") return "cardsMap";
  if (seg === "encounter_spec") return "encounterSpec";
  if (seg === "tests_map") return "testsMap";
  return seg;
}

function cloneJson<T>(val: T): T {
  return val === undefined ? val : (JSON.parse(JSON.stringify(val)) as T);
}

export function getJsonPointerValue(root: unknown, pointer: string, normalizeProjectRoot = false): unknown {
  const segments = parsePointer(pointer);
  if (segments.length === 0) return cloneJson(root);
  if (normalizeProjectRoot && segments.length > 0) {
    segments[0] = normalizeRootSegment(segments[0]);
  }
  let cur: unknown = root;
  for (const seg of segments) {
    if (cur === null || cur === undefined || typeof cur !== "object") {
      throw new Error(`JSON Pointer '${pointer}' target does not exist.`);
    }
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9][0-9]*)$/.test(seg)) {
        throw new Error(`Invalid array index '${seg}' in JSON Pointer '${pointer}'.`);
      }
      const idx = Number(seg);
      if (idx < 0 || idx >= cur.length) {
        throw new Error(`Array index ${idx} out of bounds in JSON Pointer '${pointer}'.`);
      }
      cur = cur[idx];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, seg)) {
        throw new Error(`Property '${seg}' not found in JSON Pointer '${pointer}'.`);
      }
      cur = (cur as Record<string, unknown>)[seg];
    }
  }
  return cloneJson(cur);
}

function resolveParent(
  root: unknown,
  segments: string[],
  pointer: string,
  autoVivify = false
): { parent: Record<string, unknown> | unknown[]; key: string } {
  let cur: unknown = root;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (cur === null || cur === undefined || typeof cur !== "object") {
      throw new Error(`Missing parent in JSON Patch: ${pointer}`);
    }
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9][0-9]*)$/.test(seg)) {
        throw new Error(`Invalid array index in JSON Patch: ${pointer}`);
      }
      const idx = Number(seg);
      if (idx < 0 || idx >= cur.length) {
        throw new Error(`Invalid array index in JSON Patch: ${pointer}`);
      }
      cur = cur[idx];
    } else {
      const obj = cur as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(obj, seg) || obj[seg] === null || obj[seg] === undefined) {
        if (autoVivify) {
          obj[seg] = {};
        } else {
          throw new Error(`Missing parent in JSON Patch: ${pointer}`);
        }
      }
      cur = obj[seg];
    }
  }
  if (cur === null || cur === undefined || typeof cur !== "object") {
    throw new Error(`Missing target container in JSON Patch: ${pointer}`);
  }
  return { parent: cur as Record<string, unknown> | unknown[], key: segments[segments.length - 1] };
}

/**
 * Applies full RFC 6902 JSON Patch (`add` | `replace` | `remove` | `copy` | `move`)
 * immutably onto an arbitrary JSON document.
 */
export function applyRfc6902Patches<T>(
  document: T,
  patches: readonly Rfc6902PatchOp[],
  options?: { normalizeProjectRoot?: boolean; autoVivifyParents?: boolean }
): T {
  let current: unknown = cloneJson(document);
  const normalizeRoot = Boolean(options?.normalizeProjectRoot);
  const autoVivify = Boolean(options?.autoVivifyParents);

  for (const patch of patches) {
    const segments = parsePointer(patch.path);
    if (normalizeRoot && segments.length > 0) {
      segments[0] = normalizeRootSegment(segments[0]);
    }

    if (patch.op === "copy") {
      if (!patch.from) {
        throw new Error(`RFC 6902 'copy' operation requires 'from' pointer (target: ${patch.path}).`);
      }
      const copied = getJsonPointerValue(current, patch.from, normalizeRoot);
      current = applyRfc6902Patches(
        current,
        [{ op: "add", path: patch.path, value: copied }],
        options
      );
      continue;
    }

    if (patch.op === "move") {
      if (!patch.from) {
        throw new Error(`RFC 6902 'move' operation requires 'from' pointer (target: ${patch.path}).`);
      }
      const moved = getJsonPointerValue(current, patch.from, normalizeRoot);
      const source = parsePointer(patch.from);
      if (normalizeRoot) source[0] = normalizeRootSegment(source[0]);
      if (source.every((segment,index)=>segment === segments[index])) {
        if (source.length === segments.length) continue;
        throw new Error(`RFC 6902 'move' cannot move '${patch.from}' into its own descendant '${patch.path}'.`);
      }
      const afterRemove = applyRfc6902Patches(
        current,
        [{ op: "remove", path: patch.from }],
        options
      );
      current = applyRfc6902Patches(
        afterRemove,
        [{ op: "add", path: patch.path, value: moved }],
        options
      );
      continue;
    }

    if (segments.length === 0) {
      if (patch.op === "remove") {
        throw new Error("Cannot remove root JSON document.");
      }
      current = cloneJson(patch.value);
      continue;
    }

    const { parent, key } = resolveParent(current, segments, patch.path, autoVivify && patch.op === "add");
    const clonedVal = patch.op === "remove" ? undefined : cloneJson(patch.value ?? null);

    if (Array.isArray(parent)) {
      const append = key === "-" && patch.op === "add";
      const index = append ? parent.length : Number(key);
      if (!append && !/^(0|[1-9][0-9]*)$/.test(key)) {
        throw new Error(`Invalid array index in JSON Patch: ${patch.path}`);
      }
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index > parent.length ||
        (index === parent.length && patch.op !== "add")
      ) {
        throw new Error(`Invalid array index in JSON Patch: ${patch.path}`);
      }
      if (patch.op === "remove") {
        parent.splice(index, 1);
      } else if (patch.op === "add") {
        parent.splice(index, 0, clonedVal);
      } else {
        parent[index] = clonedVal;
      }
    } else {
      if (patch.op !== "add" && !Object.prototype.hasOwnProperty.call(parent, key)) {
        throw new Error(`Missing target in JSON Patch: ${patch.path}`);
      }
      if (patch.op === "remove") {
        delete parent[key];
      } else {
        Object.defineProperty(parent, key, {
          value: clonedVal,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
  }

  return current as T;
}

export interface ProjectEditableState {
  cardsMap: CardsMap;
  encounterSpec: RogueEncounterSpec | null;
  testsMap: TestsMap;
}

// Run this on the actual outgoing operations too. The server applies patches in
// preference to proposedCardsMap, even when the preview has already been normalized.
export function cardEntryPatches(patches: readonly Rfc6902PatchOp[]): Rfc6902PatchOp[] {
  return patches.map(patch => {
    if (patch.op !== "add" && patch.op !== "replace") return patch;
    const [root, key, ...nested] = parsePointer(patch.path);
    if (normalizeRootSegment(root) !== "cardsMap" || nested.length) return patch;
    const input = key === undefined ? patch.value : {[key]: patch.value};
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a cards map or card entry.");
    const cards = revisionCards(input);
    assertCardEntries(cards);
    return {...patch, value: key === undefined ? cards : cards[key]};
  });
}

function assertCardEntries(cards: CardsMap) {
  for (const [key, entry] of Object.entries(cards)) {
    if (!entry?.cardDesc || typeof entry.cardDesc !== "object" || Array.isArray(entry.cardDesc)) {
      throw new Error(`Card ${key} requires a cardDesc object. Patch /cards_map/${escapeJsonPointerSegment(key)}/cardDesc for individual fields.`);
    }
  }
}

export function applyProjectStatePatches(
  state: ProjectEditableState,
  patches: readonly Rfc6902PatchOp[]
): ProjectEditableState {
  for (const patch of patches) {
    for (const path of [patch.path, ...(patch.op==="copy" || patch.op==="move" ? [patch.from] : [])]) {
      if (!path || !["cardsMap","testsMap","encounterSpec"].includes(normalizeRootSegment(parsePointer(path)[0])))
        throw new Error("Expected an editable project path.");
    }
    if ((patch.op==="replace" || patch.op==="add") && patch.value===undefined)
      throw new Error("Missing project operation value.");
  }
  const result = applyRfc6902Patches(
    {
      cardsMap: state.cardsMap ?? {},
      encounterSpec: state.encounterSpec ?? null,
      testsMap: state.testsMap ?? {},
    },
    cardEntryPatches(patches),
    { normalizeProjectRoot: true, autoVivifyParents: false }
  );
  for (const map of [result.cardsMap,result.testsMap]) {
    if (!map || typeof map !== "object" || Array.isArray(map)) throw new Error("Project requires cards and tests maps.");
  }
  assertCardEntries(result.cardsMap);
  return {...result,encounterSpec:result.encounterSpec ?? null};
}
