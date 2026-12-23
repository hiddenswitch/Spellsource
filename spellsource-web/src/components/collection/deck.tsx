import type {AuthoringCardDesc} from "../../lib/authoring-types";
import { DeckCardList, DeckCardRow } from "./deck-card-list";
import { useMutation } from "@apollo/client/react";
import React, { FunctionComponent, useContext } from "react";
import _, { isEqual } from "lodash";
import { textDecorationStyle } from "./collection";
import { Button } from "../typed-bootstrap";
import { useDrag, useDrop } from "react-dnd";
import { DeleteGameDeckDocument, UpdateGameDeckDocument } from "../../__generated__/client";
import { ListActions } from "react-use/lib/useList";
import { CollectionDeck, deckChanges, inventoryCardIds } from "../../lib/constructed-decks";
import { CardCache } from "../../pages/collection";
import { CardDef } from "./card-display";

interface DeckProps {
  deck: CollectionDeck;
  user?: string;
  myDeck: boolean;
  cardIds: string[];
  classColors: Record<string, string | undefined>;
  cardActions: ListActions<string>;
  refresh: () => Promise<unknown>;
  navigate: (id?: string) => Promise<boolean>;
  duplicate: () => Promise<void>;
  busy: boolean;
  realCards: string[];
}

function DeckCard(props: { cardDefs: CardDef[]; card: CardDef; heroClass: any; myDeck: boolean; classColors: any; onClick: () => void }) {
  const { card, myDeck } = props;

  const [, dragRef] = useDrag({
    type: "deck-card",
    item: { id: card.id },
    canDrag: () => myDeck,
  });

  return (
    <DeckCardRow
      entry={{cardId:card.id, name:card.name, count:props.cardDefs.length + 1, manaCost:card.baseManaCost, card:card as unknown as AuthoringCardDesc}}
      invalidCount={props.cardDefs.length + 1 > (card.rarity === "LEGENDARY" ? 1 : 2)}
      invalidClass={card.heroClass !== "ANY" && card.heroClass !== props.heroClass}
      buttonRef={node => { dragRef(node); }}
      buttonProps={myDeck ? {
        onClick:props.onClick,
        title:`Remove one ${card.name}`,
      } : undefined}
    />
  );
}

export const Deck: FunctionComponent<DeckProps> = ({ deck, user, myDeck, cardIds, classColors, cardActions, refresh, navigate, duplicate, busy, realCards }) => {
  const [name, setName] = React.useState(deck.name);
  const [message, setMessage] = React.useState("");
  const [failed, setFailed] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const removeLabel = myDeck ? "Delete" : "Hide";
  const [update, updating] = useMutation(UpdateGameDeckDocument, {fetchPolicy: "no-cache"});
  const [remove, removing] = useMutation(DeleteGameDeckDocument, {fetchPolicy: "no-cache"});
  const pending = busy || updating.loading || removing.loading;
  const changes = deckChanges(realCards, cardIds);
  const dirty = !!(changes.pushCardIds || changes.pullAllCardIds || name.trim() !== deck.name);
  const save = async () => {
    if (pending || !dirty) return;
    setMessage("");
    try {
      const {data} = await update({variables: {input: {deckId: deck.id, ...changes, setName: name.trim()}}});
      const saved = data?.updateDeck.collection;
      if (!saved || saved.id !== deck.id || !isEqual(inventoryCardIds(saved).sort(), [...cardIds].sort())) {
        setFailed(true);
        setMessage("The saved deck differs from this edit. Reload before making more changes.");
        return;
      }
      setName(saved.name);
      await refresh();
      setFailed(false);
      setMessage("Deck saved.");
    } catch {
      setFailed(true);
      setMessage("Could not verify your changes. Reload to check the saved deck.");
    }
  };
  const deleteDeck = async () => {
    if (pending) return;
    try {
      const {data} = await remove({variables: {deckId: deck.id}});
      if (!data?.deleteDeck) throw Error();
      await refresh();
      await navigate();
    } catch {
      setFailed(true);
      setMessage("Could not remove the deck. Please try again.");
    }
  };
  const cache = useContext(CardCache);

  const groupedCards = _.chain(cardIds)
    .map((value) => cache[value])
    .filter((value) => !!value)
    .groupBy((card) => card.id)
    .sortBy(
      ([card]) => card.baseManaCost ?? 0,
      ([card]) => card.name
    )
    .value();

  const { set: setCards, removeAt: removeCard, push: addCardToDeck } = cardActions;

  const [, deckDrop] = useDrop({
    accept: ["collection-card"],
    canDrop: () => myDeck && !pending,
    drop: (item) => {
      if (typeof item === "object" && item != null && "id" in item) {
        const itemObj = item as Record<string, string>;
        addCardToDeck(itemObj["id"]);
      }
    },
  });

  return (
    <div ref={deckDrop as any}>
      <h3 className="d-flex gap-1 align-items-center">
        <Button variant="secondary" disabled={pending} onClick={() => {
          if (!dirty || confirm("Leave and discard changes?")) void navigate();
        }}>Back</Button>
        <span className="ms-auto">{cardIds.length}/30</span>
      </h3>
      {myDeck ? <input className="form-control mb-1" aria-label="Deck name" disabled={pending} value={name}
        onChange={event => setName(event.target.value)} /> : <h3 style={textDecorationStyle(deck.heroClass, classColors)}>{deck.name}</h3>}
      <div className="d-flex gap-1 flex-wrap mb-2">
        {myDeck && <>
          <Button disabled={pending || !dirty || !name.trim()} onClick={save}>Save</Button>
          <Button variant="secondary" disabled={pending || !dirty} onClick={() => {
            setCards([...realCards]); setName(deck.name); setMessage("");
          }}>Reset</Button>
        </>}
        {user && <Button variant="secondary" disabled={pending || dirty} title={dirty ? "Save your changes before duplicating" : undefined} onClick={duplicate}>Duplicate</Button>}
        {user && <Button variant={myDeck ? "danger" : "secondary"} disabled={pending} onClick={() => setConfirmDelete(true)}>{removeLabel}</Button>}
      </div>
      {confirmDelete && <div className="mb-2">
        {removeLabel} “{deck.name}”{myDeck ? "" : " from your list"}?
        <div className="d-flex gap-1">
          <Button variant="danger" disabled={pending} onClick={deleteDeck}>{removeLabel} deck</Button>
          <Button variant="secondary" disabled={pending} onClick={() => setConfirmDelete(false)}>Cancel</Button>
        </div>
      </div>}
      {message && (failed || !dirty) && <div role={failed ? "alert" : "status"}>{message}</div>}
      {!dirty && deck.validationReport?.valid === false && <div>Needs changes before play. {deck.validationReport.errors.join(" ")}</div>}
      {cardIds.filter(id => !cache[id]).map((id, i) => <div key={i}>{id}
        {myDeck && <Button disabled={pending} onClick={() => removeCard(cardIds.indexOf(id))}>Remove</Button>}</div>)}
      <DeckCardList>
        {groupedCards.map(([card, ...rest]) => (
          <DeckCard
            key={card.id}
            cardDefs={rest}
            card={card}
            heroClass={deck?.heroClass}
            myDeck={myDeck && !pending}
            classColors={classColors}
            onClick={() => {
              const index = cardIds.findIndex((value) => value == card.id);
              if (index >= 0) {
                removeCard(index);
              }
            }}
          />
        ))}
      </DeckCardList>
    </div>
  );
};
