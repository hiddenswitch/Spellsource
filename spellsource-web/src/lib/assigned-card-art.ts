import type { AuthoringCardEntry } from "./authoring-types";

export function contentAddressedArtHash(value?: string | null): string | undefined {
  const match = /^(?:([a-f0-9]{64})|\/art\/([a-f0-9]{64})\.png)$/i.exec(value?.trim() ?? "");
  return match ? (match[1] ?? match[2]).toLowerCase() : undefined;
}

export function assignCardArt(entry: AuthoringCardEntry, reference: string): AuthoringCardEntry {
  const hash = contentAddressedArtHash(reference);
  if (!hash) throw new Error(`Unknown art reference: ${reference}`);
  const art = entry.cardDesc.art;
  const previous = contentAddressedArtHash(art?.sprite?.named) ?? entry.artHash;
  return {
    ...entry,
    artHash: hash,
    ...(hash !== previous ? {asepriteBase64: null, asepriteUri: null} : {}),
    cardDesc: {...entry.cardDesc, art: {...art, sprite: {...art?.sprite, named: `/art/${hash}.png`}}},
  };
}
