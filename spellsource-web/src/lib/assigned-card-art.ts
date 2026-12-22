import type { ArtVariationBadgeEntry, AuthoringCardEntry } from "./authoring-types";

export function contentAddressedArtHash(value?: string | null): string | undefined {
  const match = /^(?:([a-f0-9]{64})|\/art\/([a-f0-9]{64})\.png)$/i.exec(value?.trim() ?? "");
  return match ? (match[1] ?? match[2]).toLowerCase() : undefined;
}

export type CardSpriteSlot = "sprite" | "cardSprite" | "battlefieldSprite";

export function assignCardArt(
  entry: AuthoringCardEntry,
  reference: string,
  slot: CardSpriteSlot = "sprite",
  flip?: { flipX?: boolean; flipY?: boolean; overrideFlip?: boolean }
): AuthoringCardEntry {
  const hash = contentAddressedArtHash(reference);
  if (!hash) throw new Error(`Unknown art reference: ${reference}`);
  const art = entry.cardDesc.art;
  const previous = contentAddressedArtHash(art?.[slot]?.named) ?? entry.artHash;
  const nextSprite = {
    ...art?.[slot],
    named: `/art/${hash}.png`,
    ...(flip ? flip : {}),
  };
  return {
    ...entry,
    ...(slot === "sprite" ? { artHash: hash } : {}),
    ...(slot === "sprite" && hash !== previous ? { asepriteBase64: null, asepriteUri: null } : {}),
    cardDesc: { ...entry.cardDesc, art: { ...art, [slot]: nextSprite } },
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
