import type { AuthoringCardDesc, CardsMap } from "../../../lib/authoring-types";
import { extractSpellClasses, getBuiltInCatalogueCards, matchesCardFilter } from "./catalogue-loader";

export interface DesignSkeletonSlot {
  heroClass: string;
  rarity: string;
  cardType: string;
  manaBucket: string;
  count: number;
  cardKeys: string[];
}

export interface NwoFlaggedCommon {
  cardKey: string;
  name: string;
  wordCount: number;
  astDepth: number;
  flags: string[];
  recommendation: string;
}

export interface StatBudgetBenchmarkEntry {
  cardKey: string;
  name: string;
  manaCost: number;
  actualStats: number;
  vanillaBudget: number;
  keywordBonusEstimate: number;
  deltaFromVanilla: number;
  verdict: "UNDERSTATED" | "ON_CURVE" | "PUSHED";
}

export interface DiscoverPoolAuditEntry {
  cardKey: string;
  name: string;
  filterSummary: Record<string, unknown>;
  poolSize: number;
  sampleCandidateIds: string[];
  selfIncludedInPool: boolean;
  sufficientBreadth: boolean;
  zeroSelfRecursion: boolean;
}

export interface CycleSymmetryGroup {
  groupLabel: string;
  cardKeys: string[];
  heroClasses: string[];
  rarities: string[];
  manaCosts: number[];
  symmetric: boolean;
  notes: string[];
}

export interface CcgDesignAnalyticsReport {
  totalCards: number;
  collectibleCards: number;
  tokenOrUncollectibleCards: number;
  skeleton: {
    slots: DesignSkeletonSlot[];
    byClass: Record<string, number>;
    byRarity: Record<string, number>;
    byType: Record<string, number>;
    manaCurve: Record<string, number>;
  };
  asfan: {
    packSize: number;
    raritySlotExpectation: Record<string, number>;
    keywordAsfan: Record<string, number>;
    tribeAsfan: Record<string, number>;
    customThemeAsfan: Record<string, number>;
  };
  nwoCommonComplexity: {
    passed: boolean;
    totalCommonsChecked: number;
    flaggedCommons: NwoFlaggedCommon[];
  };
  cycleSymmetry: CycleSymmetryGroup[];
  team5Audit: {
    heroClassCompleteness: {
      hasClassCard: boolean;
      hasHeroCard: boolean;
      hasTwoManaHeroPower: boolean;
      collectibleSkeletonCount: number;
    };
    synergyPackage: {
      enablerCardKeys: string[];
      payoffCardKeys: string[];
      enablerCount: number;
      payoffCount: number;
      enablerToPayoffRatio: number;
      healthyRatio: boolean;
    };
    statBudgetBenchmarks: StatBudgetBenchmarkEntry[];
    discoverAndTokenPools: {
      allHealthy: boolean;
      discoverAudits: DiscoverPoolAuditEntry[];
      unresolvedTokenRefs: Array<{ sourceCardKey: string; referencedCardId: string }>;
    };
  };
}

const TRACKED_KEYWORDS = [
  "OPENER",
  "AFTERMATH",
  "GUARD",
  "DASH",
  "CHARGE",
  "DODGE",
  "HIDDEN",
  "DRAIN",
  "TOXIC",
  "DISCOVER",
  "ELUSIVE",
  "WINDFURY",
];

function measureAstDepth(node: unknown, current = 0): number {
  if (!node || typeof node !== "object") return current;
  if (Array.isArray(node)) {
    let max = current;
    for (const item of node) {
      max = Math.max(max, measureAstDepth(item, current + 1));
    }
    return max;
  }
  let max = current + 1;
  for (const val of Object.values(node as Record<string, unknown>)) {
    if (val && typeof val === "object") {
      max = Math.max(max, measureAstDepth(val, current + 1));
    }
  }
  return max;
}

