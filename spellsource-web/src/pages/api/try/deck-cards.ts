import type {NextApiRequest, NextApiResponse} from "next";
import {getPublicCatalogue} from "../../../server/public-catalogue-card";

// Old chat replies only stored inventory entities. Resolve their published card definitions in one read.
export default async function deckCards(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.setHeader("Allow", "POST").status(405).end();
  const ids: unknown = req.body?.ids;
  if (!Array.isArray(ids) || ids.length > 150 || ids.some(id => typeof id !== "string" || id.length > 256)) {
    return res.status(400).end();
  }
  try {
    const catalogue = await getPublicCatalogue();
    return res.json(Object.fromEntries([...new Set<string>(ids)].filter(id => catalogue.has(id)).map(id => [id, catalogue.get(id)])));
  } catch {
    return res.status(503).json({error: "The published card catalogue is unavailable."});
  }
}
