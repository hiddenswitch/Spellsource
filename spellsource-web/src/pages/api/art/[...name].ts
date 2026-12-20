import { NextApiRequest, NextApiResponse } from "next";
import { isArray, keyBy } from "lodash";
import { ImageDef } from "../../../lib/art-generation";
import { getAllArt } from "../../../lib/fs-utils";
import { readContentAddressedArt } from "../../../lib/s3-storage";
import { getServerConfig } from "../../../server/config";

let artById: Promise<Record<string, ImageDef>>;

export const getArtById = async () => {
  if (!artById) {
    console.log("Reading art from disk");
    artById = getAllArt().then((value) => keyBy(value, (v) => v.name));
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

    const { graphqlHost } = getServerConfig();
    const resolved = await readContentAddressedArt(sha256, {
      upstreamFirst: true,
      upstreamFallbackUrls: [`${graphqlHost.replace(/\/+$/, "")}/art/${sha256}.png`],
      ifNoneMatch:
        typeof req.headers["if-none-match"] === "string"
          ? req.headers["if-none-match"]
          : undefined,
    });
    if (resolved?.status === "not-modified") {
      res.status(304).end();
      return;
    }
    if (resolved?.status === "ok") {
      res
        .status(200)
        .setHeader("Content-Type", resolved.contentType || "image/png")
        .setHeader("ETag", etag)
        .setHeader("Cache-Control", "public, max-age=31536000, immutable")
        .send(resolved.body);
      return;
    }
    res.status(404).end();
    return;
  }

  const index = await getArtById();

  if (name in index) {
    res.redirect("/" + index[name].src);
  } else {
    res.statusCode = 404;
    res.end();
  }
};
