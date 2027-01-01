import type { ArtVariationBadgeEntry, AuthoringCardEntry } from "./authoring-types";

export function contentAddressedArtHash(value?: string | null): string | undefined {
  const match = /^(?:([a-f0-9]{64})|\/art\/([a-f0-9]{64})\.png)$/i.exec(value?.trim() ?? "");
  return match ? (match[1] ?? match[2]).toLowerCase() : undefined;
}

export type CardSpriteSlot =
  | "sprite"
  | "cardSprite"
  | "battlefieldSprite"
  | "battlefieldCardSprite"
  | "statusIcon";

function mergeBaseCardSpriteIntoLayoutJson(
  existingJson: string | undefined,
  spriteNamed: string
): string {
  let parsed: Record<string, unknown> = {};
  if (existingJson && existingJson.trim()) {
    try {
      const candidate = JSON.parse(existingJson);
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        parsed = { ...(candidate as Record<string, unknown>) };
      }
    } catch {
      // Keep clean object fallback if prior JSON was malformed
    }
  }
  parsed.baseCardSprite = spriteNamed;
  return JSON.stringify(parsed);
}

export function assignCardArt(
  entry: AuthoringCardEntry,
  reference: string,
  slot: CardSpriteSlot = "sprite",
  flip?: { flipX?: boolean; flipY?: boolean; overrideFlip?: boolean }
): AuthoringCardEntry {
  const hash = contentAddressedArtHash(reference);
  if (!hash) throw new Error(`Unknown art reference: ${reference}`);
  const art = entry.cardDesc.art;
  const artPath = `/art/${hash}.png`;
  if (slot === "statusIcon") {
    return {
      ...entry,
      cardDesc: {
        ...entry.cardDesc,
        art: {
          ...art,
          statusIcon: artPath,
        },
      },
    };
  }
  const previous = contentAddressedArtHash(art?.[slot]?.named) ?? entry.artHash;
  const nextSprite = {
    ...art?.[slot],
    named: artPath,
    ...(flip ? flip : {}),
  };
  const nextLayoutJson =
    slot === "battlefieldCardSprite"
      ? mergeBaseCardSpriteIntoLayoutJson(art?.cardLayoutJson, artPath)
      : art?.cardLayoutJson;
  return {
    ...entry,
    ...(slot === "sprite" ? { artHash: hash } : {}),
    ...(slot === "sprite" && hash !== previous ? { asepriteBase64: null, asepriteUri: null } : {}),
    cardDesc: {
      ...entry.cardDesc,
      art: {
        ...art,
        [slot]: nextSprite,
        ...(nextLayoutJson !== undefined ? { cardLayoutJson: nextLayoutJson } : {}),
      },
    },
  };
}


// A thread can hold multiple proposals for one card after regeneration.
export function latestCardArtProposals(badges: Iterable<ArtVariationBadgeEntry>) {
  const latest = new Map<string, ArtVariationBadgeEntry>();
  for (const badge of badges) {
    if (!badge.cardKey) continue;
    const previous = latest.get(badge.cardKey);
    if (!previous || previous.createdAt < badge.createdAt) latest.set(badge.cardKey, badge);
  }
  return latest;
}
