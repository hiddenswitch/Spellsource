import React, { act } from "react";
import { createRoot } from "react-dom/client";
import sharp from "sharp";
import AuthoringMultimediaCard from "../../components/authoring/AuthoringMultimediaCard";
import {
  createBlankAsepriteDocument,
  readAsepriteDocument,
  writeAsepriteDocument,
} from "../../lib/aseprite-codec";
import {
  parseEditorAction,
  rasterizeBresenhamPath,
} from "../../lib/besprited-operations";
import {
  reviewFrames,
  reviewPrompt,
  type CastFrame,
} from "../../lib/cast-review";
import { uploadUrl } from "../../lib/authoring-uploads";
import { renderVfxPreviewPng } from "../../server/authoring/core/card-png-renderer";
import {
  editAsepriteInputSchema,
  SpellsourceToolCore,
} from "../../server/authoring/core/tool-core";

jest.mock("../../pages/api/art/generate", () => ({
  submitArtPrompt: jest.fn(),
}));

jest.mock("../../lib/redis-client", () => ({
  __esModule: true,
  default: {
    zrangebyscore: jest.fn(async () => []),
    mget: jest.fn(async () => []),
    multi: jest.fn(() => ({
      set: jest.fn().mockReturnThis(),
      zadd: jest.fn().mockReturnThis(),
      expire: jest.fn().mockReturnThis(),
      del: jest.fn().mockReturnThis(),
      zrem: jest.fn().mockReturnThis(),
      zremrangebyscore: jest.fn().mockReturnThis(),
      exec: jest.fn(async () => []),
    })),
    expire: jest.fn(async () => 0),
    get: jest.fn(async () => null),
    set: jest.fn(async () => null),
    getdel: jest.fn(async () => null),
    eval: jest.fn(async () => 0),
  },
}));

