import { DeckCardList, DeckCardRow, sortDeckEntries, type DeckListEntry } from "../collection/deck-card-list";
import styles from "../collection/deck-card-list.module.scss";
import type { AuthoringCardDesc } from "../../lib/authoring-types";

export interface ReplyDeck {
  id?: string;
  name: string;
  heroClass?: string;
  format?: string;
  cards?: Array<{cardId: string; count: number; cardDesc?: AuthoringCardDesc; name?: string; manaCost?: number}>;
  cardIds?: string[];
}

function rowsForDeck(deck: ReplyDeck): DeckListEntry[] {
  if (deck.cards?.length) {
    return deck.cards.map(card => ({
      cardId: card.cardId,
      name: card.cardDesc?.name ?? card.name ?? card.cardId,
      manaCost: card.cardDesc?.baseManaCost ?? card.manaCost,
      count: card.count,
    })).sort(sortDeckEntries);
  }
  const counts = new Map<string, number>();
  for (const id of deck.cardIds ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
  return Array.from(counts, ([cardId, count]) => ({cardId, name: cardId, count})).sort(sortDeckEntries);
}

export default function DeckReply({deck,initiallyOpen}: {deck: ReplyDeck; initiallyOpen: boolean}) {
  const rows = rowsForDeck(deck);
  const count = rows.reduce((total, card) => total + card.count, 0);
  return <details className={styles.deck} open={initiallyOpen} data-testid="multimedia-deck-card">
    <summary><strong>{deck.name}</strong><small>{count} {count === 1 ? "card" : "cards"}{deck.heroClass && ` · ${deck.heroClass}`}</small></summary>
    {rows.length > 0 && <DeckCardList>{rows.map(entry => <DeckCardRow key={entry.cardId} entry={entry} />)}</DeckCardList>}
  </details>;
}
