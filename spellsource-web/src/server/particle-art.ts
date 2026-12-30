import sharp from "sharp";
import {particleCanvas, particleCell, particleGrid, ParticleInputError} from "../lib/art-prompt";
import {uploadedFile} from "../lib/authoring-uploads";

const grid = {width: particleGrid, height: particleGrid, channels: 4 as const};
const center = (span: number, inside: number) => Math.floor((inside - span) / 2);

/** The only enlargement is the LoRA's exact 8x input encoding. Preserve the drawn pivot. */
export async function particleGuide(bytes: Buffer, size: number, matte: string) {
  const png = sharp(bytes, {limitInputPixels: particleCell ** 2});
  const meta = await png.metadata().catch(() => undefined);
  if (meta?.format !== "png" || !meta.width || !meta.height || meta.width > size || meta.height > size || (meta.pages ?? 1) !== 1) {
    throw new ParticleInputError(`Supply one 1× PNG guide up to ${size}×${size} including padding. Trim transparent borders, then redraw any excess ink at 1×. The service adds the margin.`);
  }
  const {data, info} = await png.ensureAlpha().raw().toBuffer({resolveWithObject: true});
  const alpha = data.filter((_, i) => i % 4 === 3);
  if (!alpha.includes(255) || alpha.some(value => value !== 0 && value !== 255)) {
    throw new ParticleInputError("Draw a visible guide with hard, binary alpha.");
  }
  const raster = await sharp({create: {...grid, background: matte}}).composite([{
    input: data, raw: info, left: center(info.width, particleGrid), top: center(info.height, particleGrid),
  }]).png().toBuffer();
  const canvas = await sharp(raster).removeAlpha().resize(particleCanvas, particleCanvas, {kernel: "nearest"}).png().toBuffer();
  return "data:image/png;base64," + canvas.toString("base64");
}

export interface ParticleCandidate {
  inkPx: [number, number];
  pixels: number;
  colors: number;
  status: "fit" | "empty" | "redraw";
  reason?: string;
  workspacePath?: string;
  pngUrl?: string;
  sha256?: string;
}

type Sink = (bytes: Buffer, filename: string) => Promise<{sha256: string; artUrl: string}>;

/** Evaluate every alpha-bearing pixel, including disconnected marks. Never crop into ink. */
export async function finishParticle(bytes: Buffer, size: number, save: Sink): Promise<ParticleCandidate> {
  const {data, info} = await sharp(bytes, {limitInputPixels: particleGrid ** 2}).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  if (info.width !== particleGrid || info.height !== particleGrid) throw new Error("Expected a native 16x16 Krea particle grid.");
  let left = particleGrid, top = particleGrid, right = -1, bottom = -1, pixels = 0, soft = false;
  const colors = new Set<number>();
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const x = (i / 4) % particleGrid, y = Math.floor(i / 4 / particleGrid);
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
    soft ||= data[i + 3] !== 255;
    colors.add(data.readUIntBE(i, 3));
    pixels++;
  }
  if (!pixels) return {status: "empty", inkPx: [0, 0], pixels, colors: 0, reason: "Try a solid two-color guide or another seed."};
  const width = right - left + 1, height = bottom - top + 1;
  const reason = soft ? "Redraw partial alpha at 1x."
    : left === 0 || top === 0 || right === particleGrid - 1 || bottom === particleGrid - 1 ? "Check the matte and clipped edges."
    : width > size || height > size ? "Redraw the contour or use a smaller guide. Keep native pitch." : undefined;
  let out = bytes;
  if (!reason) {
    const tile = Buffer.alloc(particleCell ** 2 * 4);
    for (let row = 0; row < height; row++) {
      const start = ((top + row) * particleGrid + left) * 4;
      const dest = ((center(height, particleCell) + row) * particleCell + center(width, particleCell)) * 4;
      data.copy(tile, dest, start, start + width * 4);
    }
    out = await sharp(tile, {raw: {width: particleCell, height: particleCell, channels: 4}}).png().toBuffer();
  }
  const {sha256, artUrl} = await save(out, reason ? "particle-draft.png" : "particle.png");
  const file = uploadedFile(artUrl);
  return {inkPx: [width, height], pixels, colors: colors.size, sha256,
    ...(file && {workspacePath: "/workspace/uploads/" + file.name}),
    ...(reason ? {status: "redraw", reason} : {status: "fit", pngUrl: artUrl})};
}

/** Show the original field, including margin and rejected marks, in batch order. */
export async function particleProof(images: Buffer[]) {
  const width = images.length * (particleGrid + 1) + 1;
  const strip = await sharp({create: {...grid, width, height: particleGrid + 2, background: "#17182f"}})
    .composite(images.flatMap((input, i) => {
      const pos = {left: 1 + i * (particleGrid + 1), top: 1};
      return [{...pos, input: {create: {...grid, background: "#393850"}}}, {...pos, input}];
    })).png().toBuffer();
  return sharp(strip).resize(width * 8, undefined, {kernel: "nearest"}).png().toBuffer({resolveWithObject: true});
}
