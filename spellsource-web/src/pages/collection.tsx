import { useMutation, useQuery } from "@apollo/client/react";
import PublicSiteLayout, { PublicPageHeader } from "../components/public-site-layout";
import * as publicStyles from "../components/public-site-layout.module.scss";
import { CreateGameDeckDocument, GetGameDecksDocument, GetCatalogueCardsDocument, DuplicateGameDeckDocument } from "../__generated__/client";
import React, { createContext, useEffect, useMemo, useState } from "react";
import { signIn, useSession } from "next-auth/react";
import Collection, { textDecorationStyle } from "../components/collection/collection";
import { Dropdown, Offcanvas, OffcanvasBody } from "react-bootstrap";
import { CollectionDeck, communityDeckInput, inventoryCardIds } from "../lib/constructed-decks";
import { useRouter } from "next/router";
import { CardDef, toRgbaString } from "../components/collection/card-display";
import Link from "next/link";
import { useParam, useParamInt } from "../lib/routing";
import DropdownToggle from "react-bootstrap/DropdownToggle";
import DropdownMenu from "react-bootstrap/DropdownMenu";
import DropdownItem from "react-bootstrap/DropdownItem";
import { useList } from "react-use";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { Deck } from "../components/collection/deck";
import { collectionClasses } from "../lib/collection-catalogue";

export const CardCache = createContext<Record<string, CardDef>>({});

