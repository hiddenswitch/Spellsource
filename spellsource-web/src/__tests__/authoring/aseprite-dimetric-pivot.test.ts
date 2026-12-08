import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import PixelCanvasEditor from "../../components/authoring/PixelCanvasEditor";
import {
  compositeFrameToRgba,
  computeAutoDimetricFootPivot,
  computeDimetric2to1Diamond,
  createBlankAsepriteDocument,
  readAsepriteDocument,
  setDocumentFootPivot,
  slicePivotToUnity50Ppu,
  writeAsepriteDocument,
  type AsepriteDocument,
} from "../../lib/aseprite-codec";
import { parseAsepriteBuffer } from "../../lib/aseprite-importer";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function installMockCanvas2d() {
  const calls: { op: string; args: unknown[] }[] = [];
  const spy = jest
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation(function (this: HTMLCanvasElement, contextId: string) {
      if (contextId !== "2d") return null;
      return {
        imageSmoothingEnabled: false,
        fillStyle: "#000",
        strokeStyle: "#000",
        lineWidth: 1,
        globalAlpha: 1,
        font: "10px monospace",
        fillRect: (...args: unknown[]) => calls.push({ op: "fillRect", args }),
        strokeRect: (...args: unknown[]) => calls.push({ op: "strokeRect", args }),
        beginPath: () => calls.push({ op: "beginPath", args: [] }),
        closePath: () => calls.push({ op: "closePath", args: [] }),
        moveTo: (...args: unknown[]) => calls.push({ op: "moveTo", args }),
        lineTo: (...args: unknown[]) => calls.push({ op: "lineTo", args }),
        stroke: () => calls.push({ op: "stroke", args: [] }),
        fill: () => calls.push({ op: "fill", args: [] }),
        save: () => calls.push({ op: "save", args: [] }),
        restore: () => calls.push({ op: "restore", args: [] }),
        setLineDash: (...args: unknown[]) => calls.push({ op: "setLineDash", args }),
        fillText: (...args: unknown[]) => calls.push({ op: "fillText", args }),
        createImageData: (w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        }),
        putImageData: () => undefined,
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        }),
        drawImage: () => undefined,
      } as unknown as CanvasRenderingContext2D;
    } as unknown as typeof HTMLCanvasElement.prototype.getContext);

  return { calls, restore: () => spy.mockRestore() };
}

