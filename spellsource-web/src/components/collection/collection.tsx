import { useQuery } from "@apollo/client/react";
import Link from "next/link";
import { useRouter } from "next/router";
import React, { useEffect, useMemo, useState } from "react";
import { Dropdown } from "react-bootstrap";
import { useDrag, useDrop } from "react-dnd";
import { useDebounce } from "react-use";
import { CollectionCardsOrderBy, GetCatalogueCardsDocument } from "../../__generated__/client";
import { CardType } from "../../__generated__/spellsource-game";
import { toTitleCaseCorrected } from "../../lib/blockly-spellsource-utils";
import { cardStats } from "../../lib/card-stats";
import { CatalogueEntry, filterCatalogue } from "../../lib/collection-catalogue";
import { useParam, useParamArray, useParamBool, useParamInt } from "../../lib/routing";
import * as styles from "../public-site-layout.module.scss";
import CardDisplay from "./card-display";

const types: CardType[] = ["MINION", "SPELL", "WEAPON", "HERO", "HERO_POWER", "CLASS"];
const defaults = types.slice(0, 3);
const limits = [25, 50, 100];
const orderings = {
  COST_ASC: "Lowest cost",
  COST_DESC: "Highest cost",
  NAME_ASC: "Name A–Z",
  NAME_DESC: "Name Z–A",
  LAST_MODIFIED_DESC: "Recently changed",
  TYPE_ASC: "Type",
};

export const textDecorationStyle = (heroClass: string | null | undefined, colors: Record<string, string | undefined>) => ({
  textDecorationLine: "underline",
  textDecorationColor: heroClass && colors[heroClass] || "#aaa",
});

interface CollectionProps {
  classes: Record<string, string>;
  classColors: Record<string, string>;
  heroClass: string;
  offset: number;
  mainHeroClass?: string | null;
  addToDeck?: (id: string) => void;
  removeFromDeck?: (id: string) => void;
  user?: string;
}

