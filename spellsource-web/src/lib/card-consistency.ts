import isEqual from "lodash/isEqual";
import {
  METADATA_CARD_TYPES,
  NON_COLLECTIBLE_CARD_TYPES,
  type AuthoringCardEntry,
  type BulkRecodeRow,
  type CardsMap,
  type Rfc6902PatchOp,
} from "./authoring-types";

export interface CardConsistencyResult {
  normalizedCardDesc: AuthoringCardEntry["cardDesc"];
  warnings: string[];
  errors: string[];
  valid: boolean;
}

export interface CardAlignmentFinding {
  severity: "ERROR" | "WARNING";
  code: string;
  message: string;
}

interface KeywordRule {
  pattern: RegExp;
  attribute: string;
  label: string;
}

const KEYWORD_ATTRIBUTE_RULES: KeywordRule[] = [
  { pattern: /^(?:Guard|Taunt)$/i, attribute: "TAUNT", label: "Guard/Taunt" },
  { pattern: /^Elusive$/i, attribute: "UNTARGETABLE_BY_SPELLS", label: "Elusive" },
  { pattern: /^(?:Dash|Rush)$/i, attribute: "RUSH", label: "Dash/Rush" },
  { pattern: /^(?:Dodge|Divine\s+Shield)$/i, attribute: "DIVINE_SHIELD", label: "Dodge/Divine Shield" },
  { pattern: /^(?:Drain|Lifesteal)$/i, attribute: "LIFESTEAL", label: "Drain/Lifesteal" },
  { pattern: /^Reborn$/i, attribute: "REBORN", label: "Reborn" },
  { pattern: /^(?:Charge|Blitz)$/i, attribute: "CHARGE", label: "Charge" },
  { pattern: /^(?:Hidden|Stealth)$/i, attribute: "STEALTH", label: "Hidden/Stealth" },
  { pattern: /^(?:Toxic|Poisonous)$/i, attribute: "POISONOUS", label: "Toxic/Poisonous" },
  { pattern: /^(?:Double\s+Attack|Windfury)$/i, attribute: "WINDFURY", label: "Double Attack/Windfury" },
];

const OPENER_HEADER_RE = /(?:^|[\s.;!?\n])(?:Opener|Battlecry)\s*:/i;
const AFTERMATH_HEADER_RE = /(?:^|[\s.;!?\n])(?:Aftermath|Deathrattle)\s*:/i;
const EFFECT_HEADER_RE =
  /\b(?:Opener|Battlecry|Aftermath|Deathrattle|Combo|Choose\s+One|Finale|Triggered|Whenever|After|Before|When|At\s+the|Inspire|Overkill|Frenzy|Outcast|Quickdraw|Spellburst|Honorable\s+Kill)\b/i;

