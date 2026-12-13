import {createContext, useContext, useEffect, useMemo, useState} from "react";
import {FiGrid} from "@react-icons/all-files/fi/FiGrid";
import {FiList} from "@react-icons/all-files/fi/FiList";
import {DeckCardList, DeckCardRow, sortDeckEntries, type DeckListEntry} from "../collection/deck-card-list";
import {DeckPortrait, HandCardImage} from "../../lib/card-face/hand-card-image";
import styles from "../collection/deck-card-list.module.scss";
import LargeCardPreview from "./LargeCardPreview";
import {displayCard} from "../../lib/card-face/portrait";
import type {CardsMap, AuthoringCardDesc} from "../../lib/authoring-types";

export interface ReplyDeck {
  id?: string;
  name: string;
  heroClass?: string;
  format?: string;
  cards?: Array<{cardId: string; count: number; cardDesc?: AuthoringCardDesc; name?: string; manaCost?: number}>;
  cardIds?: string[];
}

type Cards = Record<string, AuthoringCardDesc>;
type Layout = "grid" | "table";

export function rowsForDeck(deck: ReplyDeck, catalogue: Cards, resolved = true): DeckListEntry[] {
  const rows = new Map<string, DeckListEntry>();
  const records = deck.cards?.length ? deck.cards : (deck.cardIds ?? []).map(cardId => ({cardId, count: 1, cardDesc: undefined, name: undefined, manaCost: undefined}));
  for (const record of records) {
    const id = record.cardId;
    if (!id || record.count <= 0) continue;
    const row = rows.get(id);
    if (row) { row.count += record.count; continue; }
    const published = catalogue[id];
    const stable = record.cardDesc?.heroClass || record.cardDesc?.heroClasses?.length;
    const definition = stable ? record.cardDesc : published ?? record.cardDesc;
    const card = definition && {...definition, id};
    const cost = card?.baseManaCost ?? record.manaCost;
    rows.set(id, {cardId: id, card, name: card?.name || record.name || id, count: record.count,
      manaCost: cost === 0 && !published && !stable && record.cardDesc?.id ? undefined : cost,
      draft: resolved && !!card && !published});
  }
  return [...rows.values()].sort(sortDeckEntries);
}

function ViewButtons({layout, setLayout, label}: {layout: Layout; setLayout: (value: Layout) => void; label: string}) {
  return <div role="group" aria-label={label} className={styles.toolbar}>
    {(["grid", "table"] as const).map(mode => <button type="button" key={mode} aria-label={mode === "grid" ? "Grid view" : "Table view"}
      aria-pressed={layout === mode} title={mode === "grid" ? "Grid view" : "Table view"} onClick={() => setLayout(mode)}>
      {mode === "grid" ? <FiGrid aria-hidden/> : <FiList aria-hidden/>}
    </button>)}
  </div>;
}

// The project head is available in the workspace. Saved tool outputs remain immutable.
export const CurrentCards = createContext<CardsMap>({});

export function CardResults({entries}: {entries: CardsMap}) {
  const current = useContext(CurrentCards);
  const [expanded, setExpanded] = useState(false);
  const illustrated = Object.keys(entries).filter(key => {
    const saved = entries[key];
    const latest = current[key];
    return !saved.artHash && !saved.cardDesc.art?.sprite?.named &&
      (latest?.artHash || latest?.cardDesc?.art?.sprite?.named);
  });
  return <>
    <CardViews entries={entries}/>
    {illustrated.length > 0 && <>
      <div className={styles.toolbar}>
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Hide current" : "View current"}
        </button>
      </div>
      {expanded && <div role="region" aria-label="Current illustrations">
        <CardViews entries={Object.fromEntries(illustrated.map(key => [key, current[key]]))}/>
      </div>}
    </>}
  </>;
}

