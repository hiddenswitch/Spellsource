import type { AuthoringCardDesc } from "../authoring-types";

// The illustration and the cast effect are independent published assets.
export function displayCard(card: AuthoringCardDesc, artHash?: string | null): AuthoringCardDesc {
  if (!artHash) return card;
  return { ...card, art: { ...card.art, sprite: { ...card.art?.sprite, named: `/art/${encodeURIComponent(artHash)}.png` } } };
}
