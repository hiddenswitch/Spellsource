/**
 * @jest-environment node
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  apply1pxOutlineToRgba,
  compositeFrameToRgba,
  readAsepriteDocument,
  slicePivotToUnity50Ppu,
  SPELLSOURCE_OUTLINE_RGBA,
  writeAsepriteDocument,
  type AsepriteDocument,
} from "../../lib/aseprite-codec";
import { parseAsepriteBuffer } from "../../lib/aseprite-importer";

describe("aseprite-codec 1.3 binary reader & writer roundtrip", () => {
  test("roundtrips 32bpp RGBA with nested 0x2004 layer groups, 0x2018 tags, and 0x2022 50-PPU slice pivots", () => {
    const w = 16;
    const h = 20;

    // Layer 0: root group "CharacterRig"
    // Layer 1: child image layer "Body" (childLevel = 1)
    // Layer 2: nested subgroup "WeaponGroup" (isGroup = true, childLevel = 1)
    // Layer 3: grandchild image layer "Blade" (childLevel = 2)
    const bodyFrame0 = new Uint8Array(w * h * 4);
    const bodyOff = (10 * w + 8) * 4;
    bodyFrame0.set([224, 122, 95, 255], bodyOff);

    const bladeFrame0 = new Uint8Array(w * h * 4);
    const bladeOff = (5 * w + 12) * 4;
    bladeFrame0.set([158, 196, 240, 255], bladeOff);

    const bodyFrame1 = new Uint8Array(bodyFrame0);
    const movedOff = (9 * w + 8) * 4;
    bodyFrame1.set([224, 122, 95, 255], movedOff);

    const doc: AsepriteDocument = {
      width: w,
      height: h,
      colorDepth: 32,
      transparentPaletteIndex: 0,
      pixelsPerUnit: 50,
      palette: [
        { r: 0, g: 0, b: 0, a: 0, name: "transparent" },
        { r: 0x21, g: 0x21, b: 0x5c, a: 255, name: "outline" },
        { r: 224, g: 122, b: 95, a: 255, name: "ember" },
        { r: 158, g: 196, b: 240, a: 255, name: "sky" },
      ],
      layers: [
        { name: "CharacterRig", visible: true, isGroup: true, childLevel: 0, blendMode: 0, opacity: 255 },
        { name: "Body", visible: true, isGroup: false, childLevel: 1, blendMode: 0, opacity: 255 },
        { name: "WeaponGroup", visible: true, isGroup: true, childLevel: 1, blendMode: 0, opacity: 255 },
        { name: "Blade", visible: true, isGroup: false, childLevel: 2, blendMode: 0, opacity: 200 },
      ],
      frames: [
        {
          durationMs: 120,
          cels: [
            { layerIndex: 1, x: 0, y: 0, width: w, height: h, opacity: 255, rgba: bodyFrame0 },
            { layerIndex: 3, x: 0, y: 0, width: w, height: h, opacity: 255, rgba: bladeFrame0 },
          ],
        },
        {
          durationMs: 140,
          cels: [
            { layerIndex: 1, x: 0, y: 0, width: w, height: h, opacity: 255, rgba: bodyFrame1 },
            { layerIndex: 3, x: 0, y: 0, width: w, height: h, opacity: 255, linkedFrame: 0, rgba: bladeFrame0 },
          ],
        },
      ],
      tags: [
        { name: "Idle", from: 0, to: 1, loopDirection: "PingPong", color: [250, 185, 130] },
      ],
      slices: [
        {
          name: "Idle",
          keys: [
            {
              frameNumber: 0,
              x: 0,
              y: 0,
              width: w,
              height: h,
              center: { x: 2, y: 2, width: 12, height: 16 },
              pivot: { x: 8, y: 19 }, // 50 PPU foot pivot
            },
          ],
        },
      ],
    };

    const binary = writeAsepriteDocument(doc);
    const roundtripped = readAsepriteDocument(binary);

    expect(roundtripped.width).toBe(w);
    expect(roundtripped.height).toBe(h);
    expect(roundtripped.colorDepth).toBe(32);
    expect(roundtripped.frames).toHaveLength(2);
    expect(roundtripped.frames[0].durationMs).toBe(120);
    expect(roundtripped.frames[1].durationMs).toBe(140);

    // Nested 0x2004 group hierarchy preserved
    expect(roundtripped.layers).toHaveLength(4);
    expect(roundtripped.layers[0]).toMatchObject({ name: "CharacterRig", isGroup: true, childLevel: 0 });
    expect(roundtripped.layers[1]).toMatchObject({ name: "Body", isGroup: false, childLevel: 1 });
    expect(roundtripped.layers[2]).toMatchObject({ name: "WeaponGroup", isGroup: true, childLevel: 1 });
    expect(roundtripped.layers[3]).toMatchObject({
      name: "Blade",
      isGroup: false,
      childLevel: 2,
      opacity: 200,
    });

    // 0x2018 frame tags preserved
    expect(roundtripped.tags).toEqual([
      { name: "Idle", from: 0, to: 1, loopDirection: "PingPong", color: [250, 185, 130] },
    ]);

    // 0x2022 50 PPU slice pivot & 9-slice center preserved
    expect(roundtripped.slices).toHaveLength(1);
    expect(roundtripped.slices[0].name).toBe("Idle");
    expect(roundtripped.slices[0].keys[0].pivot).toEqual({ x: 8, y: 19 });
    expect(roundtripped.slices[0].keys[0].center).toEqual({ x: 2, y: 2, width: 12, height: 16 });

    const pivot50 = slicePivotToUnity50Ppu(roundtripped.slices[0].keys[0]);
    expect(pivot50.pixelsPerUnit).toBe(50);
    expect(pivot50.normalizedPivot.x).toBeCloseTo(8 / 16, 5);
    expect(pivot50.normalizedPivot.y).toBeCloseTo(1 - 19 / 20, 5);

    // Pixel fidelity across both direct cel and linked cel
    const comp0 = compositeFrameToRgba(roundtripped, 0);
    expect(Array.from(comp0.subarray(bodyOff, bodyOff + 4))).toEqual([224, 122, 95, 255]);
    expect(comp0[bladeOff + 3]).toBe(200);

    // Cross-verify binary compatibility with Spellsource's Unity-parallel `aseprite-importer.ts`
    const unityImported = parseAsepriteBuffer(Buffer.from(binary), {
      fileName: "beetle_knight",
      pixelsPerUnit: 50,
    });
    expect(unityImported.pixelsPerUnit).toBe(50);
    expect(unityImported.layers.filter((l) => l.isGroup)).toHaveLength(2);
    expect(unityImported.tags[0]).toMatchObject({
      name: "Idle",
      from: 0,
      to: 1,
      loopDirection: "PingPong",
    });
    expect(unityImported.sprites[0].pivot.x).toBeCloseTo(0.5, 5);
    expect(unityImported.sprites[0].pivot.y).toBeCloseTo(0.05, 5);
  });

  test("roundtrips 8bpp Indexed .aseprite with transparent palette index and applies 1px #21215c outline", () => {
    const w = 8;
    const h = 8;
    const celRgba = new Uint8Array(w * h * 4);
    const centerOff = (4 * w + 4) * 4;
    celRgba.set([242, 204, 143, 255], centerOff);

    const outlined = apply1pxOutlineToRgba(celRgba, w, h);
    const northOff = (3 * w + 4) * 4;
    expect(Array.from(outlined.subarray(northOff, northOff + 4))).toEqual(SPELLSOURCE_OUTLINE_RGBA);
    expect(Array.from(outlined.subarray(centerOff, centerOff + 4))).toEqual([242, 204, 143, 255]);

    const indexedDoc: AsepriteDocument = {
      width: w,
      height: h,
      colorDepth: 8,
      transparentPaletteIndex: 0,
      pixelsPerUnit: 50,
      palette: [
        { r: 0, g: 0, b: 0, a: 0 },
        { r: 0x21, g: 0x21, b: 0x5c, a: 255 },
        { r: 242, g: 204, b: 143, a: 255 },
      ],
      layers: [{ name: "IndexedSprite", visible: true, isGroup: false, childLevel: 0, blendMode: 0, opacity: 255 }],
      frames: [{ durationMs: 100, cels: [{ layerIndex: 0, x: 0, y: 0, width: w, height: h, opacity: 255, rgba: outlined }] }],
      tags: [],
      slices: [],
    };

    const encoded = writeAsepriteDocument(indexedDoc);
    const decoded = readAsepriteDocument(encoded);
    expect(decoded.colorDepth).toBe(8);
    const decodedPixels = decoded.frames[0].cels[0].rgba;
    expect(Array.from(decodedPixels.subarray(centerOff, centerOff + 4))).toEqual([242, 204, 143, 255]);
    expect(Array.from(decodedPixels.subarray(northOff, northOff + 4))).toEqual(SPELLSOURCE_OUTLINE_RGBA);
    expect(decodedPixels[0 + 3]).toBe(0); // corner remains transparent
  });

  test("golden .aseprite v1.3 binary conformance across 0x2004, 0x2005, 0x2018, 0x2019, and 0x2022 chunks (plus Python aseprite_codec.py parity)", () => {
    const rgba = new Uint8Array(4 * 4 * 4);
    rgba.set([0x21, 0x21, 0x5c, 255], (1 * 4 + 1) * 4);
    rgba.set([250, 185, 130, 255], (2 * 4 + 2) * 4);

    const goldenDoc: AsepriteDocument = {
      width: 4,
      height: 4,
      colorDepth: 32,
      transparentPaletteIndex: 0,
      pixelsPerUnit: 50,
      palette: [
        { r: 0, g: 0, b: 0, a: 0, name: "transparent" },
        { r: 0x21, g: 0x21, b: 0x5c, a: 255, name: "outline" },
        { r: 250, g: 185, b: 130, a: 255, name: "gold" },
      ],
      layers: [
        { name: "Root", visible: true, isGroup: true, childLevel: 0, blendMode: 0, opacity: 255 },
        { name: "Spark", visible: true, isGroup: false, childLevel: 1, blendMode: 0, opacity: 255 },
      ],
      frames: [
        {
          durationMs: 100,
          cels: [{ layerIndex: 1, x: 0, y: 0, width: 4, height: 4, opacity: 255, rgba }],
        },
        {
          durationMs: 100,
          cels: [
            { layerIndex: 1, x: 0, y: 0, width: 4, height: 4, opacity: 255, linkedFrame: 0, rgba },
          ],
        },
      ],
      tags: [{ name: "Cast", from: 0, to: 1, loopDirection: "Forward", color: [250, 185, 130] }],
      slices: [
        {
          name: "Origin",
          keys: [
            {
              frameNumber: 0,
              x: 0,
              y: 0,
              width: 4,
              height: 4,
              center: { x: 1, y: 1, width: 2, height: 2 },
              pivot: { x: 2, y: 3 },
            },
          ],
        },
      ],
    };

    const bytesA = Buffer.from(writeAsepriteDocument(goldenDoc));
    const bytesB = Buffer.from(writeAsepriteDocument(readAsepriteDocument(bytesA)));

    // 1. Deterministic byte-exact re-serialization
    expect(bytesB.equals(bytesA)).toBe(true);
    expect(bytesA.readUInt16LE(4)).toBe(0xa5e0);

    // 2. Walk binary frame headers and assert presence of 0x2004, 0x2005, 0x2018, 0x2019, 0x2022 chunks
    const seenChunkTypes = new Set<number>();
    let offset = 128;
    const frameCount = bytesA.readUInt16LE(6);
    expect(frameCount).toBe(2);
    for (let f = 0; f < frameCount; f++) {
      const frameBytes = bytesA.readUInt32LE(offset);
      expect(bytesA.readUInt16LE(offset + 4)).toBe(0xf1fa);
      const oldChunks = bytesA.readUInt16LE(offset + 6);
      const newChunks = bytesA.readUInt32LE(offset + 12);
      const chunkCount = newChunks || oldChunks;
      let chunkOff = offset + 16;
      for (let c = 0; c < chunkCount; c++) {
        const chunkSize = bytesA.readUInt32LE(chunkOff);
        const chunkType = bytesA.readUInt16LE(chunkOff + 4);
        seenChunkTypes.add(chunkType);
        chunkOff += chunkSize;
      }
      expect(chunkOff).toBe(offset + frameBytes);
      offset += frameBytes;
    }
    expect(seenChunkTypes.has(0x2004)).toBe(true); // Layer chunk
    expect(seenChunkTypes.has(0x2005)).toBe(true); // Cel chunk
    expect(seenChunkTypes.has(0x2018)).toBe(true); // Tags chunk
    expect(seenChunkTypes.has(0x2019)).toBe(true); // Palette chunk
    expect(seenChunkTypes.has(0x2022)).toBe(true); // Slice chunk

    // 3. Cross-check against Python spellsource_art_mcp/aseprite_codec.py when python3 + PIL are installed
    const pyPkgParent = path.resolve(
      __dirname,
      "../../../../spellsource-authoring-sandbox/python"
    );
    if (fs.existsSync(path.join(pyPkgParent, "spellsource_art_mcp", "aseprite_codec.py"))) {
      let hasPythonPil = false;
      try {
        execFileSync("python3", ["-c", "import PIL"], { stdio: "ignore" });
        hasPythonPil = true;
      } catch {
        hasPythonPil = false;
      }
      if (hasPythonPil) {
        const tmpFile = path.join(os.tmpdir(), `golden-ase-${process.pid}-${Date.now()}.aseprite`);
        fs.writeFileSync(tmpFile, bytesA);
        try {
          const pyOut = execFileSync(
            "python3",
            [
              "-c",
              [
                "import json, sys",
                "from spellsource_art_mcp.aseprite_codec import read_aseprite, write_aseprite",
                "doc = read_aseprite(sys.argv[1])",
                "reencoded = write_aseprite(doc)",
                "doc2 = read_aseprite(reencoded)",
                "print(json.dumps({",
                "  'w': doc2.width, 'h': doc2.height, 'frames': len(doc2.frames),",
                "  'layers': [(l.name, l.is_group, l.child_level) for l in doc2.layers],",
                "  'tags': [(t.name, t.from_frame, t.to_frame, t.loop_direction) for t in doc2.tags],",
                "  'slices': [(s.name, s.keys[0].pivot) for s in doc2.slices],",
                "}))",
              ].join("\n"),
              tmpFile,
            ],
            {
              env: { ...process.env, PYTHONPATH: pyPkgParent },
              encoding: "utf8",
            }
          );
          const parsed = JSON.parse(pyOut.trim());
          expect(parsed).toEqual({
            w: 4,
            h: 4,
            frames: 2,
            layers: [
              ["Root", true, 0],
              ["Spark", false, 1],
            ],
            tags: [["Cast", 0, 1, "Forward"]],
            slices: [["Origin", [2, 3]]],
          });
        } finally {
          fs.rmSync(tmpFile, { force: true });
        }
      }
    }
  });
});
