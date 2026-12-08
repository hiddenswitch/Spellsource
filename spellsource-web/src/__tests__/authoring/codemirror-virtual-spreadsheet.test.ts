import fs from "fs";
import path from "path";
import { TextDecoder, TextEncoder } from "util";
import { MessageChannel } from "worker_threads";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

if (typeof globalThis.TextEncoder === "undefined") {
  Object.assign(globalThis, { TextEncoder, TextDecoder });
}
if (typeof globalThis.MessageChannel === "undefined") {
  Object.assign(globalThis, { MessageChannel });
}
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { renderToString } = require("react-dom/server") as typeof import("react-dom/server");

jest.mock("../../components/collection/card-display", () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) =>
    React.createElement("div", { "data-testid": "mock-card-display" }, String(props.name ?? "")),
}));

import { java, RETIRED_INPROCESS_JVM_ERROR_MESSAGE } from "../../lib/java";
import SpellsourceTesting from "../../lib/spellsource-testing";
import { pngDimensions } from "../../lib/png-dimensions";
import type { ArtVariationBadgeEntry, CardsMap } from "../../lib/authoring-types";
import {
  CodeMirrorEditor,
  SideBySideCardDiff,
  computeJsonSideBySideDiff,
} from "../../components/authoring/CodeMirrorEditor";
import {
  FACTION_PALETTE_PRESETS,
  FLUX3_STYLE_SHEET_MATTE_HEX,
  FLUX3_STYLE_SHEET_MATTE_RGB,
  SPELLSOURCE_CANONICAL_OUTLINE_HEX,
  StyleSheetBatchPanel,
  compositeRgbaQuadrantsToStyleSheet512,
  encodeRgbaToPngDataUrl,
  normalizeSixteenColorPalette,
} from "../../components/authoring/StyleSheetBatchPanel";
import {
  SpreadsheetBulkEditor,
  parseBulkPasteRows,
} from "../../components/authoring/SpreadsheetBulkEditor";
import {
  broadcastAuthoringProjectUpdate,
  getAuthoringBroadcastChannelName,
  resolveAuthoringSubscriptionsWsUrl,
  useAuthoringProjectSync,
  type AuthoringProjectRevisionSyncEvent,
  type AuthoringThreadSyncEvent,
} from "../../components/authoring/useAuthoringProjectSync";

