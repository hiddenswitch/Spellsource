import type { NextApiRequest, NextApiResponse } from "next";
import { getServerConfig } from "../../server/config";

let cachedReadiness: { ok: boolean; status: number; body: string | { ok: true }; expiresAt: number } | null = null;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    res.status(405).end();
    return;
  }
  if ((globalThis as Record<symbol, unknown>)[Symbol.for("spellsource.draining")] === true) {
    res.status(503).json({ ok: false, draining: true });
    return;
  }
  const now = Date.now();
  if (cachedReadiness && now < cachedReadiness.expiresAt) {
    if (typeof cachedReadiness.body === "string") {
      res.status(cachedReadiness.status).send(cachedReadiness.body);
    } else {
      res.status(cachedReadiness.status).json(cachedReadiness.body);
    }
    return;
  }

  const { auth, graphqlHost } = getServerConfig();
  try {
    const keycloak = await fetch(auth.keycloakUrl, {
      redirect: "follow",
      signal: AbortSignal.timeout(4000),
    });
    if (!keycloak.ok) {
      console.error(`Tried to reach keycloak at ${auth.keycloakUrl} but couldn't`);
      cachedReadiness = { ok: false, status: 500, body: "Can't reach keycloak", expiresAt: now + 1000 };
      res.status(500).send("Can't reach keycloak");
      return;
    }

    const graphql = await fetch(graphqlHost, {
      redirect: "follow",
      signal: AbortSignal.timeout(4000),
    });
    if (!graphql.ok) {
      console.error(`Tried to reach graphql at ${graphqlHost} but couldn't`);
      cachedReadiness = { ok: false, status: 500, body: "Can't reach graphql", expiresAt: now + 1000 };
      res.status(500).send("Can't reach graphql");
      return;
    }

    cachedReadiness = { ok: true, status: 200, body: { ok: true }, expiresAt: now + 1500 };
    res.status(200).json({ ok: true });
  } catch {
    res.status(500).send("Readiness check timed out");
  }
}