function CardViews({entries}: {entries: CardsMap}) {
  const keys = Object.keys(entries);
  const [selected, setSelected] = useState<Layout>();
  const view = selected ?? (keys.length <= 8 ? "grid" : "table");
  if (keys.length === 1) return <LargeCardPreview card={entries[keys[0]].cardDesc} entry={entries[keys[0]]}/>;
  return <>
    <ViewButtons label="Card display" layout={view} setLayout={setSelected}/>
    {view === "grid" ? <div className={styles.grid}>{Object.entries(entries).map(([key, entry]) =>
      <LargeCardPreview key={key} card={entry.cardDesc} entry={entry}/>)}</div> :
      <DeckCardList>{Object.entries(entries).map(([cardId, entry]) => {
        const card = displayCard(entry.cardDesc, entry.artHash);
        return <DeckCardRow key={cardId} entry={{cardId, name: card.name || cardId, count: 1, manaCost: card.baseManaCost, card, draft: true}}/>;
      })}</DeckCardList>}
  </>;
}

function DeckReply({deck, initiallyOpen, tile}: {deck: ReplyDeck; initiallyOpen: boolean; tile: boolean}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [hovered, setHovered] = useState(false);
  const [loaded, setLoaded] = useState<{key: string; cards: Cards}>();
  const [selected, setSelected] = useState<Layout>();
  const active = open || hovered || tile;
  const ids = useMemo(() => Array.from(new Set(deck.cards?.length ? deck.cards.map(c => c.cardId) : deck.cardIds)), [deck]);
  const idsKey = JSON.stringify(ids);
  useEffect(() => {
    if (!active || !ids.length || loaded?.key === idsKey) return;
    const abort = new AbortController();
    async function load() {
      const batches = [];
      for (let i = 0; i < ids.length; i += 150) {
        batches.push(fetch("/api/try/deck-cards", {method: "POST", headers: {"Content-Type":"application/json"},
          body: JSON.stringify({ids: ids.slice(i, i + 150)}), signal: abort.signal}).then(async r => {
          if (!r.ok) throw Error("Catalogue unavailable");
          return r.json();
        }));
      }
      const cards = Object.assign({}, ...await Promise.all(batches));
      if (!abort.signal.aborted) setLoaded({key: idsKey, cards});
    }
    void load().catch(() => { /* The original saved cards remain available offline. */ });
    return () => abort.abort();
  }, [active, ids, idsKey, loaded]);
  const rows = useMemo(() => rowsForDeck(deck, loaded?.key === idsKey ? loaded.cards : {}, loaded?.key === idsKey), [deck, loaded, idsKey]);
  const total = rows.reduce((sum, item) => sum + item.count, 0);
  const view = selected ?? (rows.length <= 8 ? "grid" : "table");
  const faces = rows.filter(r => r.card).slice(0, 3);
  return <details className={styles.deck} open={open} onToggle={e => setOpen(e.currentTarget.open)}
    onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} onFocus={() => setHovered(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setHovered(false); }}
    data-testid="multimedia-deck-card">
    <summary><strong>{deck.name}</strong><small>{total} {total === 1 ? "card" : "cards"}{deck.heroClass && ` · ${deck.heroClass}`}</small>
      {!open && (hovered || tile) && faces.length > 0 && <span className={styles.deckDeckPreview}>{faces.map(r => <DeckPortrait key={r.cardId} card={r.card!} draft={r.draft} />)}</span>}
    </summary>
    {open && rows.length > 0 && <>
      <ViewButtons label="Card display" layout={view} setLayout={setSelected}/>
      {view === "grid" ? <ul className={styles.grid}>{rows.map(r => <li key={r.cardId}>
        <HandCardImage card={r.card ?? {id:r.cardId,name:r.name}} draft={r.draft}/><span aria-label={`${r.count} copies`}>×{r.count}</span>
      </li>)}</ul> : <DeckCardList>{rows.map(entry => <DeckCardRow key={entry.cardId} entry={entry}/>)}</DeckCardList>}
    </>}
  </details>;
}

export default function DeckReplies({decks}: {decks: ReplyDeck[]}) {
  const [selected, setSelected] = useState<Layout>();
  const view = selected ?? (decks.length <= 8 ? "grid" : "table");
  return <div className={styles.deckGroup}>
    {decks.length > 1 && <ViewButtons label="Deck display" layout={view} setLayout={setSelected}/>}
    <div className={view === "grid" && decks.length > 1 ? styles.deckGrid : undefined}>
      {decks.map((deck, i) => <DeckReply key={deck.id ?? i} deck={deck} initiallyOpen={decks.length === 1} tile={view === "grid" && decks.length > 1}/>)}
    </div>
  </div>;
}