const mockPutUpload = jest.fn(async (name: string) => ({
  name: `${"e".repeat(64)}-${name}`,
}));
const mockPutArtifact = jest.fn(async (name: string) => ({
  workspacePath: `/workspace/artifacts/${name}`,
}));
jest.mock("../../server/authoring/user-files", () => ({
  userUploadStore: () => ({
    put: mockPutUpload,
    putArtifact: mockPutArtifact,
    get: jest.fn(),
    close: jest.fn(),
  }),
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { submitArtPrompt } = jest.requireMock("../../pages/api/art/generate") as {
  submitArtPrompt: jest.Mock;
};

describe("Issue #2166 — Native Particle & Status Review Loop, Reference-Only VFX Concepts, and Typed Besprited Headless/Live Operations", () => {
  describe("1. Four #2166 Authored VFX & Persistent Status Parts + UI Disclosure & Zero SVG Circle Storyboards", () => {
    test("Cast: supports target-only Index Spark anchor regression, source-only self-cast, and multi-target single cast cue in reviewFrames & reviewPrompt", () => {
      // Target-only Index Spark: zero source cast particles, impact only on target 21
      const indexSparkFrames: CastFrame[] = [
        {
          url: "data:image/png;base64,frame0",
          ms: 0,
          sourceId: 9,
          target: 21,
          visible: false,
          completed: 0,
          phase: "cast",
          rendered: {
            sourcePos: [-3.2, -1.5, 0],
            targetPos: [2.4, 1.8, 0],
            effectFootprint: [0, 0],
            targetFootprint: [0.56, 0.8],
          },
        },
        {
          url: "data:image/png;base64,frame1",
          ms: 100,
          sourceId: 9,
          target: 21,
          visible: true,
          completed: 0,
          phase: "impact",
          rendered: {
            sourcePos: [-3.2, -1.5, 0],
            targetPos: [2.4, 1.8, 0],
            effectPos: [2.4, 1.8, 0],
            effectFootprint: [0.64, 0.64],
            targetFootprint: [0.56, 0.8],
          },
        },
        {
          url: "data:image/png;base64,frame2",
          ms: 300,
          sourceId: 9,
          target: 21,
          visible: true,
          completed: 0,
          phase: "impact",
          rendered: {
            effectPos: [2.4, 1.8, 0],
            effectFootprint: [0.72, 0.72],
            targetFootprint: [0.56, 0.8],
          },
        },
        {
          url: "data:image/png;base64,frame3",
          ms: 500,
          sourceId: 9,
          target: 21,
          visible: false,
          completed: 1,
        },
      ];

      const selectedSpark = reviewFrames(indexSparkFrames, 1);
      expect(selectedSpark.length).toBeGreaterThanOrEqual(2);
      const sparkPrompt = reviewPrompt(selectedSpark, "spell_index_spark", false, 9);
      expect(sparkPrompt).toContain("spell_index_spark");
      expect(sparkPrompt).toContain("target 21");
      expect(sparkPrompt).toMatch(/footprint|render/i);

      // Source-only / untargeted cast & multi-target volley
      const multiTargetFrames: CastFrame[] = [
        {
          url: "data:image/png;base64,mt0",
          ms: 0,
          sourceId: 9,
          targetIds: [17, 19, 21],
          visible: true,
          completed: 0,
          phase: "cast",
        },
        {
          url: "data:image/png;base64,mt1",
          ms: 250,
          sourceId: 9,
          targetIds: [17, 19, 21],
          visible: true,
          completed: 0,
          phase: "flight_midpoint",
        },
        {
          url: "data:image/png;base64,mt2",
          ms: 500,
          sourceId: 9,
          targetIds: [17, 19, 21],
          visible: true,
          completed: 0,
          phase: "impact",
        },
      ];
      const mtPrompt = reviewPrompt(multiTargetFrames, "spell_arcane_volley", false, 9);
      expect(mtPrompt).toContain("17, 19, 21");
      expect(mtPrompt).toMatch(/cast cue plays once/i);
    });

    test("Flight & Impact: captures departure, midpoint, arrival tangent metadata, disappearing target, and separate entity IDs vs rendered footprint", () => {
      const flightFrames: CastFrame[] = [
        {
          url: "data:image/png;base64,f0",
          ms: 80,
          sourceId: 9,
          target: 25,
          visible: true,
          completed: 0,
          phase: "flight_departure",
          rendered: {
            sourcePos: [-2.0, -1.6, 0],
            targetPos: [2.2, 1.7, 0],
            effectPos: [-1.7, -1.1, 0],
            tangentDeg: 60,
          },
        },
        {
          url: "data:image/png;base64,f1",
          ms: 340,
          sourceId: 9,
          target: 25,
          visible: true,
          completed: 0,
          phase: "flight_midpoint",
          rendered: {
            effectPos: [0.1, 0.9, 0],
            tangentDeg: 15,
          },
        },
        {
          url: "data:image/png;base64,f2",
          ms: 620,
          sourceId: 9,
          target: 25,
          visible: true,
          completed: 0,
          phase: "flight_arrival",
          targetDisappeared: true,
          rendered: {
            effectPos: [2.2, 1.7, 0],
            tangentDeg: -45,
            effectFootprint: [0.88, 0.88],
            targetFootprint: [1.08, 1.5],
          },
        },
      ];

      const selected = reviewFrames(flightFrames, 1);
      expect(selected.map((f) => f.ms)).toEqual([80, 340, 620]);
      const prompt = reviewPrompt(selected, "spell_frost_lance", false, 9);
      expect(prompt).toMatch(/tangent/i);
      expect(prompt).toMatch(/disappeared before impact/i);
      expect(prompt).toContain("0.88×0.88");
      expect(prompt).toContain("1.08×1.5");
    });

    test("Persistent enchantment / status: selects first loop frame, last loop frame, and post-removal board frame, and tailors critique prompt for Frozen and Shield lifecycles", () => {
      const frozenLifecycle: CastFrame[] = [
        {
          url: "data:image/png;base64,s0",
          ms: 0,
          sourceId: 10,
          target: 23,
          visible: true,
          statusKind: "frozen",
          phase: "status_apply",
          stacks: 1,
          hostSlot: 1,
          hostSilhouette: "Dryad (28x40)",
        },
        {
          url: "data:image/png;base64,s1",
          ms: 100,
          sourceId: 10,
          target: 23,
          visible: true,
          statusKind: "frozen",
          phase: "status_loop_start",
          stacks: 1,
          hostSlot: 1,
          hostSilhouette: "Dryad (28x40)",
        },
        {
          url: "data:image/png;base64,s2",
          ms: 400,
          sourceId: 10,
          target: 23,
          visible: true,
          statusKind: "frozen",
          phase: "status_refresh",
          stacks: 2,
          providers: ["spell_frost_nova", "minion_water_elemental"],
          hostSlot: 2,
          hostSilhouette: "Tank Demon (54x75)",
        },
        {
          url: "data:image/png;base64,s3",
          ms: 900,
          sourceId: 10,
          target: 23,
          visible: true,
          statusKind: "frozen",
          phase: "status_loop_end",
          stacks: 2,
          hostSlot: 2,
          hostSilhouette: "Tank Demon (54x75)",
        },
        {
          url: "data:image/png;base64,s4",
          ms: 1100,
          sourceId: 10,
          target: 23,
          visible: false,
          statusKind: "frozen",
          phase: "status_removed",
          stacks: 0,
          hostSlot: 2,
          hostSilhouette: "Tank Demon (54x75)",
        },
      ];

      // Select the mid-lifecycle refresh/move/silhouette frame (index 2);
      // reviewFrames must include first loop frame (100ms), selected frame (400ms), last loop frame (900ms), and post-removal board frame (1100ms)!
      const chosen = reviewFrames(frozenLifecycle, 2);
      expect(chosen.map((f) => f.ms)).toEqual([100, 400, 900, 1100]);

      const frozenPrompt = reviewPrompt(chosen, "status_frozen_ice", false, 10);
      expect(frozenPrompt).toMatch(/shell.*silhouette|contact between.*shell and.*silhouette/i);
      expect(frozenPrompt).toMatch(/after removal/i);
      expect(frozenPrompt).toMatch(/stacks|providers/i);

      const shieldFrames: CastFrame[] = chosen.map((f) => ({ ...f, statusKind: "shield" }));
      const shieldPrompt = reviewPrompt(shieldFrames, "status_divine_shield", false, 10);
      expect(shieldPrompt).toMatch(/outline stays attached/i);
      expect(shieldPrompt).toMatch(/creature and stat gems remain readable/i);
    });

    test("UI Polish: build_spell_vfx reply keeps reference frames & tool history behind a <details> disclosure, exposes Edit in Besprited in action row, and renderVfxPreviewPng uses pixel cel strips without fake SVG circles", async () => {
      const blank = createBlankAsepriteDocument({ width: 16, height: 16 });
      // Paint a bright cyan pixel on cel 0
      blank.frames[0].cels[0].rgba.set([100, 220, 255, 255], 0);
      const celPng = await sharp(Buffer.from(blank.frames[0].cels[0].rgba), {
        raw: { width: 16, height: 16, channels: 4 },
      })
        .png()
        .toBuffer();
      const celPngBase64 = celPng.toString("base64");

      const spec = {
        schemaVersion: "1.0" as const,
        effectCategory: "SpellVfx" as const,
        inlineTextures: [
          {
            name: "ice_dart_sheet",
            textureId: "ice_dart_sheet",
            base64Png: celPngBase64,
            gridCols: 1,
            gridRows: 1,
            pixelsPerUnit: 50 as const,
            framesPerSecond: 10,
          },
        ],
        root: { name: "ice_dart" },
      };

      const preview = await renderVfxPreviewPng("spell_ice_dart", spec as any, ["#9ec4f0"]);
      const meta = await sharp(Buffer.from(preview.base64Data, "base64")).metadata();
      expect(meta.format).toBe("png");
      expect(meta.width).toBeGreaterThan(0);
      expect(meta.height).toBeGreaterThan(0);
      // Verify the rendered cel strip actually contains our exact nearest-neighbor source pixel [100, 220, 255]
      const rawPreview = await sharp(Buffer.from(preview.base64Data, "base64"))
        .ensureAlpha()
        .raw()
        .toBuffer();
      let foundExactPixel = false;
      for (let i = 0; i + 3 < rawPreview.length; i += 4) {
        if (
          rawPreview[i] === 100 &&
          rawPreview[i + 1] === 220 &&
          rawPreview[i + 2] === 255 &&
          rawPreview[i + 3] === 255
        ) {
          foundExactPixel = true;
          break;
        }
      }
      expect(foundExactPixel).toBe(true);

      const container = document.createElement("div");
      const root = createRoot(container);
      try {
        await act(async () => {
          root.render(
            <AuthoringMultimediaCard
              toolName="build_spell_vfx"
              toolCallId="vfx-ice-dart"
              result={{
                cardKey: "spell_ice_dart",
                revisionId: "rev-2",
                previousHierarchy: JSON.stringify({ ...spec, root: { name: "ice_dart_old" } }),
                particleHierarchySpec: spec,
                summaryText: "Adjusted ice dart mass and tail lifetime.",
                media: [
                  {
                    kind: "vfx_preview",
                    title: "Cel strip",
                    base64: preview.base64Data,
                    mimeType: "image/png",
                  },
                ],
              }}
            />
          );
        });

        // No fake SVG <circle> anywhere in effect reply
        expect(container.querySelectorAll("svg circle")).toHaveLength(0);
        // Primary reply shows native battlefield preview + Edit in Besprited
        expect(container.querySelector('[aria-label="Effect preview"]')).not.toBeNull();
        expect(container.querySelector('[aria-label="Edit in Besprited"]')).not.toBeNull();
        // Reference frames & tool history live behind a <details> disclosure (collapsed by default)
        const disclosure = container.querySelector("details");
        expect(disclosure).not.toBeNull();
        expect(disclosure?.hasAttribute("open")).toBe(false);
      } finally {
        await act(async () => root.unmount());
      }
    });
  });

  describe("2. Reference-Only VFX Concept Action in generate_card_art_variations", () => {
    test("spell portrait guard blocks portrait generation on a SPELL card, while purpose='vfx_concept' or 'reference_only' stores private reference art without touching assigned card art", async () => {
      const owner = "11111111-1111-4111-8111-111111111111";
      const assignedHash = "f".repeat(64);
      const cardsMap = {
        spell_frost_bolt: {
          cardKey: "spell_frost_bolt",
          artHash: assignedHash,
          cardDesc: {
            name: "Frost Bolt",
            type: "SPELL",
            baseManaCost: 2,
            targetSelection: "ANY",
            spell: { class: "DamageSpell", value: 3 },
            art: { sprite: { named: `/art/${assignedHash}.png` } },
          },
        },
      };

      const appendArtSeries = jest.fn();
      const commitProjectPatch = jest.fn();
      const core = new SpellsourceToolCore({
        userSub: owner,
        projectId: "22222222-2222-4222-8222-222222222222",
        threadId: "33333333-3333-4333-8333-333333333333",
        accessToken: "token",
        gqlClient: { appendArtSeries, commitProjectPatch } as any,
        sandboxClient: {
          callInPodArtMcpTool: jest.fn(async () => ({ enhancedPrompt: "enhanced" })),
        } as any,
        quotaManager: {
          acquireLease: async () => ({ release: jest.fn() }),
          recordUsage: jest.fn(),
        } as any,
        getHeadState: async () => ({
          headRevisionId: "rev-1",
          cardsMap: JSON.parse(JSON.stringify(cardsMap)) as any,
          testsMap: {},
          generationContext: { nextSeriesIndex: 0, badges: {} },
        }),
        onGenerationContextUpdated: jest.fn(),
      });

      // 1. Default / card_sprite on a SPELL card is blocked by the spell portrait guard
      await expect(
        core.generateCardArtVariations({
          cardKey: "spell_frost_bolt",
          purpose: "card_sprite",
          brief: "Frost bolt projectile head",
          batchSize: 1,
          view: "front-facing",
          backgroundSource: "border",
        })
      ).rejects.toThrow(/spell|vfx_concept|reference_only|build_spell_vfx/i);
      expect(appendArtSeries).not.toHaveBeenCalled();

      // 2. vfx_concept / reference_only on a SPELL card succeeds, stores private reference frames, and leaves card art untouched
      const privateUrl = uploadUrl(owner, `${"e".repeat(64)}-effect-concept.png`);
      submitArtPrompt.mockResolvedValue({
        jobId: "job-vfx-1",
        status: "COMPLETED",
        prompt: "Frost spear flight silhouette",
        urls: [privateUrl],
      });

      for (const purpose of ["vfx_concept", "reference_only"] as const) {
        const res = await core.generateCardArtVariations({
          cardKey: "spell_frost_bolt",
          purpose,
          conceptPhase: "flight_silhouette",
          brief: "Pointed glacial shard mid-flight with two trailing motes",
          batchSize: 1,
          view: "front-facing",
          backgroundSource: "border",
        });

        expect(res.structured).toMatchObject({
          kind: "data-effectConcept",
          cardKey: "spell_frost_bolt",
          purpose,
          conceptPhase: "flight_silhouette",
          referenceOnly: true,
          urls: [privateUrl],
        });
      }

      expect(appendArtSeries).not.toHaveBeenCalled();
      expect(commitProjectPatch).not.toHaveBeenCalled();
      expect(cardsMap.spell_frost_bolt.artHash).toBe(assignedHash);
    });
  });

  describe("3. Typed Besprited Document Operations + Headless Closed-Browser Fallback & Reconnect", () => {
    test("schema remains a clean superset of @hiddenswitch/besprited-mcp (capture, paint shorthand, undo, redo, save) plus inspect and edit_batch", () => {
      // Shorthand coordinate pairs + shared rgba from @hiddenswitch/besprited-mcp
      const shorthand = parseEditorAction({
        action: "paint",
        frame: 0,
        layer: 0,
        rgba: [158, 196, 240, 255],
        pixels: [
          [2, 3],
          [3, 3],
        ],
      });
      expect(shorthand).toMatchObject({
        action: "paint",
        frame: 0,
        layer: 0,
        pixels: [
          { x: 2, y: 3, rgba: [158, 196, 240, 255] },
          { x: 3, y: 3, rgba: [158, 196, 240, 255] },
        ],
      });

      // Bresenham 1px path rasterization
      const line = rasterizeBresenhamPath([
        [1, 1],
        [4, 1],
      ]);
      expect(line).toEqual([
        { x: 1, y: 1 },
        { x: 2, y: 1 },
        { x: 3, y: 1 },
        { x: 4, y: 1 },
      ]);

      // All operations parse cleanly through editAsepriteInputSchema
      for (const op of [
        "besprited_inspect",
        "besprited_capture",
        "besprited_paint",
        "besprited_edit_batch",
        "besprited_undo",
        "besprited_redo",
        "besprited_save",
      ] as const) {
        expect(
          editAsepriteInputSchema.parse({
            cardKey: "active",
            operation: op,
            opArguments: {},
          }).operation
        ).toBe(op);
      }
    });

    test("headless closed-browser fallback supports inspect, named-layer & missing-layer errors, palette/path brush stroke, frame tag & duration edits, idempotent operationId retries, transactional single-step undo/redo, and reopen byte consistency", async () => {
      const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const project = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      const asset = "c".repeat(64);

      // Build an initial 2-layer, 2-frame Aseprite document
      const initialDoc = createBlankAsepriteDocument({ width: 20, height: 20 });
      initialDoc.layers = [
        {
          name: "Trail",
          visible: true,
          editable: true,
          isGroup: false,
          layerType: 0,
          flags: 3,
          childLevel: 0,
          blendMode: 0,
          opacity: 255,
        },
        {
          name: "Head",
          visible: true,
          editable: true,
          isGroup: false,
          layerType: 0,
          flags: 3,
          childLevel: 0,
          blendMode: 0,
          opacity: 255,
        },
      ];
      initialDoc.frames = [
        {
          durationMs: 100,
          cels: [
            {
              layerIndex: 0,
              x: 0,
              y: 0,
              width: 20,
              height: 20,
              opacity: 255,
              rgba: new Uint8Array(20 * 20 * 4),
            },
            {
              layerIndex: 1,
              x: 0,
              y: 0,
              width: 20,
              height: 20,
              opacity: 255,
              rgba: new Uint8Array(20 * 20 * 4),
            },
          ],
        },
        {
          durationMs: 100,
          cels: [
            {
              layerIndex: 0,
              x: 0,
              y: 0,
              width: 20,
              height: 20,
              opacity: 255,
              rgba: new Uint8Array(20 * 20 * 4),
            },
            {
              layerIndex: 1,
              x: 0,
              y: 0,
              width: 20,
              height: 20,
              opacity: 255,
              rgba: new Uint8Array(20 * 20 * 4),
            },
          ],
        },
      ];
      initialDoc.tags = [{ name: "Flight", from: 0, to: 1, loopDirection: "Forward" }];

      let savedBase64 = Buffer.from(writeAsepriteDocument(initialDoc)).toString("base64");
      let savedRevision = 1;

      const headlessStore = {
        async loadDocument() {
          return {
            bytes: Buffer.from(savedBase64, "base64"),
            revision: savedRevision,
          };
        },
        async saveDocument(bytes: Uint8Array, _requestId: string) {
          savedRevision += 1;
          savedBase64 = Buffer.from(bytes).toString("base64");
          return { revision: savedRevision };
        },
      };

      const { createHeadlessBespritedAdapter } = await import(
        "../../server/authoring/besprited-session"
      );
      const adapter = createHeadlessBespritedAdapter();

      // 1. Inspect while browser is closed
      const inspected = await adapter.execute(owner, project, asset, { action: "inspect" }, headlessStore);
      expect(inspected.mode).toBe("headless");
      expect(inspected.inspection).toMatchObject({
        width: 20,
        height: 20,
        layers: [
          expect.objectContaining({ index: 0, name: "Trail", visible: true }),
          expect.objectContaining({ index: 1, name: "Head", visible: true }),
        ],
        frames: [
          expect.objectContaining({ index: 0, durationMs: 100 }),
          expect.objectContaining({ index: 1, durationMs: 100 }),
        ],
        tags: [expect.objectContaining({ name: "Flight", from: 0, to: 1 })],
      });
      expect(inspected.inspection!.palette.length).toBeGreaterThanOrEqual(8);

      // 2. Missing / removed layer reports an explicit clear error without mutating revision
      await expect(
        adapter.execute(
          owner,
          project,
          asset,
          parseEditorAction({
            action: "paint",
            layerName: "NonExistentGhostLayer",
            frame: 0,
            paletteIndex: 4,
            pixels: [[5, 5]],
          }),
          headlessStore
        )
      ).rejects.toThrow(/Layer "NonExistentGhostLayer" was not found/i);
      expect(savedRevision).toBe(1);

      // 3. Edit batch with named layer, paletteIndex + Bresenham path stroke, tag upsert, and frame duration update
      const opId = "op-batch-fill-nib-1";
      const batchAction = parseEditorAction({
        action: "edit_batch",
        operations: [
          {
            type: "stroke",
            layerName: "Head",
            tag: "Flight",
            tagFrameOffset: 1,
            paletteIndex: 4, // highlight_sky: [0x9e, 0xc4, 0xf0, 255]
            path: [
              [8, 10],
              [12, 10],
            ],
            pixels: [[10, 9]],
          },
          {
            type: "set_frame_duration",
            frame: 1,
            durationMs: 140,
          },
          {
            type: "upsert_tag",
            name: "Impact",
            from: 1,
            to: 1,
            loopDirection: "Forward",
          },
          {
            type: "duplicate_frame",
            fromFrame: 1,
            durationMs: 80,
          },
        ],
      });

      const committed = await adapter.execute(owner, project, asset, batchAction, headlessStore, opId);
      expect(committed.mode).toBe("headless");
      expect(committed.operationId).toBe(opId);
      expect(committed.revision).toBe(2);
      expect(committed.png.startsWith("iVBORw0KGgo")).toBe(true);

      // 4. Idempotent retry with the SAME operationId returns cached result without incrementing revision or double-applying
      const retried = await adapter.execute(owner, project, asset, batchAction, headlessStore, opId);
      expect(retried.revision).toBe(2);
      expect(retried.operationId).toBe(opId);
      expect(retried.png).toBe(committed.png);
      expect(savedRevision).toBe(2);

      // 5. Reopening the saved .aseprite bytes (as a reconnecting browser tab does) sees all edits intact!
      const reopenedDoc = readAsepriteDocument(Buffer.from(savedBase64, "base64"));
      expect(reopenedDoc.frames).toHaveLength(3);
      expect(reopenedDoc.frames[1].durationMs).toBe(140);
      expect(reopenedDoc.frames[2].durationMs).toBe(80);
      expect(reopenedDoc.tags.map((t) => t.name)).toEqual(["Flight", "Impact"]);
      const headCelFrame1 = reopenedDoc.frames[1].cels.find((c) => c.layerIndex === 1)!;
      for (const x of [8, 9, 10, 11, 12]) {
        const off = (10 * 20 + x) * 4;
        expect(Array.from(headCelFrame1.rgba.slice(off, off + 4))).toEqual([0x9e, 0xc4, 0xf0, 255]);
      }

      // 6. Single-step transactional undo reverts the entire multi-operation agent batch in one step, and redo restores it!
      const undone = await adapter.execute(
        owner,
        project,
        asset,
        parseEditorAction({ action: "undo", steps: 1 }),
        headlessStore
      );
      expect(undone.revision).toBe(3);
      const afterUndoDoc = readAsepriteDocument(Buffer.from(savedBase64, "base64"));
      expect(afterUndoDoc.frames).toHaveLength(2);
      expect(afterUndoDoc.frames[1].durationMs).toBe(100);
      expect(afterUndoDoc.tags.map((t) => t.name)).toEqual(["Flight"]);

      const redone = await adapter.execute(
        owner,
        project,
        asset,
        parseEditorAction({ action: "redo", steps: 1 }),
        headlessStore
      );
      expect(redone.revision).toBe(4);
      const afterRedoDoc = readAsepriteDocument(Buffer.from(savedBase64, "base64"));
      expect(afterRedoDoc.frames).toHaveLength(3);
      expect(afterRedoDoc.frames[1].durationMs).toBe(140);

      // 7. End-to-end SpellsourceToolCore.editAsepriteAsset closed-browser fallback -> reopen consistency
      let gqlSavedBase64 = savedBase64;
      let gqlRevision = 10;
      const executeGraphQL = jest.fn(async (query: string, vars: Record<string, any>) => {
        if (query.includes("readLayeredArt")) {
          return { readLayeredArt: gqlSavedBase64 };
        }
        if (query.includes("saveLayeredArt")) {
          gqlRevision += 1;
          gqlSavedBase64 = vars.input.fileBase64;
          return { saveLayeredArt: { json: { revision: gqlRevision } } };
        }
        return {};
      });

      const core = new SpellsourceToolCore({
        userSub: owner,
        projectId: project,
        threadId: "thread-headless",
        accessToken: "token",
        gqlClient: { executeGraphQL } as any,
        sandboxClient: {} as any,
        quotaManager: {} as any,
        getHeadState: async () => ({
          headRevisionId: "rev-head",
          cardsMap: {},
          testsMap: {},
          generationContext: { nextSeriesIndex: 0, badges: {} },
        }),
        onGenerationContextUpdated: jest.fn(),
      });

      const inspectOut = await core.editAsepriteAsset({
        cardKey: "spell_ice_dart",
        operation: "besprited_inspect",
        opArguments: { asset },
      });
      expect(inspectOut.structured).toMatchObject({
        kind: "data-bespritedCapture",
        mode: "headless",
        asset,
        inspection: expect.objectContaining({
          width: 20,
          height: 20,
        }),
      });

      const paintOut = await core.editAsepriteAsset({
        cardKey: "spell_ice_dart",
        operation: "besprited_paint",
        opArguments: {
          asset,
          operationId: "tool-core-op-99",
          layerName: "Trail",
          tag: "Flight",
          paletteIndex: 6, // ember: [0xe0, 0x7a, 0x5f, 255]
          path: [
            [2, 10],
            [5, 10],
          ],
        },
      });
      expect(paintOut.structured).toMatchObject({
        kind: "data-bespritedCapture",
        mode: "headless",
        operationId: "tool-core-op-99",
        revision: 11,
      });

      // Retry same operationId through SpellsourceToolCore -> no extra saveLayeredArt call!
      const retryOut = await core.editAsepriteAsset({
        cardKey: "spell_ice_dart",
        operation: "besprited_paint",
        opArguments: {
          asset,
          operationId: "tool-core-op-99",
          layerName: "Trail",
          tag: "Flight",
          paletteIndex: 6,
          path: [
            [2, 10],
            [5, 10],
          ],
        },
      });
      expect(retryOut.structured.revision).toBe(11);
      expect(gqlRevision).toBe(11);

      const finalReopened = readAsepriteDocument(Buffer.from(gqlSavedBase64, "base64"));
      const trailCel = finalReopened.frames[0].cels.find((c) => c.layerIndex === 0)!;
      for (const x of [2, 3, 4, 5]) {
        const off = (10 * 20 + x) * 4;
        expect(Array.from(trailCel.rgba.slice(off, off + 4))).toEqual([0xe0, 0x7a, 0x5f, 255]);
      }
    });
  });
});