function stripMarkup(text: string): string {
  return text
    .replace(/<[^>]+>/g, " ")
    .replace(/\[\/?[a-zA-Z0-9=#_-]+\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts standalone keyword rules declared directly on a card (e.g. "Guard, Elusive. Opener: ...")
 * without false-positiving on effect text like "Opener: Give a friendly minion Guard."
 */
function extractDeclaredKeywords(description: string): KeywordRule[] {
  const cleaned = stripMarkup(description);
  if (!cleaned) return [];

  const matched = new Map<string, KeywordRule>();
  const sentences = cleaned.split(/[.!?\n;]+/);
  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;
    // Stop inspecting a sentence if it contains a colon or effect lead-in
    if (sentence.includes(":") || EFFECT_HEADER_RE.test(sentence)) {
      continue;
    }
    const tokens = sentence
      .split(/\s*(?:,|\band\b)\s*/i)
      .map((t) => t.trim())
      .filter(Boolean);
    if (tokens.length === 0) continue;

    const sentenceMatches: KeywordRule[] = [];
    let allTokensAreKeywords = true;
    for (const token of tokens) {
      const rule = KEYWORD_ATTRIBUTE_RULES.find((r) => r.pattern.test(token));
      if (!rule) {
        allTokensAreKeywords = false;
        break;
      }
      sentenceMatches.push(rule);
    }
    if (allTokensAreKeywords) {
      for (const rule of sentenceMatches) {
        matched.set(rule.attribute, rule);
      }
    }
  }
  return Array.from(matched.values());
}

function isNullSpellObj(spell: unknown): boolean {
  if (!spell || typeof spell !== "object" || Array.isArray(spell)) return false;
  const cls = (spell as Record<string, unknown>).class;
  return typeof cls === "string" && (cls === "NullSpell" || cls.endsWith(".NullSpell"));
}

function isTruthyAttribute(attributes: Record<string, unknown>, key: string): boolean {
  const val = attributes[key];
  return val === true || (typeof val === "number" && val !== 0);
}

/**
 * Non-mutating description-vs-implementation alignment linter.
 * Detects:
 * - NullSpell stubs in spell, battlecry.spell, deathrattle, trigger(s), secret, quest
 * - Missing keyword attributes (TAUNT, UNTARGETABLE_BY_SPELLS/Elusive, RUSH, DIVINE_SHIELD, LIFESTEAL, REBORN, etc.)
 * - Mismatched Battlecry/Opener and Deathrattle/Aftermath declarations (missing impl, missing attribute, orphan attribute, wrong slot)
 */
export function lintCardDescriptionAlignment(
  cardKey: string,
  desc: AuthoringCardEntry["cardDesc"] | undefined
): CardAlignmentFinding[] {
  const findings: CardAlignmentFinding[] = [];
  if (!desc) return findings;

  const type = (desc.type || "MINION").toUpperCase();
  const text = desc.description ?? "";
  const attributes: Record<string, unknown> = desc.attributes ?? {};

  // 1. NullSpell stub detection
  const hasAlternateSpellMechanic = Boolean(
    desc.aura ||
      (Array.isArray(desc.auras) && desc.auras.length > 0) ||
      desc.trigger ||
      (Array.isArray(desc.triggers) && desc.triggers.length > 0)
  );
  if (type === "SPELL" && isNullSpellObj(desc.spell) && !hasAlternateSpellMechanic) {
    findings.push({
      severity: "ERROR",
      code: "NULL_SPELL_STUB",
      message: `Card '${cardKey}' uses a NullSpell stub in 'spell'; implement the described effect instead of NullSpell.`,
    });
  }
  if (desc.battlecry && typeof desc.battlecry === "object") {
    const bcSpell =
      "spell" in desc.battlecry ? (desc.battlecry as Record<string, unknown>).spell : desc.battlecry;
    if (isNullSpellObj(bcSpell)) {
      findings.push({
        severity: "ERROR",
        code: "NULL_SPELL_STUB",
        message: `Card '${cardKey}' uses a NullSpell stub in 'battlecry.spell'; implement the described Opener/Battlecry effect.`,
      });
    }
  }
  if (desc.deathrattle) {
    const drSpell =
      typeof desc.deathrattle === "object" && "spell" in desc.deathrattle
        ? (desc.deathrattle as Record<string, unknown>).spell
        : desc.deathrattle;
    if (isNullSpellObj(drSpell)) {
      findings.push({
        severity: "ERROR",
        code: "NULL_SPELL_STUB",
        message: `Card '${cardKey}' uses a NullSpell stub in 'deathrattle'; implement the described Aftermath/Deathrattle effect.`,
      });
    }
  }
  const triggerSlots: Array<{ label: string; value: unknown }> = [
    { label: "trigger", value: desc.trigger },
    { label: "deckTrigger", value: desc.deckTrigger },
    ...(Array.isArray(desc.triggers)
      ? desc.triggers.map((t, i) => ({ label: `triggers[${i}]`, value: t }))
      : []),
    ...(Array.isArray(desc.passiveTriggers)
      ? desc.passiveTriggers.map((t, i) => ({ label: `passiveTriggers[${i}]`, value: t }))
      : []),
    ...(Array.isArray(desc.gameTriggers)
      ? desc.gameTriggers.map((t, i) => ({ label: `gameTriggers[${i}]`, value: t }))
      : []),
  ];
  for (const slot of triggerSlots) {
    if (slot.value && typeof slot.value === "object" && isNullSpellObj((slot.value as Record<string, unknown>).spell)) {
      findings.push({
        severity: "ERROR",
        code: "NULL_SPELL_STUB",
        message: `Card '${cardKey}' uses a NullSpell stub in '${slot.label}.spell'; implement the triggered effect.`,
      });
    }
  }
  if (desc.secret && isNullSpellObj(desc.secret)) {
    findings.push({
      severity: "ERROR",
      code: "NULL_SPELL_STUB",
      message: `Card '${cardKey}' uses a NullSpell stub in 'secret'.`,
    });
  }
  if (desc.quest && isNullSpellObj(desc.quest)) {
    findings.push({
      severity: "ERROR",
      code: "NULL_SPELL_STUB",
      message: `Card '${cardKey}' uses a NullSpell stub in 'quest'.`,
    });
  }

  // 2. Missing keyword attributes (only on MINION, WEAPON, HERO)
  if (type === "MINION" || type === "WEAPON" || type === "HERO") {
    const declaredKeywords = extractDeclaredKeywords(text);
    for (const rule of declaredKeywords) {
      if (!isTruthyAttribute(attributes, rule.attribute)) {
        findings.push({
          severity: "ERROR",
          code: "MISSING_KEYWORD_ATTRIBUTE",
          message: `Card '${cardKey}' declares keyword '${rule.label}' in description but is missing attributes.${rule.attribute} = true.`,
        });
      }
    }
  }

  // 3. Battlecry / Opener alignment
  const hasOpenerText = OPENER_HEADER_RE.test(stripMarkup(text));
  const hasBattlecryImpl = Boolean(
    desc.battlecry ||
      (Array.isArray(desc.chooseOneBattlecries) && desc.chooseOneBattlecries.length > 0)
  );
  const hasBattlecryAttr = isTruthyAttribute(attributes, "BATTLECRY");

  if (hasOpenerText && !hasBattlecryImpl) {
    findings.push({
      severity: "ERROR",
      code: "MISSING_BATTLECRY_IMPL",
      message: `Card '${cardKey}' description declares 'Opener:'/'Battlecry:' but cardDesc.battlecry is missing.`,
    });
  }
  if ((hasOpenerText || hasBattlecryImpl) && !hasBattlecryAttr) {
    findings.push({
      severity: "ERROR",
      code: "MISSING_BATTLECRY_ATTRIBUTE",
      message: `Card '${cardKey}' has an Opener/Battlecry but is missing attributes.BATTLECRY = true.`,
    });
  }
  if (hasBattlecryAttr && !hasBattlecryImpl) {
    findings.push({
      severity: "ERROR",
      code: "ORPHAN_BATTLECRY_ATTRIBUTE",
      message: `Card '${cardKey}' sets attributes.BATTLECRY = true but has no battlecry implementation.`,
    });
  }
  if (hasOpenerText && (type === "MINION" || type === "WEAPON") && desc.spell) {
    findings.push({
      severity: "ERROR",
      code: "BATTLECRY_USES_SPELL_SLOT",
      message: `Card '${cardKey}' declares 'Opener:'/'Battlecry:' on a ${type} but populates 'spell' instead of 'battlecry'.`,
    });
  }

  // 4. Deathrattle / Aftermath alignment
  const hasAftermathText = AFTERMATH_HEADER_RE.test(stripMarkup(text));
  const hasDeathrattleImpl = Boolean(desc.deathrattle);
  const hasDeathrattleAttr = isTruthyAttribute(attributes, "DEATHRATTLES");

  if (hasAftermathText && !hasDeathrattleImpl) {
    findings.push({
      severity: "ERROR",
      code: "MISSING_DEATHRATTLE_IMPL",
      message: `Card '${cardKey}' description declares 'Aftermath:'/'Deathrattle:' but cardDesc.deathrattle is missing.`,
    });
  }
  if ((hasAftermathText || hasDeathrattleImpl) && !hasDeathrattleAttr) {
    findings.push({
      severity: "ERROR",
      code: "MISSING_DEATHRATTLE_ATTRIBUTE",
      message: `Card '${cardKey}' has an Aftermath/Deathrattle but is missing attributes.DEATHRATTLES = true.`,
    });
  }
  if (hasDeathrattleAttr && !hasDeathrattleImpl) {
    findings.push({
      severity: "ERROR",
      code: "ORPHAN_DEATHRATTLE_ATTRIBUTE",
      message: `Card '${cardKey}' sets attributes.DEATHRATTLES = true but has no deathrattle implementation.`,
    });
  }

  return findings;
}

/**
 * Enforces canonical Spellsource CardDesc keyword-to-attribute & structural consistency:
 * - Opener / Battlecry -> battlecry ({ targetSelection?, spell }) + attributes.BATTLECRY: true
 * - Aftermath / Deathrattle -> unwrapped deathrattle SpellDesc + attributes.DEATHRATTLES: true
 * - Guard/Taunt, Dash/Rush, Charge, Dodge/Divine Shield, Hidden/Stealth, Drain/Lifesteal, Toxic/Poisonous, Double Attack/Windfury, Elusive, Reborn -> attributes
 * - NullSpell stub & orphan attribute detection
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
      cardKey.startsWith("tooltip_") ||
      cardKey.startsWith("misc_") ||
      NON_COLLECTIBLE_CARD_TYPES.has(desc.type)
    );
  }

  if (!desc.name || desc.name.trim().length === 0) {
    errors.push(`Card '${cardKey}' is missing a non-empty name.`);
  }

  if (!METADATA_CARD_TYPES.has(desc.type) && desc.type !== "ENCHANTMENT") {
    if (typeof desc.baseManaCost !== "number" || Number.isNaN(desc.baseManaCost)) {
      desc.baseManaCost = 0;
      warnings.push(`Card '${cardKey}' defaulted baseManaCost to 0.`);
    }
  }

  const attributes: Record<string, unknown> = { ...(desc.attributes ?? {}) };
  const text = desc.description ?? "";

  const hasOpenerText = OPENER_HEADER_RE.test(stripMarkup(text));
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

  const hasAftermathText = AFTERMATH_HEADER_RE.test(stripMarkup(text));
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

  if (desc.type === "MINION" || desc.type === "WEAPON" || desc.type === "HERO") {
    for (const rule of extractDeclaredKeywords(text)) {
      if (!isTruthyAttribute(attributes, rule.attribute)) {
        attributes[rule.attribute] = true;
        warnings.push(
          `Synced keyword '${rule.label}' in description -> attributes.${rule.attribute} = true.`
        );
      }
    }
  }

  if (Object.keys(attributes).length > 0) {
    desc.attributes = attributes;
  }

  // Run non-mutating alignment linter on normalized desc to catch NullSpell stubs & orphan attributes
  for (const finding of lintCardDescriptionAlignment(cardKey, desc)) {
    if (finding.severity === "ERROR") {
      if (!errors.includes(finding.message) && !errors.some((e) => e.includes("cardDesc.battlecry is missing") && finding.code === "MISSING_BATTLECRY_IMPL") && !errors.some((e) => e.includes("cardDesc.deathrattle is missing") && finding.code === "MISSING_DEATHRATTLE_IMPL")) {
        errors.push(finding.message);
      }
    } else if (!warnings.includes(finding.message)) {
      warnings.push(finding.message);
    }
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
    desc.collectible = !NON_COLLECTIBLE_CARD_TYPES.has(desc.type);
  }

  // Warn if any spell modifies a RESERVED_* bookkeeping attribute without an explicit
  // enchantment description (or dynamicDescription on the card), so raw internal names
  // never leak into player-facing banners.
  const hasDynamicDesc = Array.isArray(desc.dynamicDescription) && desc.dynamicDescription.length > 0;
  const checkReservedSpell = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) checkReservedSpell(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    const cls = typeof obj.class === "string" ? obj.class : "";
    const attr = typeof obj.attribute === "string" ? obj.attribute : "";
    if (
      (cls === "ModifyAttributeSpell" || cls === "AddAttributeSpell") &&
      attr.startsWith("RESERVED_") &&
      !(typeof obj.description === "string" && obj.description.trim().length > 0) &&
      !hasDynamicDesc
    ) {
      warnings.push(
        `Card '${cardKey}' uses ${cls} on internal attribute '${attr}' without a 'description' on the spell (or 'dynamicDescription' on the card). Add an explicit 'name' + 'description' so players see readable enchantment text.`
      );
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === "object") checkReservedSpell(v);
    }
  };
  checkReservedSpell(desc.spell);
  checkReservedSpell(desc.battlecry);
  checkReservedSpell(desc.deathrattle);
  checkReservedSpell(desc.trigger);
  checkReservedSpell(desc.triggers);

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
