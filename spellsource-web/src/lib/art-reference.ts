import sharp from "sharp";
import type { ArtReference } from "./art-prompt";

export const MAX_SPRITE_REFERENCE_DIMENSION = 512;
export const DEFAULT_MAX_REFERENCE_DIMENSION = 2048;

export async function formatComfyReferenceDataUrl(
  body: Buffer,
  options: {
    sprite?: boolean;
    matteRole?: ArtReference["role"];
    requireSpriteDimensions?: boolean;
    maxReferenceDimension?: number;
    limitInputPixels?: number;
    autoOrient?: boolean;
  } = {}
): Promise<string> {
  const limitInputPixels =
    options.limitInputPixels ??
    (options.requireSpriteDimensions
      ? MAX_SPRITE_REFERENCE_DIMENSION * MAX_SPRITE_REFERENCE_DIMENSION
      : 16_777_216);
  const pipeline = sharp(body, { limitInputPixels });
  const { width, height, orientation } = await pipeline.metadata();
  if (!width || !height) {
    throw new Error("Invalid sprite dimensions");
  }
  const oriented = options.autoOrient && (orientation ?? 1) >= 5;
  const effectiveWidth = oriented ? height : width;
  const effectiveHeight = oriented ? width : height;
  if (
    options.requireSpriteDimensions &&
    (effectiveWidth > MAX_SPRITE_REFERENCE_DIMENSION ||
      effectiveHeight > MAX_SPRITE_REFERENCE_DIMENSION)
  ) {
    throw new Error("Invalid sprite dimensions");
  }
  const base = options.autoOrient ? pipeline.rotate() : pipeline;
  const enlargeAsSprite =
    Boolean(options.sprite) &&
    effectiveWidth <= MAX_SPRITE_REFERENCE_DIMENSION &&
    effectiveHeight <= MAX_SPRITE_REFERENCE_DIMENSION;
  const matteHex = (options.matteRole ?? "prop") === "prop" ? "#ff00ff" : "#898589";

  const png = await (enlargeAsSprite
    ? base
        .flatten({ background: matteHex })
        .resize(effectiveWidth * 8, effectiveHeight * 8, { kernel: "nearest" })
    : base.flatten({ background: "#898589" }).resize({
        width: options.maxReferenceDimension ?? DEFAULT_MAX_REFERENCE_DIMENSION,
        height: options.maxReferenceDimension ?? DEFAULT_MAX_REFERENCE_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
  )
    .png()
    .toBuffer();

  return `data:image/png;base64,${png.toString("base64")}`;
}

export async function prepareReference(
  hash: string,
  role: ArtReference["role"]
): Promise<ArtReference> {
  if (!/^[0-9a-f]{64}$/i.test(hash)) throw new Error("Invalid art reference hash");
  const { getS3Object } = await import("./s3-storage");
  const { body } = await getS3Object({ key: `sha256/${hash.toLowerCase()}.png` });
  return prepareReferencePixels(body, role);
}

export async function prepareUploadedStyle(body: Buffer): Promise<ArtReference> {
  const png = await sharp(body, { limitInputPixels: 16_777_216 })
    .rotate()
    .resize({
      width: MAX_SPRITE_REFERENCE_DIMENSION,
      height: MAX_SPRITE_REFERENCE_DIMENSION,
      fit: "inside",
      withoutEnlargement: true,
    })
    .png()
    .toBuffer();
  return prepareReferencePixels(png, "style");
}

export async function prepareReferencePixels(
  body: Buffer,
  role: ArtReference["role"]
): Promise<ArtReference> {
  const url = await formatComfyReferenceDataUrl(body, {
    sprite: true,
    matteRole: role,
    requireSpriteDimensions: true,
  });
  return { role, url };
}
