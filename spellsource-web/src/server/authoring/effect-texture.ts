import {createHash} from "node:crypto";
import sharp from "sharp";
import type {AuthoringCardEntry, ParticleHierarchySpec} from "../../lib/authoring-types";
import {pngDimensions} from "../../lib/png-dimensions";

export function textureKey(card: string, name: string, base64: string) {
  return createHash("sha256").update(JSON.stringify([card,name,base64])).digest("hex");
}

// The editor works on the packed sheet. Changing its dimensions would invalidate
// frame rectangles, so only replace pixels and retain all authored bindings.
export async function editEffectTexture(entry: AuthoringCardEntry, name: string, asset: string, png: Buffer) {
  const previous = entry.cardDesc.art?.particleHierarchyJson;
  if (!previous) throw new Error("This card no longer has a particle effect.");
  const spec = JSON.parse(previous) as ParticleHierarchySpec;
  const matches = spec.inlineTextures.filter(texture=>texture.name===name);
  const texture = matches[0];
  if (matches.length !== 1 || textureKey(entry.cardKey,name,texture.base64Png)!==asset)
    throw new Error("The effect texture changed. Reopen it from the current revision.");
  const before = pngDimensions(Buffer.from(texture.base64Png,"base64"));
  const after = pngDimensions(png);
  if (after.width!==before.width || after.height!==before.height)
    throw new Error("Keep the original animation sheet dimensions.");
  texture.base64Png = (await sharp(png,{limitInputPixels:4194304}).png().toBuffer()).toString("base64");
  const hierarchy = JSON.stringify(spec);
  return {previous,hierarchy,entry:{...entry,cardDesc:{...entry.cardDesc,
    art:{...entry.cardDesc.art,particleHierarchyJson:hierarchy}}}};
}
