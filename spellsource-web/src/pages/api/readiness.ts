import type { NextApiRequest, NextApiResponse } from "next";
import { getServerConfig } from "../../server/config";

export default async function handler(_req: NextApiRequest, res: NextApiResponse) {
  if ((globalThis as Record<symbol, unknown>)[Symbol.for("spellsource.draining")] === true) {
    res.status(503).json({ ok: false, draining: true });
    return;
  }
  const { auth, graphqlHost } = getServerConfig();
  const keycloak = await fetch(auth.keycloakUrl, { redirect: "follow" });

  if (!keycloak.ok) {
    console.error(`Tried to reach keycloak at ${auth.keycloakUrl} but couldn't`);
    res.status(500).send("Can't reach keycloak");
    return;
  }

  const graphql = await fetch(graphqlHost, { redirect: "follow" });
  if (!graphql.ok) {
    console.error(`Tried to reach graphql at ${graphqlHost} but couldn't`);
    res.status(500).send("Can't reach graphql");
    return;
  }

  res.status(200).json({ ok: true });
}