function countRulesWords(description?: string): number {
  if (!description) return 0;
  const cleaned = description.replace(/[$#*[\]]/g, " ").trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function cardHasKeyword(desc: AuthoringCardDesc, keyword: string): boolean {
  const kw = keyword.toUpperCase();
  const text = (desc.description ?? "").toUpperCase();
  const attrs = desc.attributes ?? {};
  if (kw === "OPENER") return Boolean(desc.battlecry || attrs.BATTLECRY || text.includes("OPENER:"));
  if (kw === "AFTERMATH") return Boolean(desc.deathrattle || attrs.DEATHRATTLES || text.includes("AFTERMATH:"));
  if (kw === "GUARD") return Boolean(attrs.TAUNT || /\bGUARD\b/.test(text));
  if (kw === "DASH") return Boolean(attrs.RUSH || /\bDASH\b/.test(text));
  if (kw === "CHARGE") return Boolean(attrs.CHARGE || /\bCHARGE\b/.test(text));
  if (kw === "DODGE") return Boolean(attrs.DIVINE_SHIELD || /\bDODGE\b/.test(text));
  if (kw === "HIDDEN") return Boolean(attrs.STEALTH || /\bHIDDEN\b/.test(text));
  if (kw === "DRAIN") return Boolean(attrs.LIFESTEAL || /\bDRAIN\b/.test(text));
  if (kw === "TOXIC") return Boolean(attrs.POISONOUS || /\bTOXIC\b/.test(text));
  if (kw === "ELUSIVE") return Boolean(attrs.UNTARGETABLE_BY_SPELLS || /\bELUSIVE\b/.test(text));
  if (kw === "WINDFURY") return Boolean(attrs.WINDFURY || /\b(?:DOUBLE ATTACK|WINDFURY)\b/.test(text));
  if (kw === "DISCOVER") return text.includes("DISCOVER") || extractSpellClasses(desc).has("DiscoverSpell");
  return text.includes(kw);
}

function findSpellNodesByClass(
  node: unknown,
  targetClassName: string,
  results: Record<string, unknown>[] = []
): Record<string, unknown>[] {
  if (!node || typeof node !== "object") return results;
  if (Array.isArray(node)) {
    for (const item of node) findSpellNodesByClass(item, targetClassName, results);
    return results;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.class === "string" && obj.class.endsWith(targetClassName)) {
    results.push(obj);
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object") {
      findSpellNodesByClass(val, targetClassName, results);
    }
  }
  return results;
}

function collectReferencedCardIds(node: unknown, refs = new Set<string>()): Set<string> {
  if (!node || typeof node !== "object") return refs;
  if (Array.isArray(node)) {
    for (const item of node) collectReferencedCardIds(item, refs);
    return refs;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.card === "string" && obj.card.trim()) {
    refs.add(obj.card.trim());
  }
  if (typeof obj.heroPower === "string" && obj.heroPower.trim()) {
    refs.add(obj.heroPower.trim());
  }
  if (Array.isArray(obj.cards)) {
    for (const c of obj.cards) {
      if (typeof c === "string" && c.trim()) refs.add(c.trim());
    }
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object") collectReferencedCardIds(val, refs);
  }
  return refs;
}

export function computeCcgDesignAnalytics(
  cardsMap: CardsMap,
  options?: {
    themes?: string[];
    cycleCardKeys?: string[];
    publishedOverlay?: Record<string, AuthoringCardDesc>;
    packSize?: number;
  }
): CcgDesignAnalyticsReport {
  const entries = Object.entries(cardsMap);
  const collectibleEntries = entries.filter(([, e]) => {
    const t = (e.cardDesc.type || "MINION").toUpperCase();
    return e.cardDesc.collectible !== false && t !== "CLASS" && t !== "HERO" && t !== "HERO_POWER" && t !== "FORMAT";
  });

  const byClass: Record<string, number> = {};
  const byRarity: Record<string, number> = {};
  const byType: Record<string, number> = {};
  const manaCurve: Record<string, number> = {
    "0": 0,
    "1": 0,
    "2": 0,
    "3": 0,
    "4": 0,
    "5": 0,
    "6": 0,
    "7+": 0,
  };
  const slotMap = new Map<string, DesignSkeletonSlot>();

  for (const [cardKey, entry] of collectibleEntries) {
    const d = entry.cardDesc;
    const hc = (d.heroClass || "ANY").toUpperCase();
    const rar = (d.rarity || "COMMON").toUpperCase();
    const tp = (d.type || "MINION").toUpperCase();
    const cost = Math.max(0, Math.floor(d.baseManaCost ?? 0));
    const manaBucket = cost >= 7 ? "7+" : String(cost);

    byClass[hc] = (byClass[hc] ?? 0) + 1;
    byRarity[rar] = (byRarity[rar] ?? 0) + 1;
    byType[tp] = (byType[tp] ?? 0) + 1;
    manaCurve[manaBucket] = (manaCurve[manaBucket] ?? 0) + 1;

    const slotKey = `${hc}|${rar}|${tp}|${manaBucket}`;
    const existing = slotMap.get(slotKey);
    if (existing) {
      existing.count += 1;
      existing.cardKeys.push(cardKey);
    } else {
      slotMap.set(slotKey, {
        heroClass: hc,
        rarity: rar,
        cardType: tp,
        manaBucket,
        count: 1,
        cardKeys: [cardKey],
      });
    }
  }

  // ASFAN (Expected cards with mechanic per 5-card Spellsource pack / draw window)
  const packSize = options?.packSize ?? 5;
  const raritySlotExpectation: Record<string, number> = {
    COMMON: Number((packSize * 0.7).toFixed(3)),
    FREE: Number((packSize * 0.7).toFixed(3)),
    RARE: Number((packSize * 0.22).toFixed(3)),
    EPIC: Number((packSize * 0.06).toFixed(3)),
    LEGENDARY: Number((packSize * 0.02).toFixed(3)),
  };

  const computeAsfanForPredicate = (pred: (desc: AuthoringCardDesc) => boolean): number => {
    if (collectibleEntries.length === 0) return 0;
    const presentRarities = new Set(
      collectibleEntries.map(([, e]) => (e.cardDesc.rarity || "COMMON").toUpperCase())
    );
    // If single-rarity pool (e.g. all signpost Rares), use direct draw-window expectation packSize * (matches / N)
    if (presentRarities.size <= 1) {
      const matches = collectibleEntries.filter(([, e]) => pred(e.cardDesc)).length;
      return Number(((packSize * matches) / collectibleEntries.length).toFixed(4));
    }

    let expected = 0;
    let activeWeightSum = 0;
    for (const rar of ["COMMON", "RARE", "EPIC", "LEGENDARY"] as const) {
      const pool = collectibleEntries.filter(([, e]) => {
        const r = (e.cardDesc.rarity || "COMMON").toUpperCase();
        return rar === "COMMON" ? r === "COMMON" || r === "FREE" : r === rar;
      });
      if (pool.length === 0) continue;
      const slotSlots = raritySlotExpectation[rar];
      activeWeightSum += slotSlots;
      const hitCount = pool.filter(([, e]) => pred(e.cardDesc)).length;
      expected += slotSlots * (hitCount / pool.length);
    }
    if (activeWeightSum > 0 && activeWeightSum < packSize) {
      expected *= packSize / activeWeightSum;
    }
    return Number(expected.toFixed(4));
  };

  const keywordAsfan: Record<string, number> = {};
  for (const kw of TRACKED_KEYWORDS) {
    const val = computeAsfanForPredicate((d) => cardHasKeyword(d, kw));
    if (val > 0) keywordAsfan[kw] = val;
  }

  const tribes = new Set(
    collectibleEntries
      .map(([, e]) => (e.cardDesc.race || "").trim().toUpperCase())
      .filter(Boolean)
  );
  const tribeAsfan: Record<string, number> = {};
  for (const tribe of tribes) {
    tribeAsfan[tribe] = computeAsfanForPredicate(
      (d) => (d.race || "").trim().toUpperCase() === tribe || (d.description ?? "").toUpperCase().includes(tribe)
    );
  }

  const customThemeAsfan: Record<string, number> = {};
  for (const theme of options?.themes ?? []) {
    const tUpper = theme.trim().toUpperCase();
    if (!tUpper) continue;
    customThemeAsfan[theme] = computeAsfanForPredicate((d) => {
      const hay = `${d.name ?? ""} ${d.description ?? ""} ${d.race ?? ""} ${JSON.stringify(d.attributes ?? {})}`.toUpperCase();
      return hay.includes(tUpper);
    });
  }

  // MTG New World Order (NWO) Common Complexity Lint
  const flaggedCommons: NwoFlaggedCommon[] = [];
  let totalCommonsChecked = 0;
  for (const [cardKey, entry] of collectibleEntries) {
    const d = entry.cardDesc;
    const rar = (d.rarity || "COMMON").toUpperCase();
    if (rar !== "COMMON" && rar !== "FREE") continue;
    totalCommonsChecked++;

    const wordCount = countRulesWords(d.description);
    const astDepth = Math.max(
      measureAstDepth(d.battlecry),
      measureAstDepth(d.deathrattle),
      measureAstDepth(d.spell),
      measureAstDepth(d.trigger),
      measureAstDepth(d.triggers),
      measureAstDepth(d.aura),
      measureAstDepth(d.auras)
    );
    const flags: string[] = [];
    if (wordCount > 24) {
      flags.push("HIGH_WORD_COUNT");
    }
    if (astDepth > 5) {
      flags.push("DEEP_SPELL_AST");
    }
    const triggerCount = (d.trigger ? 1 : 0) + (Array.isArray(d.triggers) ? d.triggers.length : 0);
    const auraCount = (d.aura ? 1 : 0) + (Array.isArray(d.auras) ? d.auras.length : 0);
    if (triggerCount + auraCount >= 2 || (triggerCount >= 1 && Boolean(d.battlecry && d.deathrattle))) {
      flags.push("BOARD_TRACKING_COMPLEXITY");
    }
    if (/\bwhenever\b.*\band\b.*\bwhenever\b/i.test(d.description ?? "") || /\beach\s+other\b.*\bexcept\b/i.test(d.description ?? "")) {
      flags.push("COMPREHENSION_OVERLOAD");
    }
    if (flags.length > 0) {
      flaggedCommons.push({
        cardKey,
        name: d.name || cardKey,
        wordCount,
        astDepth,
        flags,
        recommendation:
          "Promote rarity to RARE/EPIC or simplify rules text and triggers to satisfy New World Order Common complexity.",
      });
    }
  }

  // Cycle Symmetry Check
  const cycleSymmetry: CycleSymmetryGroup[] = [];
  const evaluateCycleGroup = (label: string, groupKeys: string[]) => {
    const validKeys = groupKeys.filter((k) => Boolean(cardsMap[k]));
    if (validKeys.length < 2) return;
    const hcs = validKeys.map((k) => (cardsMap[k].cardDesc.heroClass || "ANY").toUpperCase());
    const rars = validKeys.map((k) => (cardsMap[k].cardDesc.rarity || "COMMON").toUpperCase());
    const costs = validKeys.map((k) => cardsMap[k].cardDesc.baseManaCost ?? 0);
    const uniqueRars = new Set(rars);
    const uniqueClasses = new Set(hcs);
    const notes: string[] = [];
    if (uniqueRars.size > 1) notes.push(`Cycle mixes rarities: ${Array.from(uniqueRars).join(", ")}`);
    if (uniqueClasses.size < validKeys.length && uniqueClasses.size > 1) {
      notes.push("Cycle has duplicate hero classes across members.");
    }
    const costSpread = Math.max(...costs) - Math.min(...costs);
    if (costSpread > 4) {
      notes.push(`Wide mana cost spread (${Math.min(...costs)}..${Math.max(...costs)}) across cycle.`);
    }
    cycleSymmetry.push({
      groupLabel: label,
      cardKeys: validKeys,
      heroClasses: hcs,
      rarities: rars,
      manaCosts: costs,
      symmetric: notes.length === 0,
      notes,
    });
  };

  if (options?.cycleCardKeys && options.cycleCardKeys.length >= 2) {
    evaluateCycleGroup("Explicit Signpost Cycle", options.cycleCardKeys);
  } else {
    const distinctClasses = collectibleEntries.filter(
      ([, e]) => (e.cardDesc.heroClass || "ANY").toUpperCase() !== "ANY"
    );
    const classesSet = new Set(distinctClasses.map(([, e]) => (e.cardDesc.heroClass || "ANY").toUpperCase()));
    if (classesSet.size >= 3 && distinctClasses.length === classesSet.size) {
      evaluateCycleGroup(
        "Multi-Class Signpost Cycle",
        distinctClasses.map(([k]) => k)
      );
    }
  }

  // Team 5 Audit: Hero Class Completeness
  const hasClassCard = entries.some(([, e]) => (e.cardDesc.type || "").toUpperCase() === "CLASS");
  const hasHeroCard = entries.some(([, e]) => (e.cardDesc.type || "").toUpperCase() === "HERO");
  const hasTwoManaHeroPower = entries.some(
    ([, e]) =>
      (e.cardDesc.type || "").toUpperCase() === "HERO_POWER" && (e.cardDesc.baseManaCost ?? 2) === 2
  );

  // Team 5 Audit: Enabler vs Payoff Synergy Package
  const enablerCardKeys: string[] = [];
  const payoffCardKeys: string[] = [];
  for (const [cardKey, entry] of collectibleEntries) {
    const d = entry.cardDesc;
    const raw = JSON.stringify(d);
    const descText = d.description ?? "";

    const isPayoff =
      /\b(?:if you(?:'ve| have)|for each|whenever you|costs? \(\d+\) less for each|if you control)\b/i.test(descText) ||
      /Condition|CountValueProvider|AlgebraicValueProvider/.test(raw) ||
      Boolean(d.trigger || (Array.isArray(d.triggers) && d.triggers.length > 0));

    const isEnabler =
      Boolean(d.race) ||
      /SummonSpell|ReceiveCardSpell|DrawCardSpell|DiscoverSpell|BuffSpell|AddAttributeSpell/.test(raw) ||
      /\b(?:Summon|Draw|Gain \d+ Armor|Give|Add a|Discover)\b/i.test(descText);

    if (isPayoff) payoffCardKeys.push(cardKey);
    if (isEnabler) enablerCardKeys.push(cardKey);
  }
  const enablerToPayoffRatio =
    payoffCardKeys.length === 0
      ? enablerCardKeys.length
      : Number((enablerCardKeys.length / payoffCardKeys.length).toFixed(2));

  // Team 5 Audit: Vanilla Stat-Budget Tempo Benchmark
  const statBudgetBenchmarks: StatBudgetBenchmarkEntry[] = [];
  for (const [cardKey, entry] of collectibleEntries) {
    const d = entry.cardDesc;
    if ((d.type || "").toUpperCase() !== "MINION") continue;
    const cost = Math.max(0, d.baseManaCost ?? 0);
    const actualStats = (d.baseAttack ?? 0) + (d.baseHp ?? 0);
    const vanillaBudget = cost * 2 + 1;
    let kwBonus = 0;
    for (const kw of ["GUARD", "DASH", "DODGE", "DRAIN", "OPENER", "AFTERMATH", "DISCOVER"]) {
      if (cardHasKeyword(d, kw)) kwBonus += 1;
    }
    if (cardHasKeyword(d, "CHARGE") || cardHasKeyword(d, "TOXIC") || cardHasKeyword(d, "WINDFURY")) {
      kwBonus += 2;
    }
    const delta = actualStats - vanillaBudget;
    const effectiveScore = actualStats + kwBonus - vanillaBudget;
    const verdict: StatBudgetBenchmarkEntry["verdict"] =
      effectiveScore > 3 ? "PUSHED" : effectiveScore < -2 ? "UNDERSTATED" : "ON_CURVE";
    statBudgetBenchmarks.push({
      cardKey,
      name: d.name || cardKey,
      manaCost: cost,
      actualStats,
      vanillaBudget,
      keywordBonusEstimate: kwBonus,
      deltaFromVanilla: delta,
      verdict,
    });
  }

  // Team 5 Audit: DiscoverSpell Pool Breadth & Zero Self-Recursion + Token Ref Audit
  const allKnownCards = new Map<string, AuthoringCardDesc>(getBuiltInCatalogueCards());
  for (const [cid, desc] of Object.entries(options?.publishedOverlay ?? {})) {
    allKnownCards.set(cid, desc);
  }
  for (const [cardKey, entry] of entries) {
    allKnownCards.set(cardKey, { ...entry.cardDesc, id: entry.cardDesc.id || cardKey });
  }

  const discoverAudits: DiscoverPoolAuditEntry[] = [];
  const unresolvedTokenRefs: Array<{ sourceCardKey: string; referencedCardId: string }> = [];

  for (const [cardKey, entry] of entries) {
    const d = entry.cardDesc;
    const selfId = d.id || cardKey;

    // Check explicit token/card references
    for (const refId of collectReferencedCardIds(d)) {
      if (!allKnownCards.has(refId)) {
        unresolvedTokenRefs.push({ sourceCardKey: cardKey, referencedCardId: refId });
      }
    }

    const discoverNodes = findSpellNodesByClass(d, "DiscoverSpell");
    for (const node of discoverNodes) {
      const cardFilter = (node.cardFilter ?? node.filter ?? {}) as Record<string, unknown>;
      const explicitCards = Array.isArray(node.cards)
        ? (node.cards as unknown[]).filter((x): x is string => typeof x === "string")
        : null;

      let poolIds: string[] = [];
      if (explicitCards && explicitCards.length > 0) {
        poolIds = explicitCards.filter((cid) => allKnownCards.has(cid));
      } else {
        const filterHeroRaw = typeof cardFilter.heroClass === "string" ? cardFilter.heroClass : undefined;
        const filterHero =
          filterHeroRaw === "SELF" ? d.heroClass : filterHeroRaw === "ANY" ? undefined : filterHeroRaw;
        const filterType = typeof cardFilter.cardType === "string" ? cardFilter.cardType : undefined;
        const filterRace = typeof cardFilter.race === "string" ? cardFilter.race : undefined;
        const filterRarity = typeof cardFilter.rarity === "string" ? cardFilter.rarity : undefined;
        const filterMana = typeof cardFilter.manaCost === "number" ? cardFilter.manaCost : undefined;
        const excludedIds = new Set<string>();
        if (cardFilter.excludeSource === true || node.excludeSource === true) {
          excludedIds.add(selfId);
          excludedIds.add(cardKey);
        }
        if (typeof cardFilter.notCardId === "string") {
          excludedIds.add(cardFilter.notCardId);
        }
        // Check nested AndFilter / invert CardFilter exclusions
        if (Array.isArray(cardFilter.filters)) {
          for (const sub of cardFilter.filters as Record<string, unknown>[]) {
            if (sub?.invert === true && typeof sub.cardId === "string") {
              excludedIds.add(sub.cardId);
            }
            if (sub?.invert === true && Array.isArray(sub.cardIds)) {
              for (const cid of sub.cardIds) if (typeof cid === "string") excludedIds.add(cid);
            }
          }
        }
        if (cardFilter.invert === true && typeof cardFilter.cardId === "string") {
          excludedIds.add(cardFilter.cardId);
        }

        for (const [cid, cand] of allKnownCards.entries()) {
          if (excludedIds.has(cid)) continue;
          if (
            matchesCardFilter(cid, cand, {
              collectibleOnly: true,
              heroClass: filterHero,
              type: filterType,
              race: filterRace,
              rarity: filterRarity,
              minManaCost: filterMana,
              maxManaCost: filterMana,
            })
          ) {
            poolIds.push(cid);
          }
        }
      }

      const selfIncluded = poolIds.includes(selfId) || poolIds.includes(cardKey);
      discoverAudits.push({
        cardKey,
        name: d.name || cardKey,
        filterSummary: explicitCards ? { cards: explicitCards } : cardFilter,
        poolSize: poolIds.length,
        sampleCandidateIds: poolIds.slice(0, 8),
        selfIncludedInPool: selfIncluded,
        sufficientBreadth: poolIds.length >= 3,
        zeroSelfRecursion: !selfIncluded,
      });
    }
  }

  const allDiscoverHealthy =
    unresolvedTokenRefs.length === 0 &&
    discoverAudits.every((a) => a.sufficientBreadth && a.zeroSelfRecursion);

  return {
    totalCards: entries.length,
    collectibleCards: collectibleEntries.length,
    tokenOrUncollectibleCards: entries.length - collectibleEntries.length,
    skeleton: {
      slots: Array.from(slotMap.values()).sort((a, b) =>
        `${a.heroClass}|${a.manaBucket}|${a.rarity}`.localeCompare(
          `${b.heroClass}|${b.manaBucket}|${b.rarity}`
        )
      ),
      byClass,
      byRarity,
      byType,
      manaCurve,
    },
    asfan: {
      packSize,
      raritySlotExpectation,
      keywordAsfan,
      tribeAsfan,
      customThemeAsfan,
    },
    nwoCommonComplexity: {
      passed: flaggedCommons.length === 0,
      totalCommonsChecked,
      flaggedCommons,
    },
    cycleSymmetry,
    team5Audit: {
      heroClassCompleteness: {
        hasClassCard,
        hasHeroCard,
        hasTwoManaHeroPower,
        collectibleSkeletonCount: collectibleEntries.length,
      },
      synergyPackage: {
        enablerCardKeys,
        payoffCardKeys,
        enablerCount: enablerCardKeys.length,
        payoffCount: payoffCardKeys.length,
        enablerToPayoffRatio,
        healthyRatio: payoffCardKeys.length === 0 || enablerToPayoffRatio >= 1.0,
      },
      statBudgetBenchmarks,
      discoverAndTokenPools: {
        allHealthy: allDiscoverHealthy,
        discoverAudits,
        unresolvedTokenRefs,
      },
    },
  };
}
