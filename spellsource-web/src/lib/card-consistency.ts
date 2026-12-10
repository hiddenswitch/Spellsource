import isEqual from "lodash/isEqual";
import type {
  AuthoringCardEntry,
  BulkRecodeRow,
  CardsMap,
  Rfc6902PatchOp,
} from "./authoring-types";

export interface CardConsistencyResult {
  normalizedCardDesc: AuthoringCardEntry["cardDesc"];
  warnings: string[];
  errors: string[];
  valid: boolean;
}

interface KeywordRule {
  pattern: RegExp;
  attribute: string;
  label: string;
}

const KEYWORD_ATTRIBUTE_RULES: KeywordRule[] = [
  { pattern: /\bGuard\b/i, attribute: "TAUNT", label: "Guard" },
  { pattern: /\bDash\b/i, attribute: "RUSH", label: "Dash" },
  { pattern: /\bCharge\b/i, attribute: "CHARGE", label: "Charge" },
  { pattern: /\bDodge\b/i, attribute: "DIVINE_SHIELD", label: "Dodge" },
  { pattern: /\bHidden\b/i, attribute: "STEALTH", label: "Hidden" },
  { pattern: /\bDrain\b/i, attribute: "LIFESTEAL", label: "Drain" },
  { pattern: /\bToxic\b/i, attribute: "POISONOUS", label: "Toxic" },
  { pattern: /\b(?:Double Attack|Windfury)\b/i, attribute: "WINDFURY", label: "Double Attack" },
  { pattern: /\bElusive\b/i, attribute: "UNTARGETABLE_BY_SPELLS", label: "Elusive" },
];

/**
 * Enforces canonical Spellsource CardDesc keyword-to-attribute & structural consistency:
 * - Opener -> battlecry ({ targetSelection?, spell }) + attributes.BATTLECRY: true
 * - Aftermath -> unwrapped deathrattle SpellDesc + attributes.DEATHRATTLES: true
 * - Guard / Dash / Charge / Dodge / Hidden / Drain / Toxic / Double Attack / Elusive -> attributes
 * - CardType stat slot checks (MINION, WEAPON, SPELL, HERO, HERO_POWER, CLASS, ENCHANTMENT)
 */
