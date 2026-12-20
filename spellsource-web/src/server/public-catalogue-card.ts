import { getServerConfig } from "./config";
import type { AuthoringCardDesc } from "../lib/authoring-types";

type CatalogueEntry = { id: string; cardScript: AuthoringCardDesc };
async function queryCatalogue<T>(query: string, variables?: Record<string, string>) {
  const { graphqlHost } = getServerConfig();
  const response = await fetch(graphqlHost.replace(/\/$/, "") + "/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const result = (await response.json()) as { data?: T; errors?: Array<{ message: string }> };
  if (!response.ok && !result.errors?.length) throw new Error("The card catalogue is unavailable.");
  return result;
}

// The older engine schema serves the same published catalogue as a list. Coalesce
// requests during rolling upgrades, and recheck point lookup after one minute.
async function loadLegacyCatalogue() {
  const result = await queryCatalogue<{ catalogueCards: CatalogueEntry[] }>("{ catalogueCards { id cardScript } }");
  if (result.errors?.length || !result.data?.catalogueCards) throw new Error("The card catalogue is unavailable.");
  return new Map(result.data.catalogueCards.map(({ id, cardScript }) => [id, { ...cardScript, id }]));
}

let legacy: { cards: ReturnType<typeof loadLegacyCatalogue>; expires: number } | undefined;

export async function getPublicCatalogueCard(id: string) {
  if (legacy && Date.now() < legacy.expires) return (await legacy.cards).get(id);
  const result = await queryCatalogue<{ catalogueCard?: CatalogueEntry | null }>("query GetPublicCatalogueCard($id: String!) { catalogueCard(id: $id) { id cardScript } }", { id });
  if (!result.errors?.length && result.data) {
    const entry = result.data.catalogueCard;
    return entry ? { ...entry.cardScript, id: entry.id } : undefined;
  }
  if (!result.errors?.some((error) => error.message.includes('Cannot query field "catalogueCard"'))) {
    throw new Error("The card catalogue is unavailable.");
  }
  return (await getPublicCatalogue()).get(id);
}

// Decks may contain many repeated IDs. Share a single catalogue read for the batch.
export async function getPublicCatalogue() {
  if (!legacy || Date.now() >= legacy.expires) {
    const cards = loadLegacyCatalogue();
    legacy = { cards, expires: Date.now() + 60000 };
    cards.catch(() => {
      if (legacy?.cards === cards) legacy = undefined;
    });
  }
  return legacy.cards;
}
