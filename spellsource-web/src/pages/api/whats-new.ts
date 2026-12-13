import type { NextApiRequest, NextApiResponse } from "next";
import path from "node:path";
import { readFile } from "node:fs/promises";
import matter from "gray-matter";
import { remark } from "remark";
import remarkGfm from "remark-gfm";
import { gameNews } from "../../lib/whats-new";

const source = path.join(process.cwd(), "src", "pages-markdown", "whats-new.md");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  // WebGL can run on a separate host. This is the same public text as /whats-new.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).end();
  }
  const { content } = matter(await readFile(source, "utf8"));
  const limit = Number(req.query.limit);
  const tree = remark().use(remarkGfm).parse(content);
  const preview = gameNews(tree, Number.isInteger(limit) && limit > 0 ? Math.min(limit, 4000) : 4000);
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.send(preview);
}
