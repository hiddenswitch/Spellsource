/** @jest-environment node */
import sharp from "sharp";
import {animatedBattlefield} from "../../lib/battlefield-recording";
import type {CastFrame} from "../../lib/cast-review";

test("a two-second battlefield recording preserves 120 ordered lossless frames and their exact timing", async () => {
  const frames: CastFrame[] = [];
  const pixels = [];
  for (let i = 0; i < 120; i++) {
    const rgba = Buffer.from([i, 204, 247, 255, ...(i % 2 ? [0, 0, 0, 0] : [7, 36, 82, 255])]);
    pixels.push(rgba);
    const image = await sharp(rgba, {raw: {width: 2, height: 1, channels: 4}}).webp({lossless: true}).toBuffer();
    frames.push({url: "data:image/webp;base64," + image.toString("base64"), ms: Math.round(i * 1000 / 60)});
  }
  const blob = animatedBattlefield(frames, 2, 1);
  expect(blob.type).toBe("image/webp");
  const image = sharp(Buffer.from(await blob.arrayBuffer()), {animated: true});
  const meta = await image.metadata();
  expect(meta).toMatchObject({format: "webp", width: 2, pageHeight: 1, pages: 120, loop: 0});
  expect(meta.delay).toEqual(Array(40).fill([17, 16, 17]).flat());
  expect(meta.delay!.reduce((a, b) => a + b)).toBe(2000);
  expect(await image.raw().toBuffer()).toEqual(Buffer.concat(pixels));
  expect(() => animatedBattlefield(frames, 1, 1)).toThrow(/changed size/);
  expect(() => animatedBattlefield([], 2, 1)).toThrow(/length/);
});

test("a PNG fallback or a lossy WebP must never masquerade as a lossless recording", async () => {
  const lossy = await sharp({create: {width: 2, height: 2, channels: 3, background: "#334488"}}).webp().toBuffer();
  for (const url of ["data:image/png;base64,iVBORw0KGgo=", "data:image/webp;base64," + lossy.toString("base64")]) {
    expect(() => animatedBattlefield(Array(120).fill({url, ms: 0}), 2, 2)).toThrow(/lossless/i);
  }
});
