import { z } from "zod";

// The default uses player1 exactly as authored. A named draft can include
// unpublished cards and an explicit opening hand, just like the scenario.
const deck = z.union([
  z.object({ deckId: z.string().min(1) }).strict(),
  z
    .object({
      name: z.string().trim().min(1).max(80),
      heroClass: z.string().min(1),
      heroCardId: z.string().min(1).optional(),
      heroPowerCardId: z.string().min(1).optional(),
      handCardIds: z.array(z.string().min(1)).max(10),
      deckCardIds: z.array(z.string().min(1)).max(100),
    })
    .strict(),
]);
export const opponentDecks = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("assigned"), deck: deck.optional() }).strict(),
  z.object({ mode: z.literal("choice"), decks: z.array(deck).min(2).max(24) }).strict(),
  z.object({ mode: z.literal("collection") }).strict(),
]);
export type OpponentDecks = z.infer<typeof opponentDecks>;
export type DeckOption = { id: string; name: string };