export function validateAndNormalizeCardDesc(
  cardKey: string,
  input: AuthoringCardEntry["cardDesc"]
): CardConsistencyResult {
  const warnings: string[] = [];
  const errors: string[] = [];

  const desc: AuthoringCardEntry["cardDesc"] = JSON.parse(JSON.stringify(input ?? {}));
  desc.type = (desc.type || "MINION").toUpperCase();
  desc.heroClass = (desc.heroClass || "ANY").toUpperCase();
  desc.rarity = (desc.rarity || "COMMON").toUpperCase();
  desc.fileFormatVersion = desc.fileFormatVersion ?? 1;

  if (desc.collectible === undefined) {
    desc.collectible = !(
      cardKey.startsWith("token_") ||
      cardKey.startsWith("enchantment_") ||
      desc.type === "ENCHANTMENT"
    );
  }

  if (!desc.name || desc.name.trim().length === 0) {
    errors.push(`Card '${cardKey}' is missing a non-empty name.`);
  }

  if (desc.type !== "CLASS" && desc.type !== "FORMAT" && desc.type !== "ENCHANTMENT") {
    if (typeof desc.baseManaCost !== "number" || Number.isNaN(desc.baseManaCost)) {
      desc.baseManaCost = 0;
      warnings.push(`Card '${cardKey}' defaulted baseManaCost to 0.`);
    }
  }

  const attributes: Record<string, unknown> = { ...(desc.attributes ?? {}) };
  const text = desc.description ?? "";

  const hasOpenerText = /\bOpener\s*:/i.test(text);
  if (desc.battlecry) {
    // Ensure battlecry is an OpenerDesc { targetSelection, spell } rather than a bare SpellDesc
    if (
      typeof desc.battlecry === "object" &&
      !("spell" in desc.battlecry) &&
      "class" in desc.battlecry
    ) {
      desc.battlecry = {
        targetSelection: "NONE",
        spell: { ...desc.battlecry },
      };
      warnings.push(`Wrapped bare SpellDesc on '${cardKey}.battlecry' into OpenerDesc.spell.`);
    }
    if (attributes.BATTLECRY !== true) {
      attributes.BATTLECRY = true;
      warnings.push(`Added attributes.BATTLECRY = true to '${cardKey}' to match battlecry.`);
    }
  } else if (hasOpenerText) {
    errors.push(
      `Card '${cardKey}' description contains 'Opener:' but cardDesc.battlecry is missing.`
    );
  }

  const hasAftermathText = /\bAftermath\s*:/i.test(text);
  if (desc.deathrattle) {
    // Canonical CardDesc rule: deathrattle is an UNWRAPPED SpellDesc (unlike battlecry!)
    if (
      typeof desc.deathrattle === "object" &&
      "spell" in desc.deathrattle &&
      !("class" in desc.deathrattle) &&
      typeof desc.deathrattle.spell === "object" &&
      desc.deathrattle.spell !== null
    ) {
      desc.deathrattle = { ...(desc.deathrattle.spell as Record<string, unknown>) };
      warnings.push(
        `Unwrapped '${cardKey}.deathrattle.spell' into canonical bare SpellDesc on deathrattle.`
      );
    }
    if (attributes.DEATHRATTLES !== true) {
      attributes.DEATHRATTLES = true;
      warnings.push(
        `Added attributes.DEATHRATTLES = true to '${cardKey}' to match deathrattle.`
      );
    }
  } else if (hasAftermathText) {
    errors.push(
      `Card '${cardKey}' description contains 'Aftermath:' but cardDesc.deathrattle is missing.`
    );
  }

  for (const rule of KEYWORD_ATTRIBUTE_RULES) {
    if (rule.pattern.test(text) && attributes[rule.attribute] !== true) {
      attributes[rule.attribute] = true;
      warnings.push(
        `Synced keyword '${rule.label}' in description -> attributes.${rule.attribute} = true.`
      );
    }
  }

  if (Object.keys(attributes).length > 0) {
    desc.attributes = attributes;
  }

  if (desc.type === "MINION") {
    if (typeof desc.baseAttack !== "number") {
      errors.push(`MINION '${cardKey}' requires numeric baseAttack.`);
    }
    if (typeof desc.baseHp !== "number" || desc.baseHp <= 0) {
      errors.push(`MINION '${cardKey}' requires positive numeric baseHp.`);
    }
  } else if (desc.type === "WEAPON") {
    if (typeof desc.damage !== "number") {
      if (typeof desc.baseAttack === "number") {
        desc.damage = desc.baseAttack;
      } else {
        errors.push(`WEAPON '${cardKey}' requires numeric damage.`);
      }
    }
    if (typeof desc.durability !== "number" || desc.durability <= 0) {
      if (typeof desc.baseHp === "number" && desc.baseHp > 0) {
        desc.durability = desc.baseHp;
      } else {
        errors.push(`WEAPON '${cardKey}' requires positive numeric durability.`);
      }
    }
  } else if (desc.type === "SPELL") {
    if (!desc.spell && !desc.secret && !desc.quest && !desc.aura) {
      errors.push(`SPELL '${cardKey}' requires a 'spell', 'secret', or 'quest' definition.`);
    }
  }

  if (!desc.set) {
    desc.set = "CUSTOM";
  }
  if (typeof desc.fileFormatVersion !== "number") {
    desc.fileFormatVersion = 1;
  }
  if (typeof desc.collectible !== "boolean") {
    desc.collectible =
      desc.type !== "HERO" && desc.type !== "HERO_POWER" && desc.type !== "ENCHANTMENT";
  }

  return {
    normalizedCardDesc: desc,
    warnings,
    errors,
    valid: errors.length === 0,
  };
}

export interface StagedSpreadsheetEditMap {
  [cardKey: string]: BulkRecodeRow;
}

/**
 * Pure local staging helper for Spreadsheet Bulk Editor:
 * Tracks dirty description/stat edits locally with ZERO network or LLM calls!
 * Flags `needsLlmRecode = true` ONLY when `description` changes (or a brand-new row is added
 * without an executable spell/mechanic).
 */
export function stageSpreadsheetRowEdit(
  currentStaged: StagedSpreadsheetEditMap,
  cardKey: string,
  originalCardDesc: AuthoringCardEntry["cardDesc"] | undefined,
  patch: Partial<AuthoringCardEntry["cardDesc"]>
): StagedSpreadsheetEditMap {
  const base: AuthoringCardEntry["cardDesc"] = originalCardDesc
    ? JSON.parse(JSON.stringify(originalCardDesc))
    : {
        name: cardKey,
        type: "MINION",
        heroClass: "ANY",
        rarity: "COMMON",
        baseManaCost: 1,
        baseAttack: 1,
        baseHp: 1,
        description: "",
        collectible: true,
        fileFormatVersion: 1,
      };

  const existing = currentStaged[cardKey];
  const mergedEdits: Partial<AuthoringCardEntry["cardDesc"]> = {
    ...(existing?.editedFields ?? {}),
    ...patch,
  };

  // Check if all edited fields match originalCardDesc -> drop from dirty map!
  const changedKeys = (Object.keys(mergedEdits) as (keyof typeof mergedEdits)[]).filter(
    (k) => JSON.stringify(mergedEdits[k]) !== JSON.stringify(base[k])
  );

  const next = { ...currentStaged };
  if (changedKeys.length === 0 && originalCardDesc !== undefined) {
    delete next[cardKey];
    return next;
  }

  const descriptionChanged =
    mergedEdits.description !== undefined &&
    (mergedEdits.description ?? "").trim() !== (base.description ?? "").trim();

  const isNewTextCard =
    originalCardDesc === undefined && Boolean((mergedEdits.description ?? "").trim());

  next[cardKey] = {
    cardKey,
    originalCardDesc: base,
    editedFields: mergedEdits,
    needsLlmRecode: descriptionChanged || isNewTextCard,
    approved: true,
  };
  return next;
}

