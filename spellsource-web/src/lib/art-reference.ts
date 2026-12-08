import sharp from "sharp";
import { getS3Object } from "./s3-storage";
import type { ArtReference } from "./art-prompt";

export async function prepareReference(hash: string, role: ArtReference["role"]): Promise<ArtReference> {
  if (!/^[0-9a-f]{64}$/i.test(hash)) throw new Error("Invalid art reference hash");
  const { body } = await getS3Object({key: `sha256/${hash.toLowerCase()}.png`});
  const sprite = sharp(body, { limitInputPixels: 512 * 512 });
  const { width, height } = await sprite.metadata();
  if (!width || !height || width > 512 || height > 512) throw new Error("Invalid sprite dimensions");
  const png = await sprite.flatten({background: role === "prop" ? "#ff00ff" : "#898589"})
    .resize(width * 8, height * 8, {kernel: "nearest"}).png().toBuffer();
  return {role, url: `data:image/png;base64,${png.toString("base64")}`};
}