export default () => {
  const { data: session, status } = useSession();
  const user = session?.token?.sub;

  const catalogue = useQuery(GetCatalogueCardsDocument);
  const cache = useMemo(() => Object.fromEntries((catalogue.data?.catalogueCards ?? []).map((card) => [card.id, { ...card.cardScript, id: card.id } as CardDef])), [catalogue.data]);

  const router = useRouter();
  const [offset] = useParamInt(router, "offset");
  const [deckId] = useParam(router, "deckId");
  const [heroClass] = useParam(router, "heroClass");

  const classCards = useMemo(() => collectionClasses(catalogue.data?.catalogueCards ?? []), [catalogue.data]);
  const classes = useMemo(() => Object.fromEntries(classCards.map(({ cardScript }) => [cardScript.heroClass, cardScript.name])), [classCards]);
  const classColors = useMemo(() => Object.fromEntries(classCards.map(({ cardScript }) => [cardScript.heroClass, toRgbaString(cardScript.art?.primary)])) as Record<string, string>, [classCards]);

  // The game resolver applies ownership, shares and starter-deck visibility for every client.
  const game = useQuery(GetGameDecksDocument, {skip: status === "loading", fetchPolicy: "no-cache"});
  const allDecks = useMemo<CollectionDeck[]>(() => (game.data?.decks ?? []).flatMap(
    ({collection}) => collection ? [collection] : []
  ), [game.data]);
  const deckEntry = (deck: CollectionDeck) => {
    const accentStyle = deck.heroClass in classColors ? ({ "--collection-deck-accent": classColors[deck.heroClass] } as React.CSSProperties) : undefined;
    return (
      <li key={deck.id}>
        <Link draggable={false} prefetch={false} shallow href={{ query: { ...router.query, deckId: deck.id, offset: 0, heroClass: "ALLOWED" } }} style={accentStyle}>
          <span>{deck.name}</span><small>{classes[deck.heroClass]}</small>
        </Link>
      </li>
    );
  };

  const deck = allDecks.find(item => item.id === deckId);
  const realCards = useMemo(() => inventoryCardIds(deck), [deck]);
  const [deckCards, deckActions] = useList([] as string[]);

  const { set: setCards, removeAt: removeCard, push: addCardToDeck } = deckActions;
  const removeCardFromDeck = (id: string) => {
    const index = deckCards.indexOf(id);
    if (index >= 0) removeCard(index);
  };

  useEffect(() => {
    setCards([...realCards]);
  }, [realCards]);

  const myDeck = !!user && deck?.userId === user && !deck.isStandardDeck;
  const [createDeck] = useMutation(CreateGameDeckDocument, {fetchPolicy: "no-cache"});
  const [duplicateDeck] = useMutation(DuplicateGameDeckDocument, {fetchPolicy: "no-cache"});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);
  const [list, setList] = useState("");
  const navigate = (id?: string) => {
    const query = {...router.query};
    delete query.deckId;
    delete query.heroClass;
    if (id) Object.assign(query, {deckId: id, offset: "0", heroClass: "ALLOWED"});
    setError("");
    return router.replace({query}, undefined, {scroll: false, shallow: true});
  };
  const create = async (name: string, heroClass: string, deckList?: string) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const input = deckList !== undefined
        ? {name, heroClass, deckList: communityDeckInput(deckList, classes)}
        : {name, heroClass, format: "Spellsource", cardIds: []};
      const {data} = await createDeck({variables: {input}});
      if (!data?.createDeck.deckId) throw Error();
      setList("");
      setImporting(false);
      await game.refetch();
      await navigate(data.createDeck.deckId);
    } catch {
      setError(deckList !== undefined ? "Could not import. Check the name, class and card names in your list." : "Could not create the deck. Please try again.");
    } finally { setBusy(false); }
  };
  const duplicate = async () => {
    if (!deck || busy) return;
    setBusy(true);
    setError("");
    try {
      const {data} = await duplicateDeck({variables: {deckId: deck.id}});
      const copyId = data?.duplicateDeck.collection?.id;
      if (!copyId) throw Error();
      await game.refetch();
      await navigate(copyId);
    } catch {
      setError("Could not duplicate this deck. Please try again.");
    } finally { setBusy(false); }
  };
  const loading = status === "loading" || game.loading;
  const failed = game.error;
  useEffect(() => {
    if (!user || deckId) return;
    const refresh = () => { void game.refetch().catch(() => setError("Could not refresh your decks.")); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [user, deckId, game.refetch]);

  const [show, setShow] = useState(false);

  return (
    <PublicSiteLayout>
      <div className={publicStyles.collectionHeader}>
        <PublicPageHeader title="Collection" />
        <button type="button" onClick={() => setShow(true)}>{deckId ? `Deck · ${deckCards.length}/30` : "Decks"}</button>
      </div>
      <DndProvider backend={HTML5Backend}>
        <CardCache.Provider value={cache}>
          <div className={publicStyles.collectionShell}>
            <div id="Collection" className={publicStyles.collectionWorkspace}>
              <section id="CardsList" className={publicStyles.collectionResults}>
                <Collection user={user} classes={classes} classColors={classColors} heroClass={heroClass} offset={offset} mainHeroClass={deck?.heroClass} addToDeck={myDeck ? addCardToDeck : undefined} removeFromDeck={myDeck ? removeCardFromDeck : undefined} />
              </section>
              <aside id="DecksList">
                <Offcanvas responsive={"lg"} show={show} onHide={() => setShow(false)} placement={"bottom"} className={publicStyles.collectionDeckPanel}>
                  <OffcanvasBody>
                    <button type="button" className="d-lg-none" onClick={() => setShow(false)}>Close</button>
                    {(error || failed) && <div role="alert">{error || "Could not load decks. Please reload to try again."}</div>}
                    {deckId && !deck ? (
                      <div>{loading ? "Loading deck…" : <Link href="/collection">Deck unavailable · Back to decks</Link>}</div>
                    ) : deck ? (
                      <Deck key={deck.id} user={user} deck={deck} myDeck={myDeck} cardIds={deckCards} cardActions={deckActions}
                        classColors={classColors} realCards={realCards} navigate={navigate} refresh={game.refetch}
                        duplicate={duplicate} busy={busy} />
                    ) : (
                      <div className={"w-100"}>
                        {status === "unauthenticated" && <button className="btn btn-primary" onClick={() => signIn("keycloak", {callbackUrl: location.href})}>Sign in to build decks</button>}
                        {user && (
                          <>
                            <h3 className={"d-flex flex-row gap-1 align-items-center mb-0"}>
                              Your Decks
                              <button className="btn btn-secondary ms-auto" disabled={busy} onClick={() => {setError(""); setImporting(!importing);}}>Import</button>
                              <Dropdown>
                                <DropdownToggle disabled={busy || catalogue.loading}>Create</DropdownToggle>
                                <DropdownMenu>
                                  {Object.entries(classes).map(([heroClass, className]) => (
                                    <DropdownItem key={heroClass} onClick={async () => await create(`New ${className} Deck`, heroClass)} style={textDecorationStyle(heroClass, classColors)}>
                                      {className}
                                    </DropdownItem>
                                  ))}
                                </DropdownMenu>
                              </Dropdown>
                            </h3>
                            {importing && <form onSubmit={event => {event.preventDefault(); void create("", "", list);}}>
                              <label htmlFor="deck-list">Paste a deck list</label>
                              <textarea id="deck-list" className="form-control mt-1" rows={5} value={list} disabled={busy} onChange={e => setList(e.target.value)}
                                placeholder={"### My deck\nClass: Webslinger\nFormat: Spellsource\n2x Alley Lookout"} />
                              <div className="d-flex gap-1 my-1">
                                <button className="btn btn-primary" disabled={busy || !list.trim()}>Import deck</button>
                                <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => {setError(""); setImporting(false);}}>Cancel</button>
                              </div>
                            </form>}
                            {loading && <div role="status">Loading decks…</div>}
                            <ul aria-label="Your Deck List">
                              {allDecks
                                .filter((deck) => !deck.isStandardDeck)
                                .map(deckEntry)}
                            </ul>
                          </>
                        )}
                        <h3>Premade Decks</h3>
                        <ul aria-label={"Premade Deck List"}>
                          {allDecks
                            .filter((deck) => deck.isStandardDeck)
                            .map(deckEntry)}
                        </ul>
                      </div>
                    )}
                  </OffcanvasBody>
                </Offcanvas>
              </aside>
            </div>
          </div>
        </CardCache.Provider>
      </DndProvider>
    </PublicSiteLayout>
  );
};
