import type { ArtVariationBadgeEntry, AuthoringCardEntry } from "./authoring-types";

export function contentAddressedArtHash(value?: string | null): string | undefined {
  const match = /^(?:([a-f0-9]{64})|\/art\/([a-f0-9]{64})\.png)$/i.exec(value?.trim() ?? "");
  return match ? (match[1] ?? match[2]).toLowerCase() : undefined;
}

export const cardSpriteSlots = ["sprite", "cardSprite", "battlefieldSprite", "battlefieldCardSprite", "statusIcon"] as const;
export type CardSpriteSlot = typeof cardSpriteSlots[number];

type CardArt = NonNullable<AuthoringCardEntry["cardDesc"]["art"]>;

// The pedestal is a layout element. It has no corresponding field in spellsource.Art.
function withPedestal(art: CardArt, named: string, replace: boolean): CardArt {
  const {battlefieldCardSprite, cardLayoutJson, ...rest} = art;
  const layout = cardLayoutJson?.trim() ? JSON.parse(cardLayoutJson) : {};
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) {
    throw new Error("cardLayoutJson must be a JSON object.");
  }
  if (!replace && layout.baseCardSprite && layout.baseCardSprite !== named) {
    throw new Error("Conflicting pedestal sprites. Use cardLayoutJson.baseCardSprite.");
  }
  return {...rest, cardLayoutJson: JSON.stringify({...layout, baseCardSprite: named})};
}

export function playableCardArt(art: CardArt): CardArt {
  const pedestal = art.battlefieldCardSprite;
  if (!pedestal) return art;
  if (!pedestal.named || Object.keys(pedestal).some(key => key !== "named")) {
    throw new Error("Use cardLayoutJson.baseCardSprite for a pedestal with a named sprite.");
  }
  return withPedestal(art, pedestal.named, false);
}

function matchSpriteName(value?: string | null) {
  const hash = contentAddressedArtHash(value);
  if (hash) return `/art/${hash}.png`;
  if (value && (/^\/art\/[a-f0-9]{64}\.(?:aseprite|ase)$/.test(value) || !/[:/\\]/.test(value))) return value;
  return null;
}

/** The live player receives artwork separately from the immutable game rules. */
export function liveMatchCardArt({cardDesc, artHash}: AuthoringCardEntry, previewHash?: string) {
  const art = cardDesc.art ?? {};
  const spriteNamed = matchSpriteName(previewHash ?? art.sprite?.named ?? artHash);
  let cardLayoutJson: string | null = null;
  try {
    const layout = playableCardArt(art).cardLayoutJson;
    if (layout) {
      const parsed = JSON.parse(layout);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) cardLayoutJson = layout;
    }
  } catch {
    // Unity validates the whole batch. A malformed layout must not hide the other cards.
  }
  // Unity retains omitted overrides across edits and treats null as an explicit
  // removal. Send the fallback portrait when a face or creature override is removed.
  return {
    spriteNamed,
    cardSpriteNamed: matchSpriteName(art.cardSprite?.named) ?? spriteNamed,
    battlefieldSpriteNamed: matchSpriteName(art.battlefieldSprite?.named) ?? spriteNamed,
    cardLayoutJson,
    particleHierarchyJson: art.particleHierarchyJson || null,
    statusVisualJson: art.statusVisualJson || null,
    vfxProgramJson: art.vfxProgramJson || null,
  };
}

export function assignCardArt(
  entry: AuthoringCardEntry,
  reference: string,
  slot: CardSpriteSlot = "sprite",
  flip?: { flipX?: boolean; flipY?: boolean; overrideFlip?: boolean }
): AuthoringCardEntry {
  const animation = /^\/art\/([a-f0-9]{64})\.aseprite$/.exec(reference);
  const hash = animation?.[1] ?? contentAddressedArtHash(reference);
  if (!hash) throw new Error(`Unknown art reference: ${reference}`);
  const artPath = animation ? reference : `/art/${hash}.png`;
  if (slot === "battlefieldCardSprite") {
    if (flip) throw new Error("The pedestal layout does not support flipOverride.");
    return {...entry, cardDesc: {...entry.cardDesc, art: withPedestal(entry.cardDesc.art ?? {}, artPath, true)}};
  }
  const art = playableCardArt(entry.cardDesc.art ?? {});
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
  return {
    ...entry,
    ...(slot === "sprite" ? { artHash: hash } : {}),
    ...(slot === "sprite" && hash !== previous ? { asepriteBase64: null, asepriteUri: null } : {}),
    cardDesc: {
      ...entry.cardDesc,
      art: {
        ...art,
        [slot]: nextSprite,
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
