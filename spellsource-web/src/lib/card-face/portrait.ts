import type { AuthoringCardDesc } from "../authoring-types";

// A saved artwork revision takes precedence over a catalogue sprite. Spell
// portraits come from the particle hierarchy; historical sprite files remain editable.
export function displayCard(card: AuthoringCardDesc, artHash?: string | null): AuthoringCardDesc {
  if (!artHash || card.type === "SPELL" || card.type === "HERO_POWER") return card;
  return { ...card, art: { ...card.art, sprite: { ...card.art?.sprite, named: `/art/${encodeURIComponent(artHash)}.png` } } };
}
