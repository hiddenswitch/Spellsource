import sharp from "sharp";
import type { ArtReference } from "./art-prompt";

export const MAX_SPRITE_REFERENCE_DIMENSION = 512;
export const AUTO_SPRITE_UPSCALE_MAX_DIMENSION = 192;
export const DEFAULT_MAX_REFERENCE_DIMENSION = 2048;

export async function formatComfyReferenceDataUrl(
  body: Buffer,
  options: {
    sprite?: boolean;
    matteRole?: ArtReference["role"];
    matteHexOverride?: string;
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
  const defaultMatteHex = enlargeAsSprite
    ? (options.matteRole ?? "prop") === "prop"
      ? "#ff00ff"
      : "#898589"
    : (options.matteRole ?? "prop") === "prop"
      ? "#ffffff"
      : "#898589";
  const matteHex = options.matteHexOverride ?? defaultMatteHex;

  const png = await (enlargeAsSprite
    ? base
        .flatten({ background: matteHex })
        .resize(effectiveWidth * 8, effectiveHeight * 8, { kernel: "nearest" })
    : base.flatten({ background: matteHex }).resize({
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
  return prepareReferencePixels(body, role, { isPixelSprite: true });
}

export async function prepareUploadedStyle(body: Buffer): Promise<ArtReference> {
  const meta = await sharp(body, { limitInputPixels: 16_777_216 }).metadata();
  const isNativeSprite =
    Boolean(meta.width && meta.height) &&
    meta.width! <= AUTO_SPRITE_UPSCALE_MAX_DIMENSION &&
    meta.height! <= AUTO_SPRITE_UPSCALE_MAX_DIMENSION;
  if (isNativeSprite) {
    return prepareReferencePixels(body, "style", { isPixelSprite: true });
  }
  const url = await formatComfyReferenceDataUrl(body, {
    sprite: false,
    matteRole: "style",
    maxReferenceDimension: 1024,
    autoOrient: true,
  });
  return { role: "style", url };
}

export async function prepareReferencePixels(
  body: Buffer,
  role: ArtReference["role"],
  options?: { isPixelSprite?: boolean }
): Promise<ArtReference> {
  const meta = await sharp(body, { limitInputPixels: 16_777_216 }).metadata();
  if (!meta.width || !meta.height) {
    throw new Error("Invalid sprite dimensions");
  }
  const treatAsSprite =
    options?.isPixelSprite ??
    (meta.width <= AUTO_SPRITE_UPSCALE_MAX_DIMENSION &&
      meta.height <= AUTO_SPRITE_UPSCALE_MAX_DIMENSION);
  const url = await formatComfyReferenceDataUrl(body, {
    sprite: treatAsSprite,
    matteRole: role,
    requireSpriteDimensions: treatAsSprite,
    maxReferenceDimension: 1024,
    autoOrient: !treatAsSprite,
  });
  return { role, url };
}
