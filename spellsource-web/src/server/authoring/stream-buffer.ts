import type {
  ArtVariationBadgeEntry,
  GenerationContextJson,
} from "../../lib/authoring-types";

/**
 * Converts a 0-based series index (0, 1, 2, ..., 25, 26, ...) into Scopely-style
 * variation series prefixes: `A`, `B`, ..., `Z`, `AA`, `AB`, ...
 */
export function seriesIndexToLetters(index: number): string {
  let n = Math.max(0, Math.floor(index));
  let letters = "";
  do {
    letters = String.fromCharCode(65 + (n % 26)) + letters;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return letters;
}

/**
 * Allocates progressive variation badges (`A1..An` on turn 1, `B1..Bn` on turn 2, etc.)
 * and updates `authoring_chat_threads.generation_context_json` immutably.
 */
export function allocateArtVariationBadges(
  existing: GenerationContextJson | null | undefined,
  items: Omit<ArtVariationBadgeEntry, "badge">[]
): {
  nextContext: GenerationContextJson;
  allocated: ArtVariationBadgeEntry[];
  seriesPrefix: string;
} {
  const base: GenerationContextJson = existing
    ? {
        nextSeriesIndex: existing.nextSeriesIndex ?? 0,
        badges: { ...existing.badges },
        ...(existing.compaction ? { compaction: existing.compaction } : {}),
      }
    : {
        nextSeriesIndex: 0,
        badges: {},
      };

  if (items.length === 1 && items[0].cardKey && items[0].renderJobId) {
    const [item] = items;
    const prior = Object.values(base.badges).find(entry => entry.cardKey === item.cardKey &&
      entry.renderJobId === item.renderJobId && entry.sha256 === item.sha256);
    if (prior) return { nextContext: base, allocated: [prior], seriesPrefix: prior.badge.replace(/[0-9]+$/, "") };
  }

  const seriesPrefix = seriesIndexToLetters(base.nextSeriesIndex);
  const allocated: ArtVariationBadgeEntry[] = items.map((item, idx) => {
    const badge = `${seriesPrefix}${idx + 1}`;
    const entry: ArtVariationBadgeEntry = {
      ...item,
      badge,
    };
    base.badges[badge] = entry;
    return entry;
  });

  base.nextSeriesIndex += 1;

  return {
    nextContext: base,
    allocated,
    seriesPrefix,
  };
}

/**
 * Resolves badge mentions in natural-language user prompts or tool arguments
 * (e.g., `"assign A2 to Beetle Bash"` or `"A2"` or `"make 4 frost variations of b3"`).
 */
export function resolveBadgeReferences(
  text: string,
  context: GenerationContextJson | null | undefined
): ArtVariationBadgeEntry[] {
  if (!context || !context.badges || !text) {
    return [];
  }
  const matches = text.toUpperCase().match(/\b([A-Z]{1,2}[1-9][0-9]*)\b/g);
  if (!matches) {
    return [];
  }
  const seen = new Set<string>();
  const resolved: ArtVariationBadgeEntry[] = [];
  for (const token of matches) {
    if (!seen.has(token) && context.badges[token]) {
      seen.add(token);
      resolved.push(context.badges[token]);
    }
  }
  return resolved;
}

export function resolveSingleBadge(
  badgeOrSha256: string,
  context: GenerationContextJson | null | undefined
): ArtVariationBadgeEntry | undefined {
  const trimmed = badgeOrSha256.trim();
  const upper = trimmed.toUpperCase();
  if (context?.badges?.[upper]) {
    return context.badges[upper];
  }
  const fromText = resolveBadgeReferences(trimmed, context);
  if (fromText.length > 0) {
    return fromText[0];
  }
  if (context?.badges) {
    return Object.values(context.badges).find((b) => b.sha256 === trimmed);
  }
  return undefined;
}