// Enable React 19 act() environment flag cleanly in JSDOM
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor?.set?.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("Track 1B: JNI JVM retirement, CodeMirror 6, StyleSheetBatchPanel, Virtualized Spreadsheet, and Project Sync", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  const originalFetch = global.fetch;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
    global.fetch = originalFetch;
  });

  test("retires legacy JNI JVM package from package.json and throws explicit multi-tenant error on legacy JNI stubs", () => {
    const pkgJsonPath = path.resolve(__dirname, "../../../package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    const legacyJniPkg = ["java", "bridge"].join("-");
    expect(pkg.dependencies?.[legacyJniPkg]).toBeUndefined();
    expect(pkg.devDependencies?.[legacyJniPkg]).toBeUndefined();

    expect(pkg.dependencies?.["@uiw/react-codemirror"]).toBeDefined();
    expect(pkg.dependencies?.["@codemirror/lang-json"]).toBeDefined();
    expect(pkg.dependencies?.["@codemirror/lang-java"]).toBeDefined();
    expect(pkg.dependencies?.["@codemirror/view"]).toBeDefined();
    expect(pkg.dependencies?.["@codemirror/theme-one-dark"]).toBeDefined();
    expect(pkg.dependencies?.["@tanstack/react-table"]).toBeDefined();
    expect(pkg.dependencies?.["@tanstack/react-virtual"]).toBeDefined();

    expect(() => java.classpath.push("bad.jar")).toThrow(RETIRED_INPROCESS_JVM_ERROR_MESSAGE);
    expect(() => java.import("com.hiddenswitch.spellsource.gameplaytest.TestMain")).toThrow(
      RETIRED_INPROCESS_JVM_ERROR_MESSAGE
    );
    expect(() => SpellsourceTesting.runGym()).toThrow(RETIRED_INPROCESS_JVM_ERROR_MESSAGE);
    expect(() => SpellsourceTesting.addCard("{}")).toThrow(RETIRED_INPROCESS_JVM_ERROR_MESSAGE);
  });

  test("CodeMirrorEditor renders SSR-safe fallback textarea and SideBySideCardDiff computes canonical JSON AST diffs", async () => {
    const ssrHtml = renderToString(
      React.createElement(CodeMirrorEditor, {
        value: '{\n  "name": "Ember Bolt"\n}',
        language: "json",
        ariaLabel: "CardDesc JSON Editor",
      })
    );
    expect(ssrHtml).toContain("codemirror-fallback-textarea");
    expect(ssrHtml).toContain("Ember Bolt");

    const onChange = jest.fn();
    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(
          "div",
          null,
          React.createElement(CodeMirrorEditor, {
            value: "class SmokeTest extends TestBase {}",
            onChange,
            language: "groovy",
            ariaLabel: "Groovy Sandbox Test",
          }),
          React.createElement(SideBySideCardDiff, {
            beforeJson: {
              fileFormatVersion: 1,
              name: "Beta Spark",
              baseManaCost: 1,
              description: "Deal 2 damage.",
              spell: { value: 2, class: "DamageSpell" },
            },
            afterJson: {
              name: "Beta Spark",
              baseManaCost: 2,
              description: "Deal 4 damage.",
              spell: { class: "DamageSpell", value: 4 },
              fileFormatVersion: 1,
            },
          })
        )
      );
    });

    const textarea = container.querySelector(
      '[data-testid="codemirror-fallback-textarea"]'
    ) as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    expect(textarea.getAttribute("data-language")).toBe("groovy");

    await act(async () => {
      setInputValue(textarea, "class UpdatedSmokeTest extends TestBase {}");
    });
    expect(onChange).toHaveBeenCalledWith("class UpdatedSmokeTest extends TestBase {}");

    // Verify AST key-order normalization produces 0 changes when only key order differs
    const identicalAstDiff = computeJsonSideBySideDiff(
      { b: 2, a: 1, nested: { z: true, y: false } },
      { a: 1, nested: { y: false, z: true }, b: 2 }
    );
    expect(identicalAstDiff.hasChanges).toBe(false);
    expect(identicalAstDiff.addedCount).toBe(0);
    expect(identicalAstDiff.removedCount).toBe(0);

    // Verify highlighted added/removed lines in SideBySideCardDiff
    const removedLines = container.querySelectorAll('[data-diff-before="removed"]');
    const addedLines = container.querySelectorAll('[data-diff-after="added"]');
    expect(removedLines.length).toBeGreaterThanOrEqual(2);
    expect(addedLines.length).toBeGreaterThanOrEqual(2);
    expect(container.textContent).toContain("Deal 2 damage.");
    expect(container.textContent).toContain("Deal 4 damage.");
  });

  test("StyleSheetBatchPanel composites 4 64x64 RGBA sprites onto solid opaque #898589 neutral gray (512x512) and manages 16-color faction palettes", async () => {
    // 1. Verify pixel-level #898589 compositing math (alpha=0 -> exact #898589 opaque, 4x nearest-neighbor upscale)
    const make64x64Sprite = (r: number, g: number, b: number) => {
      const buf = new Uint8ClampedArray(64 * 64 * 4); // Initially all (0, 0, 0, 0) transparent!
      // Set pixel (0, 0) to opaque sprite color and pixel (1, 0) to 50% alpha
      buf[0] = r;
      buf[1] = g;
      buf[2] = b;
      buf[3] = 255;

      buf[4] = 255;
      buf[5] = 0;
      buf[6] = 0;
      buf[7] = 128;
      return { width: 64, height: 64, rgba: buf };
    };

    const sheet512 = compositeRgbaQuadrantsToStyleSheet512([
      make64x64Sprite(0x21, 0x21, 0x5c),
      make64x64Sprite(0x4f, 0xc4, 0x86),
      make64x64Sprite(0xcf, 0x3c, 0x49),
      make64x64Sprite(0x45, 0x8e, 0xe0),
    ]);

    expect(sheet512.length).toBe(512 * 512 * 4);

    // Every single pixel in the 512x512 output MUST have alpha === 255 (never 0!)
    for (let i = 3; i < sheet512.length; i += 4) {
      if (sheet512[i] !== 255) {
        throw new Error(`Expected opaque alpha=255 at byte ${i}, got ${sheet512[i]}`);
      }
    }

    // Transparent source pixel (10, 10) -> 4x block at (40, 40) MUST be exact #898589 (137, 133, 137, 255), NOT black!
    const bgIdx = (40 * 512 + 40) * 4;
    expect(Array.from(sheet512.slice(bgIdx, bgIdx + 4))).toEqual([
      FLUX3_STYLE_SHEET_MATTE_RGB.r,
      FLUX3_STYLE_SHEET_MATTE_RGB.g,
      FLUX3_STYLE_SHEET_MATTE_RGB.b,
      255,
    ]);

    // Opaque pixel (0, 0) of Quadrant 0 -> entire 4x4 nearest-neighbor block (0..3, 0..3) equals (0x21, 0x21, 0x5c, 255)
    for (let dy = 0; dy < 4; dy++) {
      for (let dx = 0; dx < 4; dx++) {
        const pIdx = (dy * 512 + dx) * 4;
        expect(Array.from(sheet512.slice(pIdx, pIdx + 4))).toEqual([0x21, 0x21, 0x5c, 255]);
      }
    }

    // Opaque pixel (0, 0) of Quadrant 3 (bottom-right: origin 256, 256) -> (0x45, 0x8e, 0xe0, 255)
    const q4Idx = (256 * 512 + 256) * 4;
    expect(Array.from(sheet512.slice(q4Idx, q4Idx + 4))).toEqual([0x45, 0x8e, 0xe0, 255]);

    // Verify PNG encoder outputs a valid 512x512 PNG header
    const pngDataUrl = encodeRgbaToPngDataUrl(512, 512, sheet512);
    const pngBytes = Buffer.from(pngDataUrl.split(",")[1], "base64");
    expect(pngDimensions(pngBytes)).toEqual({ width: 512, height: 512 });

    // 2. Verify all 6 built-in faction presets have 16 swatches including #21215c
    const presetNames = Object.keys(FACTION_PALETTE_PRESETS);
    expect(presetNames).toEqual([
      "Fae Emerald",
      "Oni Crimson",
      "Lotus Gold",
      "Dragovian Azure",
      "Hengeyokai Dusk",
      "Human Iron",
    ]);
    for (const name of presetNames) {
      const normalized = normalizeSixteenColorPalette(FACTION_PALETTE_PRESETS[name].hexes);
      expect(normalized).toHaveLength(16);
      expect(normalized).toContain(SPELLSOURCE_CANONICAL_OUTLINE_HEX);
    }

    // 3. Mount StyleSheetBatchPanel and verify upload, lock callback, and batch set art trigger
    const uploadedSha = "a".repeat(64);
    const fetchMock = jest.fn<typeof global.fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ sha256: uploadedSha, artUrl: `/art/${uploadedSha}.png` }),
    } as Response);
    global.fetch = fetchMock;

    const onLockStyleConfig = jest.fn<
      (params: { defaultStyleSheetArtHash: string; defaultPaletteHexes: string[] }) => void
    >();
    const onBatchGenerateSetArt = jest.fn<(promptTemplate: string) => void>();
    const sampleHash = "b".repeat(64);
    const cardsMap: CardsMap = {
      minion_with_art: {
        cardKey: "minion_with_art",
        artHash: sampleHash,
        cardDesc: { name: "Sprite Scout", type: "MINION", art: { sprite: { named: `/art/${sampleHash}.png` } } },
      },
      spell_missing_art_1: {
        cardKey: "spell_missing_art_1",
        cardDesc: { name: "Ember Nova", type: "SPELL" },
      },
      minion_missing_art_2: {
        cardKey: "minion_missing_art_2",
        cardDesc: { name: "Oni Blademaster", type: "MINION" },
      },
    };
    const gallery: ArtVariationBadgeEntry[] = [
      {
        badge: "A1",
        sha256: sampleHash,
        artUrl: `/art/${sampleHash}.png`,
        prompt: "pixel sprite",
        seed: 42,
        modelUri: "models:/flux3-pixel/56",
        createdAt: "2026-12-08T00:00:00Z",
      },
    ];

    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(StyleSheetBatchPanel, {
          projectId: "proj-set-1",
          gallery,
          cardsMap,
          onLockStyleConfig,
          onBatchGenerateSetArt,
        })
      );
    });

    expect(container.querySelector('[data-testid="missing-art-counter"]')?.textContent).toBe(
      "2 / 3 cards missing art"
    );
    expect(container.textContent).toContain(FLUX3_STYLE_SHEET_MATTE_HEX);

    // Switch faction preset to Oni Crimson
    const oniBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "Oni Crimson"
    )!;
    await act(async () => {
      oniBtn.click();
    });

    // Click Compose & Lock 512x512 2x2 Style Sheet
    const composeBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Compose & Lock 512x512")
    )!;
    await act(async () => {
      composeBtn.click();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/authoring/art");
    const uploadBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as {
      projectId: string;
      pngBase64: string;
      prompt: string;
    };
    expect(uploadBody.projectId).toBe("proj-set-1");
    expect(uploadBody.prompt).toContain("#898589");
    const uploadedBytes = Buffer.from(uploadBody.pngBase64.split(",")[1], "base64");
    expect(pngDimensions(uploadedBytes)).toEqual({ width: 512, height: 512 });

    expect(onLockStyleConfig).toHaveBeenCalledWith({
      defaultStyleSheetArtHash: uploadedSha,
      defaultPaletteHexes: FACTION_PALETTE_PRESETS["Oni Crimson"].hexes,
    });

    // Trigger Batch Generate Set Art
    const batchBtn = container.querySelector(
      '[data-testid="batch-generate-set-art-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      batchBtn.click();
    });
    expect(onBatchGenerateSetArt).toHaveBeenCalledTimes(1);
    const generatedPrompt = String(onBatchGenerateSetArt.mock.calls[0][0]);
    expect(generatedPrompt).toContain(uploadedSha);
    expect(generatedPrompt).toContain("Oni Crimson");
    expect(generatedPrompt).toContain("spell_missing_art_1");
    expect(generatedPrompt).toContain("minion_missing_art_2");
  });

  test("SpreadsheetBulkEditor supports @tanstack/react-table sorting/filtering, @tanstack/react-virtual windowing, 0-LLM TSV/CSV paste, and SideBySideCardDiff review", async () => {
    const fetchMock = jest.fn<typeof global.fetch>();
    global.fetch = fetchMock;

    // 1. Verify TSV and CSV bulk parser directly
    const parsedTsv = parseBulkPasteRows(
      [
        "name\ttype\tmana\tattack\thp\tdescription",
        "Frost Lance\tSPELL\t2\t0\t0\tDeal 3 damage and Freeze.",
        "Ember Guard\tMINION\t4\t3\t5\tGuard. Opener: Gain 2 Armor.",
      ].join("\n")
    );
    expect(parsedTsv).toHaveLength(2);
    expect(parsedTsv[0]).toMatchObject({
      cardKey: "spell_frost_lance",
      patch: {
        name: "Frost Lance",
        type: "SPELL",
        baseManaCost: 2,
        description: "Deal 3 damage and Freeze.",
      },
    });
    expect(parsedTsv[1]).toMatchObject({
      cardKey: "minion_ember_guard",
      patch: {
        name: "Ember Guard",
        type: "MINION",
        baseManaCost: 4,
        baseAttack: 3,
        baseHp: 5,
      },
    });

    // 2. Verify @tanstack/react-virtual DOM windowing on a 120-card set when scroll container has height > 0
    const largeCardsMap: CardsMap = {};
    for (let i = 0; i < 120; i++) {
      const key = `minion_set_card_${String(i).padStart(3, "0")}`;
      largeCardsMap[key] = {
        cardKey: key,
        cardDesc: {
          name: `Set Minion ${i}`,
          type: i % 3 === 0 ? "SPELL" : "MINION",
          baseManaCost: (i * 7) % 10,
          baseAttack: 2,
          baseHp: 3,
          description: `Effect ${i}`,
        },
      };
    }

    const clientHeightSpy = jest
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(200);
    const rectSpy = jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 200,
      right: 900,
      width: 900,
      height: 200,
      toJSON: () => ({}),
    } as DOMRect);

    const onRevisionCommitted = jest.fn<() => void>();
    root = createRoot(container);
    try {
      await act(async () => {
        root!.render(
          React.createElement(SpreadsheetBulkEditor, {
            projectId: "proj-bulk-1",
            baseRevisionId: "rev-1",
            cardsMap: largeCardsMap,
            onRevisionCommitted,
          })
        );
      });
      // Allow virtualizer measurement pass
      await act(async () => {});

      const renderedCardRows = container.querySelectorAll("tbody tr[data-card-key]");
      expect(renderedCardRows.length).toBeGreaterThan(0);
      expect(renderedCardRows.length).toBeLessThan(40); // Virtualized window << 120 rows!
    } finally {
      clientHeightSpy.mockRestore();
      rectSpy.mockRestore();
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }

    // 3. Verify headless/JSDOM height=0 fallback, sorting, TSV paste staging (0 LLM calls), and SideBySideCardDiff review
    const smallCardsMap: CardsMap = {
      minion_expensive: {
        cardKey: "minion_expensive",
        cardDesc: {
          name: "Zephyr Colossus",
          type: "MINION",
          baseManaCost: 8,
          baseAttack: 8,
          baseHp: 8,
          description: "Guard.",
        },
      },
      spell_cheap: {
        cardKey: "spell_cheap",
        cardDesc: {
          name: "Arcane Spark",
          type: "SPELL",
          baseManaCost: 1,
          description: "Deal 2 damage.",
          spell: { class: "DamageSpell", value: 2 },
        },
      },
    };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(SpreadsheetBulkEditor, {
          projectId: "proj-bulk-1",
          baseRevisionId: "rev-1",
          cardsMap: smallCardsMap,
          onRevisionCommitted,
        })
      );
    });

    // Both rows render in JSDOM height=0 fallback
    expect(container.querySelectorAll("tbody tr[data-card-key]")).toHaveLength(2);

    // Click Mana header button to sort ascending -> spell_cheap (1) before minion_expensive (8)
    const manaSortBtn = container.querySelector(
      'button[aria-label="Sort by Mana"]'
    ) as HTMLButtonElement;
    await act(async () => {
      manaSortBtn.click();
    });
    const sortedKeysAsc = Array.from(container.querySelectorAll("tbody tr[data-card-key]")).map(
      (tr) => tr.getAttribute("data-card-key")
    );
    expect(sortedKeysAsc).toEqual(["spell_cheap", "minion_expensive"]);

    // Open Paste Rows (TSV/CSV) drawer and paste 2 rows
    const openPasteBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "Paste Rows (TSV/CSV)"
    )!;
    await act(async () => {
      openPasteBtn.click();
    });

    const pasteTextarea = container.querySelector(
      'textarea[aria-label="Bulk TSV or CSV rows"]'
    ) as HTMLTextAreaElement;
    expect(pasteTextarea).not.toBeNull();

    await act(async () => {
      setInputValue(
        pasteTextarea,
        "Arcane Spark\tSPELL\t1\t0\t0\tDeal 4 damage.\nBlade Dancer\tMINION\t3\t4\t2\tDash."
      );
    });

    const stagePasteBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Stage Pasted Rows (0 LLM Calls)")
    )!;
    await act(async () => {
      stagePasteBtn.click();
    });

    // ZERO network / LLM calls occurred during TSV paste & staging!
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.querySelectorAll("tbody tr[data-card-key]")).toHaveLength(3);
    expect(container.textContent).toContain("Commit 2 Changed Row(s) to LLM Recoding (2 Text)");

    // Now click explicit Commit -> verify SideBySideCardDiff renders in review dialog
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        batch: {
          id: "batch-42",
          projectId: "proj-bulk-1",
          baseRevisionId: "rev-1",
          status: "READY_FOR_REVIEW",
          createdBySub: "user-1",
          createdAt: "2026-12-08T00:00:00Z",
          rows: [
            {
              cardKey: "spell_cheap",
              originalCardDesc: smallCardsMap.spell_cheap.cardDesc,
              editedFields: { description: "Deal 4 damage." },
              needsLlmRecode: true,
              sandboxPassed: true,
              proposedCardDesc: {
                ...smallCardsMap.spell_cheap.cardDesc,
                description: "Deal 4 damage.",
                spell: { class: "DamageSpell", value: 4 },
              },
            },
          ],
        },
      }),
    } as Response);

    const commitBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Commit 2 Changed Row(s) to LLM Recoding")
    )!;
    await act(async () => {
      commitBtn.click();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/authoring/bulk-recode");
    expect(container.querySelector('[data-testid="side-by-side-card-diff"]')).not.toBeNull();
    expect(container.querySelector("pre")).toBeNull(); // Raw <pre> replaced by SideBySideCardDiff!
  });

  test("useAuthoringProjectSync syncs via graphql-transport-ws WebSocket, 0ms BroadcastChannel, and visibility focus fallback", async () => {
    expect(resolveAuthoringSubscriptionsWsUrl("jwt-123", "https://graphql.spellsource.com")).toBe(
      "wss://graphql.spellsource.com/subscriptions?accessToken=jwt-123"
    );

    // Minimal MockWebSocket + MockBroadcastChannel for deterministic protocol verification
    class MockWebSocket {
      static instances: MockWebSocket[] = [];
      url: string;
      protocol?: string | string[];
      readyState = 0;
      sentFrames: Array<Record<string, unknown>> = [];
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;

      constructor(url: string, protocol?: string | string[]) {
        this.url = url;
        this.protocol = protocol;
        MockWebSocket.instances.push(this);
      }

      send(raw: string) {
        this.sentFrames.push(JSON.parse(raw));
      }

      close() {
        this.readyState = 3;
        this.onclose?.();
      }

      simulateOpen() {
        this.readyState = 1;
        this.onopen?.();
      }

      simulateServerFrame(frame: Record<string, unknown>) {
        this.onmessage?.({ data: JSON.stringify(frame) });
      }
    }

    class MockBroadcastChannel {
      static channels = new Map<string, Set<MockBroadcastChannel>>();
      name: string;
      onmessage: ((ev: { data: unknown }) => void) | null = null;

      constructor(name: string) {
        this.name = name;
        if (!MockBroadcastChannel.channels.has(name)) {
          MockBroadcastChannel.channels.set(name, new Set());
        }
        MockBroadcastChannel.channels.get(name)!.add(this);
      }

      postMessage(data: unknown) {
        const peers = MockBroadcastChannel.channels.get(this.name);
        if (!peers) return;
        for (const peer of peers) {
          if (peer !== this) {
            peer.onmessage?.({ data });
          }
        }
      }

      close() {
        MockBroadcastChannel.channels.get(this.name)?.delete(this);
      }
    }

    const origWS = (globalThis as unknown as { WebSocket?: unknown }).WebSocket;
    const origBC = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWebSocket;
    (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel =
      MockBroadcastChannel;

    const detectedNotices: AuthoringProjectRevisionSyncEvent[] = [];
    const threadEvents: AuthoringThreadSyncEvent[] = [];

    const SyncHarness: React.FC<{ headRevisionId: string }> = ({ headRevisionId }) => {
      const state = useAuthoringProjectSync({
        projectId: "proj-sync-1",
        threadId: "thread-7",
        headRevisionId,
        accessToken: "token-abc",
        onRemoteRevisionDetected: (notice) => detectedNotices.push(notice),
        onThreadEvent: (ev) => threadEvents.push(ev),
      });
      return React.createElement(
        "div",
        { "data-testid": "sync-state" },
        `${state.connectionState}:${state.wsConnected}`
      );
    };

    try {
      root = createRoot(container);
      await act(async () => {
        root!.render(React.createElement(SyncHarness, { headRevisionId: "rev-10" }));
      });

      expect(MockWebSocket.instances).toHaveLength(1);
      const ws = MockWebSocket.instances[0];
      expect(ws.protocol).toBe("graphql-transport-ws");
      expect(ws.url).toContain("accessToken=token-abc");

      // 1. Handshake: open -> connection_init -> connection_ack -> 3 subscribe frames
      await act(async () => {
        ws.simulateOpen();
      });
      expect(ws.sentFrames[0]).toMatchObject({
        type: "connection_init",
        payload: { accessToken: "token-abc", Authorization: "Bearer token-abc" },
      });

      await act(async () => {
        ws.simulateServerFrame({ type: "connection_ack" });
      });
      expect(container.querySelector('[data-testid="sync-state"]')?.textContent).toBe(
        "connected:true"
      );
      const subscribeIds = ws.sentFrames
        .filter((f) => f.type === "subscribe")
        .map((f) => f.id);
      expect(subscribeIds).toEqual([
        "project-rev-proj-sync-1",
        "editable-card-proj-sync-1",
        "thread-events-thread-7",
      ]);

      // 2. Server emits same headRevisionId ("rev-10") -> ignored; emits new "rev-11" -> notified!
      await act(async () => {
        ws.simulateServerFrame({
          id: "project-rev-proj-sync-1",
          type: "next",
          payload: {
            data: {
              projectRevisionUpdated: {
                projectId: "proj-sync-1",
                revisionId: "rev-10",
                revisionNumber: 10,
                autoMerged: false,
              },
            },
          },
        });
        ws.simulateServerFrame({
          id: "project-rev-proj-sync-1",
          type: "next",
          payload: {
            data: {
              projectRevisionUpdated: {
                projectId: "proj-sync-1",
                revisionId: "rev-11",
                revisionNumber: 11,
                autoMerged: true,
              },
            },
          },
        });
        ws.simulateServerFrame({
          id: "thread-events-thread-7",
          type: "next",
          payload: {
            data: {
              authoringThreadEvents: {
                threadId: "thread-7",
                projectId: "proj-sync-1",
                messageId: "msg-1",
                seq: 3,
                chunkJson: { type: "text-delta", delta: "Hello" },
              },
            },
          },
        });
      });

      expect(detectedNotices).toHaveLength(1);
      expect(detectedNotices[0]).toMatchObject({
        projectId: "proj-sync-1",
        revisionId: "rev-11",
        revisionNumber: 11,
        autoMerged: true,
        source: "graphql-ws",
      });
      expect(threadEvents).toHaveLength(1);
      expect(threadEvents[0].seq).toBe(3);

      // 3. Cross-tab 0ms BroadcastChannel notification
      expect(getAuthoringBroadcastChannelName("proj-sync-1")).toBe(
        "spellsource-authoring-proj-sync-1"
      );
      await act(async () => {
        broadcastAuthoringProjectUpdate("proj-sync-1", "rev-12", "sibling-tab");
      });
      expect(detectedNotices).toHaveLength(2);
      expect(detectedNotices[1]).toMatchObject({
        projectId: "proj-sync-1",
        revisionId: "rev-12",
        source: "broadcast-channel",
      });

      // 4. WebSocket disconnect + window focus lightweight fallback poll
      const fetchMock = jest.fn<typeof global.fetch>().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          project: { id: "proj-sync-1", headRevisionId: "rev-13" },
        }),
      } as Response);
      global.fetch = fetchMock;

      await act(async () => {
        ws.onerror?.();
      });
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });

      expect(fetchMock).toHaveBeenCalledWith("/api/authoring/projects?projectId=proj-sync-1");
      expect(detectedNotices).toHaveLength(3);
      expect(detectedNotices[2]).toMatchObject({
        projectId: "proj-sync-1",
        revisionId: "rev-13",
        source: "visibility-poll",
      });
    } finally {
      await act(async () => {
        root?.unmount();
      });
      root = null;
      (globalThis as unknown as { WebSocket?: unknown }).WebSocket = origWS;
      (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel = origBC;
    }
  });
});