describe("2:1 Dimetric Foot-Pivot Authoring & Nested 0x2004 Layer Groups (#1962)", () => {
  test("preserves nested 0x2004 layer groups (layerType 0|1, childLevel, flags) losslessly and skips group headers in compositeFrameToRgba", () => {
    const w = 16;
    const h = 16;
    const legsPixels = new Uint8Array(w * h * 4);
    legsPixels.set([129, 178, 154, 255], (13 * w + 7) * 4);

    const helmPixels = new Uint8Array(w * h * 4);
    helmPixels.set([242, 204, 143, 255], (4 * w + 8) * 4);

    // Accidental pixels placed on a group header index must be skipped during compositing & writing
    const accidentalGroupPixels = new Uint8Array(w * h * 4);
    accidentalGroupPixels.set([255, 0, 255, 255], (0 * w + 0) * 4);

    const doc: AsepriteDocument = {
      width: w,
      height: h,
      colorDepth: 32,
      transparentPaletteIndex: 0,
      pixelsPerUnit: 50,
      palette: [
        { r: 0, g: 0, b: 0, a: 0 },
        { r: 0x21, g: 0x21, b: 0x5c, a: 255 },
        { r: 129, g: 178, b: 154, a: 255 },
        { r: 242, g: 204, b: 143, a: 255 },
      ],
      layers: [
        {
          name: "UnitRootGroup",
          visible: true,
          editable: true,
          isGroup: true,
          layerType: 1,
          // bit 0 visible (1) | bit 1 editable (2) | bit 5 collapsed group (32) = 35
          flags: 35,
          childLevel: 0,
          blendMode: 0,
          opacity: 255,
        },
        {
          name: "Legs",
          visible: true,
          editable: false,
          isGroup: false,
          layerType: 0,
          // bit 0 visible (1) | bit 2 lock movement (4) = 5
          flags: 5,
          childLevel: 1,
          blendMode: 0,
          opacity: 255,
        },
        {
          name: "ArmorSubGroup",
          visible: true,
          editable: true,
          isGroup: true,
          layerType: 1,
          flags: 3,
          childLevel: 1,
          blendMode: 0,
          opacity: 255,
        },
        {
          name: "Helm",
          visible: true,
          editable: true,
          isGroup: false,
          layerType: 0,
          flags: 19, // bit 0 + bit 1 + bit 4 preferLinkedCels (16)
          childLevel: 2,
          blendMode: 0,
          opacity: 255,
        },
      ],
      frames: [
        {
          durationMs: 100,
          cels: [
            { layerIndex: 0, x: 0, y: 0, width: w, height: h, opacity: 255, rgba: accidentalGroupPixels },
            { layerIndex: 1, x: 0, y: 0, width: w, height: h, opacity: 255, rgba: legsPixels },
            { layerIndex: 3, x: 0, y: 0, width: w, height: h, opacity: 255, rgba: helmPixels },
          ],
        },
      ],
      tags: [{ name: "Idle", from: 0, to: 0, loopDirection: "Forward" }],
      slices: [],
    };

    const preComposite = compositeFrameToRgba(doc, 0);
    // Group header cel at (0,0) is ignored
    expect(preComposite[3]).toBe(0);
    expect(Array.from(preComposite.subarray((13 * w + 7) * 4, (13 * w + 7) * 4 + 4))).toEqual([
      129, 178, 154, 255,
    ]);
    expect(Array.from(preComposite.subarray((4 * w + 8) * 4, (4 * w + 8) * 4 + 4))).toEqual([
      242, 204, 143, 255,
    ]);

    const encoded = writeAsepriteDocument(doc);
    const decoded = readAsepriteDocument(encoded);

    expect(decoded.layers).toHaveLength(4);
    expect(decoded.layers[0]).toMatchObject({
      name: "UnitRootGroup",
      isGroup: true,
      layerType: 1,
      childLevel: 0,
      flags: 35,
    });
    expect(decoded.layers[1]).toMatchObject({
      name: "Legs",
      isGroup: false,
      layerType: 0,
      editable: false,
      childLevel: 1,
      flags: 5,
    });
    expect(decoded.layers[2]).toMatchObject({
      name: "ArmorSubGroup",
      isGroup: true,
      layerType: 1,
      childLevel: 1,
      flags: 3,
    });
    expect(decoded.layers[3]).toMatchObject({
      name: "Helm",
      isGroup: false,
      layerType: 0,
      childLevel: 2,
      flags: 19,
    });
    // Group cel was not written into binary cels
    expect(decoded.frames[0].cels.map((c) => c.layerIndex)).toEqual([1, 3]);

    // Hiding intermediate subgroup hides grandchild layer during compositing
    decoded.layers[2].visible = false;
    const hiddenSubgroupComposite = compositeFrameToRgba(decoded, 0);
    expect(hiddenSubgroupComposite[(4 * w + 8) * 4 + 3]).toBe(0);
    expect(hiddenSubgroupComposite[(13 * w + 7) * 4 + 3]).toBe(255);
  });

  test("computeAutoDimetricFootPivot & setDocumentFootPivot snap 0x2022 50-PPU slice pivot to bottom-center silhouette or blank fallback", () => {
    const w = 32;
    const h = 40;
    const blank = new Uint8Array(w * h * 4);

    const blankPivot = computeAutoDimetricFootPivot(blank, w, h);
    expect(blankPivot).toEqual({
      pivotX: 16,
      pivotY: 34, // Math.floor(40 * 0.85)
      bounds: null,
    });

    // Draw an asymmetric unit standing with left foot at (10, 35), right foot at (20, 36), head at (14, 8)
    const unitRgba = new Uint8Array(w * h * 4);
    const setOpaque = (x: number, y: number) => {
      const off = (y * w + x) * 4;
      unitRgba[off] = 224;
      unitRgba[off + 1] = 122;
      unitRgba[off + 2] = 95;
      unitRgba[off + 3] = 255;
    };
    setOpaque(14, 8);
    setOpaque(10, 35);
    setOpaque(20, 36);

    const detected = computeAutoDimetricFootPivot(unitRgba, w, h);
    expect(detected).toEqual({
      pivotX: 15, // Math.round((10 + 20) / 2)
      pivotY: 36, // maxY foot contact
      bounds: { minX: 10, minY: 8, maxX: 20, maxY: 36 },
    });

    const baseDoc = createBlankAsepriteDocument({ width: w, height: h, withFootPivotSlice: false });
    expect(baseDoc.slices).toHaveLength(0);

    const pivotedDoc = setDocumentFootPivot(baseDoc, detected.pivotX, detected.pivotY);
    expect(pivotedDoc.pixelsPerUnit).toBe(50);
    expect(pivotedDoc.slices[0].keys[0].pivot).toEqual({ x: 15, y: 36 });

    const binary = writeAsepriteDocument(pivotedDoc);
    const roundtripped = readAsepriteDocument(binary);
    expect(roundtripped.slices[0].keys[0].pivot).toEqual({ x: 15, y: 36 });

    const unity50 = slicePivotToUnity50Ppu(roundtripped.slices[0].keys[0]);
    expect(unity50.pixelsPerUnit).toBe(50);
    expect(unity50.worldOffsetUnits.x).toBeCloseTo(15 / 50, 5);
    expect(unity50.worldOffsetUnits.y).toBeCloseTo((40 - 36) / 50, 5);

    const imported = parseAsepriteBuffer(Buffer.from(binary), { pixelsPerUnit: 50 });
    expect(imported.sprites[0].pivot.x).toBeCloseTo(15 / 32, 5);
    expect(imported.sprites[0].pivot.y).toBeCloseTo(1 - 36 / 40, 5);
  });

  test("PixelCanvasEditor supports interactive Pivot tool, Auto 2:1 Foot Pivot button, 2:1 Dimetric Tile Guide overlay, and nested + Group creation", () => {
    const mock2d = installMockCanvas2d();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    try {
      const doc = createBlankAsepriteDocument({ width: 32, height: 32, withFootPivotSlice: true });
      // Paint a unit silhouette spanning x=[8..20], y=[10..28] -> bottom-center = (14, 28)
      for (const [x, y] of [
        [8, 22],
        [20, 28],
        [14, 10],
      ]) {
        const off = (y * 32 + x) * 4;
        doc.frames[0].cels[0].rgba.set([0x9e, 0xc4, 0xf0, 255], off);
      }

      let latestDoc: AsepriteDocument = doc;
      act(() => {
        root.render(
          React.createElement(PixelCanvasEditor, {
            initialDocument: doc,
            cardName: "dimetric_vanguard",
            onDocumentChange: (next) => {
              latestDoc = next;
            },
          })
        );
      });

      // 1. Click "Auto 2:1 Foot Pivot" -> snaps slice pivot to (14, 28)
      const autoBtn = container.querySelector(
        '[data-testid="auto-dimetric-foot-pivot-btn"]'
      ) as HTMLButtonElement;
      expect(autoBtn).not.toBeNull();
      act(() => {
        autoBtn.click();
      });

      expect(latestDoc.slices[0].keys[0].pivot).toEqual({ x: 14, y: 28 });
      const readout = container.querySelector('[data-testid="unity-50ppu-readout"]');
      expect(readout?.textContent).toContain("0.28u"); // 14 / 50 = 0.28u
      expect(readout?.textContent).toContain("0.08u"); // (32 - 28) / 50 = 0.08u

      // 2. Select "pivot" tool and click on canvas to move pivot interactively to (18, 25)
      const pivotToolBtn = container.querySelector(
        '[data-testid="pixel-tool-pivot"]'
      ) as HTMLButtonElement;
      expect(pivotToolBtn).not.toBeNull();
      act(() => {
        pivotToolBtn.click();
      });

      const canvas = container.querySelector("canvas") as HTMLCanvasElement;
      jest.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 0,
        right: 32 * 6,
        bottom: 32 * 6,
        width: 32 * 6,
        height: 32 * 6,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      act(() => {
        canvas.dispatchEvent(
          new MouseEvent("pointerdown", {
            bubbles: true,
            button: 0,
            clientX: 18 * 6 + 2,
            clientY: 25 * 6 + 2,
          })
        );
      });
      expect(latestDoc.slices[0].keys[0].pivot).toEqual({ x: 18, y: 25 });

      // 3. Toggle "2:1 Dimetric Tile Guide" checkbox -> draws non-destructive 2:1 diamond without altering frame pixels
      const pixelsBeforeGuide = new Uint8Array(compositeFrameToRgba(latestDoc, 0));
      mock2d.calls.length = 0;

      const guideCheckbox = container.querySelector(
        '[data-testid="dimetric-tile-guide-checkbox"]'
      ) as HTMLInputElement;
      expect(guideCheckbox).not.toBeNull();
      act(() => {
        guideCheckbox.click();
      });

      const expectedDiamond = computeDimetric2to1Diamond(
        18 * 6 + 3,
        25 * 6 + 3,
        32 * 6
      );
      expect(expectedDiamond.tileWidth).toBe(192);
      expect(expectedDiamond.tileHeight).toBe(96);
      expect(
        mock2d.calls.some(
          (c) =>
            c.op === "moveTo" &&
            c.args[0] === expectedDiamond.top.x &&
            c.args[1] === expectedDiamond.top.y
        )
      ).toBe(true);
      expect(Array.from(compositeFrameToRgba(latestDoc, 0))).toEqual(
        Array.from(pixelsBeforeGuide)
      );

      // 4. Create nested + Group and child + Layer in layer tree
      const addGroupBtn = container.querySelector(
        '[data-testid="add-group-btn"]'
      ) as HTMLButtonElement;
      const addLayerBtn = container.querySelector(
        '[data-testid="add-layer-btn"]'
      ) as HTMLButtonElement;
      act(() => {
        addGroupBtn.click();
      });
      expect(latestDoc.layers[latestDoc.layers.length - 1]).toMatchObject({
        isGroup: true,
        layerType: 1,
      });
      act(() => {
        addLayerBtn.click();
      });
      const addedChild = latestDoc.layers[latestDoc.layers.length - 1];
      expect(addedChild.isGroup).toBe(false);
      expect(addedChild.childLevel).toBeGreaterThanOrEqual(1);
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
      mock2d.restore();
    }
  });
});
