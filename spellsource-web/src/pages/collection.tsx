import { getServerSession } from "next-auth";
import { NextOptions } from "./api/auth/[...nextauth]";
import { useMutation, useQuery } from "@apollo/client/react";
import PublicSiteLayout, { PublicPageHeader } from "../components/public-site-layout";
import * as publicStyles from "../components/public-site-layout.module.scss";
import { DeckFragment, CreateDeckDocument, GetCatalogueCardsDocument, GetDeckDocument, GetDecksDocument } from "../__generated__/client";
import React, { createContext, useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import Collection, { textDecorationStyle } from "../components/collection/collection";
import { Dropdown, Offcanvas, OffcanvasBody } from "react-bootstrap";
import _ from "lodash";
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
import { GetServerSideProps } from "next";
import { collectionClasses } from "../lib/collection-catalogue";

export const getServerSideProps: GetServerSideProps = async (context) => ({
  props: { session: await getServerSession(context.req, context.res, NextOptions) },
});

export const CardCache = createContext<Record<string, CardDef>>({});

export default () => {
  const { data: session } = useSession();
  const user = session?.token?.sub;

  const catalogue = useQuery(GetCatalogueCardsDocument);
  const cache = useMemo(() => Object.fromEntries((catalogue.data?.catalogueCards ?? []).map((card) => [card.id, card.cardScript as CardDef])), [catalogue.data]);

  const router = useRouter();
  const [offset] = useParamInt(router, "offset");
  const [deckId, setDeckId] = useParam(router, "deckId");
  const [heroClass] = useParam(router, "heroClass");

  const classCards = useMemo(() => collectionClasses(catalogue.data?.catalogueCards ?? []), [catalogue.data]);
  const classes = useMemo(() => Object.fromEntries(classCards.map(({ cardScript }) => [cardScript.heroClass, cardScript.name])), [classCards]);
  const classColors = useMemo(() => Object.fromEntries(classCards.map(({ cardScript }) => [cardScript.heroClass, toRgbaString(cardScript.art?.primary)])) as Record<string, string>, [classCards]);

  const getDecks = useQuery(GetDecksDocument, { variables: { user } });
  const allDecks = _.uniqBy([...(getDecks.data?.allDecks?.nodes ?? []), ...(getDecks.data?.allDeckShares?.nodes?.map((node) => node?.deckByDeckId) ?? [])].filter((deck): deck is DeckFragment => !!deck), "id");
  const deckEntry = (deck: DeckFragment) => {
    const accentStyle = deck.heroClass! in classColors ? ({ "--collection-deck-accent": classColors[deck.heroClass!] } as React.CSSProperties) : undefined;
    return (
      <li key={deck.id}>
        <Link draggable={false} prefetch={false} shallow href={{ query: { ...router.query, deckId: deck.id, offset: 0, heroClass: "ALLOWED" } }} style={accentStyle}>
          <span>{deck.name}</span><small>{classes[deck.heroClass!]}</small>
        </Link>
      </li>
    );
  };

  const getDeck = useQuery(GetDeckDocument, {
    variables: { deckId },
    skip: !deckId,
  });
  const deck = getDeck.data?.deckById?.id === deckId ? getDeck.data?.deckById : null;

  const deckNodes = deck?.cardsInDecksByDeckId.nodes;
  const realCards = useMemo(() => deckNodes?.map((node) => node!.cardId) ?? [], [deckNodes]);

  const [deckCards, deckActions] = useList([] as string[]);

  const { set: setCards, removeAt: removeCard, push: addCardToDeck } = deckActions;
  const removeCardFromDeck = (id: string) => {
    const index = deckCards.indexOf(id);
    if (index >= 0) removeCard(index);
  };

  useEffect(() => {
    setCards([...realCards]);
  }, [realCards]);

  const myDeck = deck && user && deck.createdBy === user;

  const [createDeck] = useMutation(CreateDeckDocument);

  const createNewDeck = async (heroClass: string, className: string) => {
    const { data } = await createDeck({
      variables: {
        heroClass,
        deckName: `New ${className} Deck`,
        format: "Spellsource",
        cardIds: [],
      },
    });

    const newDeckId = data?.createDeckWithCards?.deck?.id;
    if (newDeckId) {
      await getDecks.refetch();
      await router.replace({
        query: {
          ...router.query,
          deckId: newDeckId,
          offset: 0,
          heroClass: "ALLOWED",
        },
      });
    }
  };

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
                    {deckId && !deck ? (
                      <div>{getDeck.loading ? "Loading deck…" : <Link href="/collection">Deck unavailable · Back to decks</Link>}</div>
                    ) : deck ? (
                      <Deck user={user} deck={deck} myDeck={!!myDeck} cardIds={deckCards} cardActions={deckActions} getDecks={getDecks} getDeck={getDeck} classColors={classColors} setDeckId={setDeckId} realCards={realCards} />
                    ) : (
                      <div className={"w-100"}>
                        {user && (
                          <>
                            <h3 className={"d-flex flex-row gap-1 align-items-center mb-0"}>
                              Your Decks
                              <Dropdown className={"ms-auto"}>
                                <DropdownToggle>Create</DropdownToggle>
                                <DropdownMenu>
                                  {Object.entries(classes).map(([heroClass, className]) => (
                                    <DropdownItem key={heroClass} onClick={async () => await createNewDeck(heroClass, className)} style={textDecorationStyle(heroClass, classColors)}>
                                      {className}
                                    </DropdownItem>
                                  ))}
                                </DropdownMenu>
                              </Dropdown>
                            </h3>
                            <ul aria-label="Your Deck List">
                              {allDecks
                                .filter((deck) => !deck.isPremade)
                                .map(deckEntry)}
                            </ul>
                          </>
                        )}
                        <h3>Premade Decks</h3>
                        <ul aria-label={"Premade Deck List"}>
                          {allDecks
                            .filter((deck) => deck.isPremade)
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
