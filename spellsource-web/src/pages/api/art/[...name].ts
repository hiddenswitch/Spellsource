import { NextApiRequest, NextApiResponse } from "next";
import { isArray, keyBy } from "lodash";
import sharp, { type WebpOptions } from "sharp";
import { ImageDef } from "../../../lib/art-generation";
import { compositeFrameToRgba, readAsepriteDocument } from "../../../lib/aseprite-codec";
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

async function renderAsepriteAsImage(
  aseBytes: Buffer,
  targetFormat: "png" | "webp"
): Promise<Buffer> {
  const doc = readAsepriteDocument(aseBytes);
  const frameCount = Math.max(1, doc.frames.length);
  if (targetFormat === "png" || frameCount === 1) {
    const rgba = Buffer.from(compositeFrameToRgba(doc, 0));
    const img = sharp(rgba, {
      raw: { width: doc.width, height: doc.height, channels: 4 },
    });
    return targetFormat === "webp" ? img.webp({ lossless: true }).toBuffer() : img.png().toBuffer();
  }
  const stacked = Buffer.alloc(doc.width * doc.height * 4 * frameCount);
  const delay: number[] = [];
  for (let i = 0; i < frameCount; i++) {
    const rgba = compositeFrameToRgba(doc, i);
    stacked.set(rgba, i * doc.width * doc.height * 4);
    delay.push(Math.max(40, doc.frames[i]?.durationMs || 100));
  }
  const animatedOpts = {
    lossless: true,
    loop: 0,
    pageHeight: doc.height,
    delay,
  } as WebpOptions;
  return sharp(stacked, {
    raw: { width: doc.width, height: doc.height * frameCount, channels: 4 },
  })
    .webp(animatedOpts)
    .toBuffer();
}

export default async (req: NextApiRequest, res: NextApiResponse) => {
  const nameParam = req.query["name"] ?? "";
  const name = isArray(nameParam) ? nameParam.join("/") : nameParam;

  // Content-addressed assigned artwork (/art/<sha256>.png, .aseprite, .ase, or .webp)
  const hashMatch = name.match(/^(?:art\/)?([0-9a-f]{64})(?:\.(png|aseprite|ase|webp))?$/i);
  if (hashMatch) {
    const sha256 = hashMatch[1].toLowerCase();
    const rawExt = (hashMatch[2] || "png").toLowerCase();
    const requestedExt: "png" | "aseprite" | "webp" =
      rawExt === "ase" || rawExt === "aseprite"
        ? "aseprite"
        : rawExt === "webp"
        ? "webp"
        : "png";
    const etag = `"${sha256}-${requestedExt}"`;
    if (req.headers["if-none-match"] === etag || req.headers["if-none-match"] === `"${sha256}"`) {
      res.status(304).end();
      return;
    }

    const { graphqlHost } = getServerConfig();
    const resolved = await readContentAddressedArt(sha256, {
      extension: requestedExt,
      upstreamFirst: requestedExt === "png",
      upstreamFallbackUrls:
        requestedExt === "png"
          ? [`${graphqlHost.replace(/\/+$/, "")}/art/${sha256}.png`]
          : [],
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
      const mime =
        requestedExt === "aseprite"
          ? "application/octet-stream"
          : requestedExt === "webp"
          ? "image/webp"
          : resolved.contentType || "image/png";
      res
        .status(200)
        .setHeader("Content-Type", mime)
        .setHeader("ETag", etag)
        .setHeader("Cache-Control", "public, max-age=31536000, immutable")
        .send(resolved.body);
      return;
    }

    // Harmonized fallback: if a caller (e.g. browser <img> or hand-renderer) requests
    // .png or .webp for a content-addressed .aseprite hash, composite frame 0 / animated WebP on the fly!
    if (requestedExt === "png" || requestedExt === "webp") {
      const aseFallback = await readContentAddressedArt(sha256, { extension: "aseprite" });
      if (aseFallback?.status === "ok") {
        try {
          const rendered = await renderAsepriteAsImage(aseFallback.body, requestedExt);
          res
            .status(200)
            .setHeader("Content-Type", requestedExt === "webp" ? "image/webp" : "image/png")
            .setHeader("ETag", etag)
            .setHeader("Cache-Control", "public, max-age=31536000, immutable")
            .send(rendered);
          return;
        } catch {
          // fall through to 404
        }
      }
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
