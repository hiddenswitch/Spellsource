import { randomUUID, randomInt } from "node:crypto";
import { getRequiredRedisClient } from "../../lib/redis-client";
import { inventoryCardIds, type CollectionDeck } from "../../lib/constructed-decks";
import { opponentDecks } from "../../lib/opponent-decks";
import type { AuthoringGraphQLDataClient } from "./graphql-data-client";

type Cards = {
  name: string;
  heroClass: string;
  heroCardId?: string;
  heroPowerCardId?: string;
  handCardIds: string[];
  deckCardIds: string[];
};
type Deck = Cards | {keepSeat: true; name: string};
export const preparedSession = (projectId: string) => "setup:" + projectId;
type Offer = { host: string; session: string; mode: "assigned" | "choice" | "collection"; decks: Deck[] };
type Claim = { user: string; deck: Deck };
const root = (id: string) => "workshop:opponent:" + id;
const ttl = 3600;
async function read<T>(key: string): Promise<T | null> {
  const raw = await getRequiredRedisClient().get(key);
  return raw ? (JSON.parse(raw) as T) : null;
}

export async function playableDecks(client: AuthoringGraphQLDataClient) {
  const { decks } = await client.executeGraphQL<{ decks: { collection: CollectionDeck }[] }>(
    "query InviteDecks { decks { collection { id name heroClass inventory {cardId count} validationReport { valid } } } }"
  );
  return decks
    .map((row) => row.collection)
    .filter((c) => c?.validationReport?.valid && inventoryCardIds(c).length === 30);
}
export function deal(c: CollectionDeck): Cards {
  const ids = inventoryCardIds(c);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return { name: c.name, heroClass: c.heroClass, handCardIds: ids.slice(0, 4), deckCardIds: ids.slice(4) };
}

export async function offerDecks(
  client: AuthoringGraphQLDataClient,
  host: string,
  session: string,
  config: unknown
) {
  const policy = opponentDecks.parse(config);
  const options =
    policy.mode === "collection" ? [] : policy.mode === "choice" ? policy.decks : policy.deck ? [policy.deck] : [];
  const saved = options.some((d) => "deckId" in d) ? await playableDecks(client) : [];
  const decks: Deck[] = options.map((d) => {
    if (!("deckId" in d)) return d;
    const c = saved.find((c) => c.id === d.deckId);
    if (!c) throw Error("Choose a playable deck from your Collection.");
    return deal(c);
  });
  if (policy.mode === "assigned" && !policy.deck)
    decks.push({keepSeat: true, name: "the prepared deck"});
  if (
    (policy.mode !== "collection" && !decks.length) ||
    new Set(options.map((d) => ("deckId" in d ? d.deckId : d.name))).size !== options.length
  )
    throw Error("Choose distinct decks for this invitation.");
  const id = randomUUID();
  const offer: Offer = { host, session, mode: policy.mode, decks };
  await getRequiredRedisClient().set(root(id), JSON.stringify(offer), "EX", ttl);
  return id;
}

// Only the two browser identities and frozen deck lists cross the lobby.
// Player credentials stay in their own signed receipts.
export async function selectDeck(client: AuthoringGraphQLDataClient, id: string, user: string, selected?: string) {
  const key = root(id),
    offer = await read<Offer>(key);
  if (!offer || !user || offer.host === user) return null;
  const redis = getRequiredRedisClient();
  let claim = await read<Claim>(key + ":claim");
  if (!claim) {
    const own = offer.mode === "collection" ? await playableDecks(client) : [];
    const choices =
      offer.mode === "collection"
        ? own.map((c) => ({ id: c.id, name: c.name }))
        : offer.decks.map((c, i) => ({ id: String(i), name: c.name }));
    if (selected === undefined) return { mode: offer.mode, choices };
    const index = choices.findIndex((c) => c.id === selected);
    if (index < 0) return null;
    const deck = offer.mode === "collection" ? deal(own[index]) : offer.decks[index];
    await redis.set(key + ":claim", JSON.stringify({ user, deck }), "EX", ttl, "NX");
    claim = await read<Claim>(key + ":claim");
  }
  if (!claim || claim.user !== user) return null;
  return { ticket: await redis.get(key + ":ticket") };
}

export async function selectedDeck(id: string, host: string, session?: string) {
  const key = root(id),
    offer = await read<Offer>(key);
  if (!offer || offer.host !== host || offer.session !== session) throw Error("Invitation expired.");
  return (await read<Claim>(key + ":claim"))?.deck;
}

export async function publishedSeat(id: string) {
  return getRequiredRedisClient().get(root(id) + ":published");
}

export async function publishSeat(id: string, host: string, previous: string, session: string, ticket: string) {
  if (!(await selectedDeck(id, host, previous))) throw Error("No opponent has chosen a deck.");
  await getRequiredRedisClient().multi()
    .set(root(id) + ":ticket", ticket, "EX", ttl)
    .set(root(id) + ":published", session, "EX", ttl)
    .exec();
}
