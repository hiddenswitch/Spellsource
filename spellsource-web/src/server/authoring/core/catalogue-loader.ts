import fs from "node:fs";
import path from "node:path";
import type { AuthoringCardDesc } from "../../../lib/authoring-types";

export interface CatalogueCardItem {
  cardId: string;
  source: "builtin" | "published" | "project";
  cardDesc: AuthoringCardDesc;
}

export interface CatalogueQueryFilter {
  query?: string;
  heroClass?: string;
  type?: string;
  rarity?: string;
  minManaCost?: number;
  maxManaCost?: number;
  keywords?: string[];
  race?: string;
  spellClass?: string;
  collectibleOnly?: boolean;
  limit?: number;
}

let cachedBuiltInCards: Map<string, AuthoringCardDesc> | null = null;

function walkJsonFiles(dir: string, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsonFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".json")) {
      out.push(full);
    }
  }
}

const FALLBACK_BUILTIN_CARDS: Record<string, AuthoringCardDesc> = {
  minion_bloodfen_raptor: {
    id: "minion_bloodfen_raptor",
    name: "Swamp Raptor",
    type: "MINION",
    heroClass: "ANY",
    rarity: "FREE",
    baseManaCost: 2,
    baseAttack: 3,
    baseHp: 2,
    race: "BEAST",
    collectible: true,
    set: "CLASSIC",
    fileFormatVersion: 1,
  },
  minion_chillwind_yeti: {
    id: "minion_chillwind_yeti",
    name: "Tundra Yeti",
    type: "MINION",
    heroClass: "ANY",
    rarity: "FREE",
    baseManaCost: 4,
    baseAttack: 4,
    baseHp: 5,
    collectible: true,
    set: "CLASSIC",
    fileFormatVersion: 1,
  },
  spell_fireball: {
    id: "spell_fireball",
    name: "Fireball",
    type: "SPELL",
    heroClass: "BLUE",
    rarity: "FREE",
    baseManaCost: 4,
    description: "Deal $6 damage.",
    targetSelection: "ANY",
    spell: { class: "DamageSpell", value: 6 },
    collectible: true,
    set: "CLASSIC",
    fileFormatVersion: 1,
  },
};

export function getBuiltInCatalogueCards(): Map<string, AuthoringCardDesc> {
  if (cachedBuiltInCards) return cachedBuiltInCards;
  const map = new Map<string, AuthoringCardDesc>();

  const candidates = [
    path.resolve(process.cwd(), "spellsource-cards-git/src/main/resources/cards"),
    path.resolve(process.cwd(), "../spellsource-cards-git/src/main/resources/cards"),
  ];
  const cardsRoot = candidates.find((p) => fs.existsSync(p));
  if (cardsRoot) {
    const files: string[] = [];
    walkJsonFiles(cardsRoot, files);
    files.sort();
    for (const file of files) {
      try {
        const cardId = path.basename(file, ".json");
        const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as AuthoringCardDesc;
        if (parsed && typeof parsed === "object" && parsed.type) {
          map.set(cardId, { ...parsed, id: parsed.id || cardId });
        }
      } catch {
        // skip malformed non-card JSON if any
      }
    }
  }

  for (const [id, desc] of Object.entries(FALLBACK_BUILTIN_CARDS)) {
    if (!map.has(id)) map.set(id, desc);
  }

  cachedBuiltInCards = map;
  return map;
}

export function extractSpellClasses(node: unknown, acc = new Set<string>()): Set<string> {
  if (!node || typeof node !== "object") return acc;
  if (Array.isArray(node)) {
    for (const item of node) extractSpellClasses(item, acc);
    return acc;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.class === "string") {
    acc.add(obj.class);
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object") extractSpellClasses(val, acc);
  }
  return acc;
}

export function matchesCardFilter(cardId: string, desc: AuthoringCardDesc, filter: CatalogueQueryFilter): boolean {
  if (filter.collectibleOnly && desc.collectible === false) {
    return false;
  }
  if (filter.heroClass) {
    const wanted = filter.heroClass.toUpperCase();
    const cardHero = (desc.heroClass || "ANY").toUpperCase();
    if (cardHero !== wanted && !(Array.isArray(desc.heroClasses) && desc.heroClasses.map((h) => h.toUpperCase()).includes(wanted))) {
      return false;
    }
  }
  if (filter.type && (desc.type || "").toUpperCase() !== filter.type.toUpperCase()) {
    return false;
  }
  if (filter.rarity && (desc.rarity || "").toUpperCase() !== filter.rarity.toUpperCase()) {
    return false;
  }
  if (filter.race && (desc.race || "").toUpperCase() !== filter.race.toUpperCase()) {
    return false;
  }
  const cost = typeof desc.baseManaCost === "number" ? desc.baseManaCost : 0;
  if (typeof filter.minManaCost === "number" && cost < filter.minManaCost) {
    return false;
  }
  if (typeof filter.maxManaCost === "number" && cost > filter.maxManaCost) {
    return false;
  }
  if (filter.keywords && filter.keywords.length > 0) {
    const textUpper = `${desc.description ?? ""} ${Object.keys(desc.attributes ?? {}).join(" ")}`.toUpperCase();
    for (const kw of filter.keywords) {
      if (!textUpper.includes(kw.toUpperCase())) {
        return false;
      }
    }
  }
  if (filter.spellClass) {
    const targetCls = filter.spellClass.toLowerCase();
    const classes = Array.from(extractSpellClasses(desc)).map((c) => c.toLowerCase());
    if (!classes.some((c) => c.includes(targetCls))) {
      return false;
    }
  }
  if (filter.query && filter.query.trim().length > 0) {
    const q = filter.query.trim().toLowerCase();
    const hay = [
      cardId,
      desc.name,
      desc.description,
      desc.type,
      desc.heroClass,
      desc.rarity,
      desc.race,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!hay.includes(q)) {
      return false;
    }
  }
  return true;
}

export function queryCatalogueCards(
  filter: CatalogueQueryFilter,
  extraOverlays?: { source: "published" | "project"; cards: Record<string, AuthoringCardDesc> }[]
): { totalMatches: number; items: CatalogueCardItem[] } {
  const seen = new Set<string>();
  const matched: CatalogueCardItem[] = [];

  for (const overlay of extraOverlays ?? []) {
    for (const [cardId, cardDesc] of Object.entries(overlay.cards)) {
      if (seen.has(cardId)) continue;
      seen.add(cardId);
      if (matchesCardFilter(cardId, cardDesc, filter)) {
        matched.push({ cardId, source: overlay.source, cardDesc });
      }
    }
  }

  for (const [cardId, cardDesc] of getBuiltInCatalogueCards().entries()) {
    if (seen.has(cardId)) continue;
    seen.add(cardId);
    if (matchesCardFilter(cardId, cardDesc, filter)) {
      matched.push({ cardId, source: "builtin", cardDesc });
    }
  }

  matched.sort((a, b) => {
    const cDiff = (a.cardDesc.baseManaCost ?? 0) - (b.cardDesc.baseManaCost ?? 0);
    if (cDiff !== 0) return cDiff;
    return (a.cardDesc.name || a.cardId).localeCompare(b.cardDesc.name || b.cardId);
  });

  const limit = Math.max(1, Math.min(200, filter.limit ?? 40));
  return {
    totalMatches: matched.length,
    items: matched.slice(0, limit),
  };
}