function CardResult({ card, collection, table, chooseClass }: {
  card: CatalogueEntry;
  collection: CollectionProps;
  table: boolean;
  chooseClass: (value: string) => void;
}) {
  const { user, addToDeck, classes, classColors } = collection;
  const { cardScript: data, id } = card;
  const [, drag] = useDrag({
    type: "collection-card",
    item: { id },
    canDrag: !!addToDeck,
  });
  const details = "/cards/" + encodeURIComponent(id);
  const edit = (user || table) && (
    <Link href={"/card-editor?card=" + encodeURIComponent(id)} target="_blank" rel="noopener" onClick={event => event.stopPropagation()}>
      {!user ? "View" : card.createdBy === user ? "Edit card" : "Edit copy"}
    </Link>
  );
  const face = <CardDisplay {...data} />;
  if (!table) {
    return (
      <article ref={node => { drag(node); }} className={styles.collectionTile}>
        {addToDeck ? (
          <button type="button" onClick={() => addToDeck(id)} aria-label={`Add ${data.name} to deck`}>{face}</button>
        ) : <Link href={details} prefetch={false}>{face}</Link>}
        {edit}
      </article>
    );
  }

  return (
    <tr ref={node => { drag(node); }} data-editable={!!addToDeck || undefined} onClick={() => addToDeck?.(id)}>
      <td><span aria-label={`${data.baseManaCost ?? 0} mana`}>{data.baseManaCost ?? 0}</span></td>
      <th scope="row">
        {addToDeck ? (
          <button type="button" aria-label={`Add ${data.name} to deck`}>{data.name}</button>
        ) : <Link href={details} prefetch={false}>{data.name}</Link>}
      </th>
      <td>
        <button type="button" style={textDecorationStyle(data.heroClass, classColors)}
          onClick={event => { event.stopPropagation(); chooseClass(data.heroClass || "ANY"); }}>
          {classes[data.heroClass] ?? "Any"}
        </button>
      </td>
      <td>{toTitleCaseCorrected(data.type)}</td>
      <td>{cardStats(data)?.join("/") ?? "—"}</td>
      <td>{data.description?.replace(/[$#\[\]]/g, "")}</td>
      <td>{edit}</td>
    </tr>
  );
}

export default function Collection(props: CollectionProps) {
  const { classes, heroClass, offset, mainHeroClass, removeFromDeck, user } = props;
  const router = useRouter();
  const [search] = useParam(router, "search");
  const [cardTypes] = useParamArray<CardType>(router, "cardType", defaults);
  const [orderBy] = useParam<CollectionCardsOrderBy>(router, "orderBy");
  const [uncollectible] = useParamBool(router, "uncollectible");
  const [ownOnly] = useParamBool(router, "ownOnly");
  const [limit] = useParamInt(router, "limit", limits[0]);
  const [view] = useParam(router, "view");
  const table = view === "table";
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [text, setText] = useState(search ?? "");
  const getCards = useQuery(GetCatalogueCardsDocument);
  const filtered = useMemo(() => filterCatalogue(getCards.data?.catalogueCards ?? [], {
    types: cardTypes, heroClass, mainHeroClass, search, uncollectible, ownOnly: !!user && ownOnly, user, orderBy,
  }), [getCards.data, cardTypes, heroClass, mainHeroClass, search, uncollectible, ownOnly, user, orderBy]);
  const total = filtered.length;
  const pageLimit = limits.includes(limit) ? limit : limits[0];
  const start = offset >= 0 && offset < total ? offset : 0;
  const cards = filtered.slice(start, start + pageLimit);

  // Change the URL in one step so filtering on a later page always restarts at the first result.
  const update = (changes: typeof router.query, resetPage = true) => {
    const query: typeof router.query = { ...router.query, ...(resetPage ? { offset: undefined } : {}), ...changes };
    for (const key in query) if (!query[key]) delete query[key];
    void router.replace({ query }, undefined, { scroll: false, shallow: true });
  };
  useEffect(() => setText(search ?? ""), [search]);
  const submit = () => { if (text !== (search ?? "")) update({ search: text }); };
  const [, cancelSearch] = useDebounce(submit, 300, [text]);
  const clear = () => {
    cancelSearch();
    setText("");
    update({ heroClass: mainHeroClass ? "ALLOWED" : undefined, search: undefined, cardType: undefined,
      uncollectible: undefined, ownOnly: undefined, orderBy: undefined });
  };
  const [, collectionDrop] = useDrop({
    accept: "deck-card",
    drop: ({ id }: { id: string }) => removeFromDeck?.(id),
  });

  const customTypes = defaults.length !== cardTypes.length || defaults.some(type => !cardTypes.includes(type));
  const filteredView = customTypes || uncollectible || (user && ownOnly) || (orderBy && orderBy !== "COST_ASC")
    || (heroClass || "") !== (mainHeroClass ? "ALLOWED" : "");
  const pager = (
    <div className={styles.collectionPager}>
      <select aria-label="Cards per page" value={pageLimit} onChange={event => update({ limit: event.target.value })}>
        {limits.map(value => <option key={value} value={value}>{value} / page</option>)}
      </select>
      <button type="button" aria-label="Prev" disabled={!start}
        onClick={() => update({ offset: String(Math.max(start - pageLimit, 0)) }, false)}>‹</button>
      <span aria-live="polite">{total ? start + 1 : 0}–{start + cards.length} of {total}</span>
      <button type="button" aria-label="Next" disabled={start + pageLimit >= total}
        onClick={() => update({ offset: String(start + pageLimit) }, false)}>›</button>
    </div>
  );

  return (
    <div ref={node => { collectionDrop(node); }}>
      <div className={styles.collectionToolbar}>
        <form role="search" onSubmit={event => { event.preventDefault(); cancelSearch(); submit(); }}>
          <input type="search" aria-label="Search collection cards" placeholder="Search cards…" value={text}
            onChange={event => setText(event.target.value)} />
        </form>
        <button className={styles.filterToggle} type="button" aria-expanded={filtersOpen} aria-controls="collection-filters"
          onClick={() => setFiltersOpen(!filtersOpen)}>Filters{filteredView ? " •" : ""}</button>
        <div className={styles.viewToggle} role="group" aria-label="Collection result view">
          <button type="button" aria-pressed={!table} onClick={() => update({ view: "cards" }, false)}>Cards</button>
          <button type="button" aria-pressed={table} onClick={() => update({ view: "table" }, false)}>Table</button>
        </div>
        {pager}
        <div id="collection-filters" className={styles.collectionFilters} data-expanded={filtersOpen}>
          <select aria-label="Hero Class" value={heroClass || ""} onChange={event => update({ heroClass: event.target.value })}>
            {mainHeroClass && <option value="ALLOWED">Allowed in deck</option>}
            <option value="">All classes</option>
            <option value="ANY">Any class only</option>
            {Object.entries(classes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <Dropdown autoClose="outside">
            <Dropdown.Toggle variant="light">Card types · {cardTypes.length}</Dropdown.Toggle>
            <Dropdown.Menu>
              <button type="button" onClick={() => update({ cardType: cardTypes.length === types.length ? undefined : types })}>
                {cardTypes.length === types.length ? "Default types" : "All types"}
              </button>
              {types.map(type => {
                const checked = cardTypes.includes(type);
                return (
                  <label key={type}>
                    <input type="checkbox" checked={checked} disabled={checked && cardTypes.length === 1}
                      onChange={() => update({ cardType: checked ? cardTypes.filter(t => t !== type) : [...cardTypes, type] })} />
                    {toTitleCaseCorrected(type)}
                  </label>
                );
              })}
            </Dropdown.Menu>
          </Dropdown>
          <select aria-label="Order By" value={orderBy || "COST_ASC"} onChange={event => update({ orderBy: event.target.value })}>
            {Object.entries(orderings).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select aria-label="Collectibility" value={String(uncollectible)} onChange={event => update({ uncollectible: event.target.value })}>
            <option value="false">Collectible</option>
            <option value="true">Uncollectible</option>
          </select>
          {user && <button type="button" aria-pressed={ownOnly} onClick={() => update({ ownOnly: String(!ownOnly) })}>Your cards</button>}
          {(filteredView || search) && <button type="button" onClick={clear}>Reset</button>}
        </div>
      </div>
      {getCards.error ? (
        <div role="alert" className={styles.collectionLoading}>Unable to load cards. <button type="button" onClick={() => void getCards.refetch()}>Retry</button></div>
      ) : getCards.loading && !cards.length ? (
        <div className={styles.collectionLoading}>Loading cards…</div>
      ) : !cards.length ? (
        <div className={styles.collectionLoading}>No cards match. <button type="button" onClick={clear}>Clear filters</button></div>
      ) : table ? (
        <table aria-label="Collection cards">
          <thead>
            <tr><th>Cost</th><th>Name</th><th>Class</th><th>Type</th><th>Stats</th><th>Description</th><th>Editor</th></tr>
          </thead>
          <tbody>
            {cards.map(card => <CardResult key={card.id} card={card} collection={props} table chooseClass={value => update({ heroClass: value })} />)}
          </tbody>
        </table>
      ) : (
        <div className={styles.collectionGrid}>
          {cards.map(card => <CardResult key={card.id} card={card} collection={props} table={false} chooseClass={value => update({ heroClass: value })} />)}
        </div>
      )}
    </div>
  );
}
