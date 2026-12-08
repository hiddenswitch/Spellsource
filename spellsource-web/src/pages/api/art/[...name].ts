import { NextApiRequest, NextApiResponse } from "next";
import { isArray, keyBy } from "lodash";
import { ImageDef } from "../../../lib/art-generation";
import { graphqlHost } from "../../../lib/config";
import { getAllArt } from "../../../lib/fs-utils";
import { getS3Object } from "../../../lib/s3-storage";

let artById: Promise<Record<string, ImageDef>>;

export const getArtById = async () => {
  if (!artById) {
    console.log("Reading art from disk");
    artById = getAllArt().then((value) => keyBy(value, (value) => value.name));
  }

  return artById;
};

export default async (req: NextApiRequest, res: NextApiResponse) => {
  const nameParam = req.query["name"] ?? "";
  const name = isArray(nameParam) ? nameParam.join("/") : nameParam;

  // Content-addressed assigned artwork (/art/<sha256>.png or /api/art/<sha256>.png) (#1959)
  const hashMatch = name.match(/^(?:art\/)?([0-9a-f]{64})(?:\.png)?$/i);
  if (hashMatch) {
    const sha256 = hashMatch[1].toLowerCase();
    const etag = `"${sha256}"`;
    if (req.headers["if-none-match"] === etag) {
      res.status(304).end();
      return;
    }

    // 1. Read through stitched GraphQL / Spellsource server (/art/:sha256.png)
    try {
      const upstream = await fetch(`${graphqlHost.replace(/\/+$/, "")}/art/${sha256}.png`, {
        headers:
          typeof req.headers["if-none-match"] === "string"
            ? { "If-None-Match": req.headers["if-none-match"] }
            : undefined,
      });
      if (upstream.status === 304) {
        res.status(304).end();
        return;
      }
      if (upstream.ok) {
        const body = Buffer.from(await upstream.arrayBuffer());
        res
          .status(200)
          .setHeader("Content-Type", "image/png")
          .setHeader("ETag", etag)
          .setHeader("Cache-Control", "public, max-age=31536000, immutable")
          .send(body);
        return;
      }
    } catch {
      // Fall back to direct S3 read below
    }

    // 2. Direct S3 / SeaweedFS read-through fallback
    try {
      const s3 = await getS3Object({ key: `sha256/${sha256}.png` });
      res
        .status(200)
        .setHeader("Content-Type", s3.contentType || "image/png")
        .setHeader("ETag", etag)
        .setHeader("Cache-Control", "public, max-age=31536000, immutable")
        .send(s3.body);
      return;
    } catch {
      res.status(404).end();
      return;
    }
  }

  const index = await getArtById();

  if (name in index) {
    res.redirect("/" + index[name].src);
  } else {
    res.statusCode = 404;
    res.end();
  }
};