export function countRowsNeedingLlmRecode(staged: StagedSpreadsheetEditMap): number {
  return Object.values(staged).filter((row) => row.needsLlmRecode).length;
}

function escapeJsonPointer(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

/**
 * Generates RFC 6902 JSON Patches and the resulting `CardsMap` for approved rows
 * in a bulk recode batch (unchecked rows stay untouched at their base state!).
 */
export function buildBatchApplyPatches(
  baseCardsMap: CardsMap,
  batchRows: BulkRecodeRow[],
  approvedCardKeys: ReadonlySet<string>
): { patches: Rfc6902PatchOp[]; nextCardsMap: CardsMap } {
  const patches: Rfc6902PatchOp[] = [];
  const nextCardsMap: CardsMap = JSON.parse(JSON.stringify(baseCardsMap));

  for (const row of batchRows) {
    if (!approvedCardKeys.has(row.cardKey)) {
      continue;
    }
    const candidateDesc = row.proposedCardDesc ?? {
      ...row.originalCardDesc,
      ...row.editedFields,
    };
    const { normalizedCardDesc } = validateAndNormalizeCardDesc(row.cardKey, candidateDesc);
    const pointerKey = escapeJsonPointer(row.cardKey);
    const existingEntry = baseCardsMap[row.cardKey];

    if (existingEntry) {
      patches.push({
        op: "replace",
        path: `/cards_map/${pointerKey}/cardDesc`,
        value: normalizedCardDesc,
      });
      nextCardsMap[row.cardKey] = {
        ...existingEntry,
        cardDesc: normalizedCardDesc,
        dirtyDescriptionOnly: false,
      };
    } else {
      const newEntry: AuthoringCardEntry = {
        cardKey: row.cardKey,
        cardDesc: normalizedCardDesc,
        dirtyDescriptionOnly: false,
      };
      patches.push({
        op: "add",
        path: `/cards_map/${pointerKey}`,
        value: newEntry,
      });
      nextCardsMap[row.cardKey] = newEntry;
    }
  }

  return { patches, nextCardsMap };
}

/**
 * Generates inverse RFC 6902 JSON Patches restoring `baseCardsMap` for all `batchCardKeys`
 * while preserving unrelated edits made to other cards in `currentCardsMap`.
 */
export function buildBatchRevertPatches(
  currentCardsMap: CardsMap,
  baseCardsMap: CardsMap,
  batchCardKeys: readonly string[]
): { patches: Rfc6902PatchOp[]; revertedCardsMap: CardsMap } {
  const patches: Rfc6902PatchOp[] = [];
  const revertedCardsMap: CardsMap = JSON.parse(JSON.stringify(currentCardsMap));

  for (const cardKey of batchCardKeys) {
    const pointerKey = escapeJsonPointer(cardKey);
    const baseEntry = baseCardsMap[cardKey];
    const currentEntry = currentCardsMap[cardKey];

    if (baseEntry && currentEntry) {
      patches.push({
        op: "replace",
        path: `/cards_map/${pointerKey}`,
        value: JSON.parse(JSON.stringify(baseEntry)),
      });
      revertedCardsMap[cardKey] = JSON.parse(JSON.stringify(baseEntry));
    } else if (!baseEntry && currentEntry) {
      patches.push({
        op: "remove",
        path: `/cards_map/${pointerKey}`,
      });
      delete revertedCardsMap[cardKey];
    } else if (baseEntry && !currentEntry) {
      patches.push({
        op: "add",
        path: `/cards_map/${pointerKey}`,
        value: JSON.parse(JSON.stringify(baseEntry)),
      });
      revertedCardsMap[cardKey] = JSON.parse(JSON.stringify(baseEntry));
    }
  }

  return { patches, revertedCardsMap };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Mirror apply_revision_delta: arrays are whole values, objects merge by changed key.
function applyRevisionDelta(base: unknown, proposal: unknown, head: unknown): unknown {
  if (isEqual(proposal, base)) return head;
  if (!isObject(proposal) || !isObject(head)) return proposal;
  const old = isObject(base) ? base : {};
  const result: Record<string, unknown> = Object.assign(Object.create(null), head);
  for (const key of new Set([...Object.keys(old), ...Object.keys(proposal)])) {
    if (!Object.prototype.hasOwnProperty.call(proposal, key)) {
      delete result[key];
    } else if (!isEqual(proposal[key], old[key])) {
      result[key] = applyRevisionDelta(old[key], proposal[key], head[key]);
    }
  }
  return result;
}

export function mergeCardEdits(base: CardsMap, proposal: CardsMap, head: CardsMap): CardsMap {
  return applyRevisionDelta(base, proposal, head) as CardsMap;
}
