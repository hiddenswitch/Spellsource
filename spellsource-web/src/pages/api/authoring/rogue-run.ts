import type { NextApiRequest, NextApiResponse } from "next";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { getSessionDirect } from "../auth/[...nextauth]";

const ROGUE_RUN_SELECTION = `
  id
  state
  heroClass
  deck
  opponentDeck
  opponentInfo
  gold
  lives
  bossesDefeated
  currentChoice {
    id
    type
    cards
    packSize
    canPick
    canReroll
  }
`;

export default async function authoringRogueRunHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const session = await getSessionDirect(req);
  const allowDevAnon =
    process.env.NODE_ENV !== "production" &&
    !process.env.KUBERNETES_SERVICE_HOST &&
    process.env.AUTHORING_REQUIRE_GRAPHQL !== "true";
  const userSub = session?.token?.sub || (allowDevAnon ? "dev-local-user" : "");
  const accessToken = (session?.token?.accessToken as string | undefined) ?? "";

  if (!userSub) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const gqlClient = new AuthoringGraphQLDataClient({ userSub, accessToken });

  try {
    if (req.method === "GET") {
      const data = await gqlClient.executeGraphQL<{
        currentRogueRun: Record<string, unknown> | null;
      }>(`query CurrentAuthoringRogueRun { currentRogueRun { ${ROGUE_RUN_SELECTION} } }`);
      res.status(200).json({ rogueRun: data.currentRogueRun ?? null });
      return;
    }

    const body = (typeof req.body === "string" ? JSON.parse(req.body) : req.body) as {
      action?: "start" | "author_card";
      heroClass?: string;
      choiceId?: string | number;
      name?: string;
      cardType?: string;
      manaCost?: number;
      attack?: number;
      hp?: number;
      description?: string;
      artSpriteNamed?: string | null;
    };

    if (body.action === "start") {
      const heroClass = (body.heroClass || "BLUE").trim().toUpperCase();
      const started = await gqlClient.executeGraphQL<{
        startRogueRun: Record<string, unknown>;
      }>(
        `mutation StartAuthoringRogueRun($heroClass: String!) {
          startRogueRun(heroClass: $heroClass) {
            ${ROGUE_RUN_SELECTION}
          }
        }`,
        { heroClass }
      );
      res.status(200).json({ rogueRun: started.startRogueRun });
      return;
    }

    let resolvedChoiceId = body.choiceId != null ? String(body.choiceId) : "";
    if (!resolvedChoiceId) {
      const active = await gqlClient.executeGraphQL<{
        currentRogueRun: {
          id: string;
          state: string;
          currentChoice?: { id?: string | null; type?: string | null } | null;
        } | null;
      }>(`query ActiveRogueChoiceLookup { currentRogueRun { id state currentChoice { id type } } }`);

      if (!active.currentRogueRun) {
        res.status(409).json({
          error: "No active Rogue Run found. Start a Rogue Run first to add an authored card.",
        });
        return;
      }
      if (!active.currentRogueRun.currentChoice?.id) {
        res.status(409).json({
          error: `Active Rogue Run #${active.currentRogueRun.id} is in ${active.currentRogueRun.state} state without an open reward choice.`,
        });
        return;
      }
      if (active.currentRogueRun.currentChoice.type !== "EQUIPMENT") {
        res.status(409).json({
          error: "Card authoring is only available on equipment or treasure rewards.",
        });
        return;
      }
      resolvedChoiceId = String(active.currentRogueRun.currentChoice.id);
    }

    const name = (body.name ?? "").trim();
    if (!name) {
      res.status(400).json({ error: "Card name is required" });
      return;
    }

    const result = await gqlClient.executeGraphQL<{
      authorRogueChoiceCard: {
        cardId: string;
        cardJson: string;
        rogueRun: Record<string, unknown>;
      };
    }>(
      `mutation AuthorCardForRogueRun($input: AuthorRogueChoiceCardInput!) {
        authorRogueChoiceCard(input: $input) {
          cardId
          cardJson
          rogueRun {
            ${ROGUE_RUN_SELECTION}
          }
        }
      }`,
      {
        input: {
          choiceId: resolvedChoiceId,
          name,
          cardType: (body.cardType || "MINION").toUpperCase(),
          manaCost: typeof body.manaCost === "number" ? body.manaCost : 3,
          attack: typeof body.attack === "number" ? body.attack : 3,
          hp: typeof body.hp === "number" ? body.hp : 4,
          description: body.description ?? "",
          artSpriteNamed: body.artSpriteNamed ?? null,
        },
      }
    );

    res.status(200).json(result.authorRogueChoiceCard);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "Failed to author card into Rogue Run",
    });
  }
}
