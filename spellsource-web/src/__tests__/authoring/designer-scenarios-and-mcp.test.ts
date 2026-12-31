/**
 * @jest-environment node
 */
import { PassThrough } from "node:stream";
import sharp from "sharp";
import { pngDimensions } from "../../lib/png-dimensions";
import type { AuthoringCardDesc, BulkRecodeRow, GenerationContextJson } from "../../lib/authoring-types";
import { stageSpreadsheetRowEdit } from "../../lib/card-consistency";
import { graphql } from "graphql";
import { createAuthoringAgentGraphQLSchema } from "../../server/authoring/graphql-subgraph";
import spellsourceMcpApiHandler from "../../pages/api/mcp";
import readinessHandler from "../../pages/api/readiness";
import { computeCcgDesignAnalytics } from "../../server/authoring/core/analytics";
import {
  renderBoardDiagramPng,
  renderCardFramePng,
  renderProceduralSpritePng,
  renderVfxPreviewPng,
} from "../../server/authoring/core/card-png-renderer";
import { matchesCardFilter, queryCatalogueCards } from "../../server/authoring/core/catalogue-loader";
import { encodeQrMatrix, renderQrCodePng } from "../../server/authoring/core/qr-png-renderer";
import { applyRfc6902Patches, getJsonPointerValue } from "../../server/authoring/core/rfc6902-patch";
import { SpellsourceToolCore, manageGameSessionInputSchema } from "../../server/authoring/core/tool-core";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../../server/authoring/k8s-sandbox-client";
import { AuthoringQuotaManager } from "../../server/authoring/quotas";
import { ChatRun } from "../../server/authoring/chat-runs";
import { SpellsourceMcpServer } from "../../server/mcp/server";
import { createInMemoryMcpStdioClient, startSpellsourceMcpStdioCli } from "../../server/mcp/stdio";

const emptyPosition = {
  seed: 42,
  player0: { heroClass: "BLUE", hp: 30, maxHp: 30, mana: 1, maxMana: 1, handCardIds: [], deckCardIds: [] },
  player1: { heroClass: "RED", hp: 30, maxHp: 30, mana: 0, maxMana: 0, handCardIds: [], deckCardIds: [] },
};

test("Play requires an explicit two-player setup before creating a match button", () => {
  const request = { operation: "start_match", mode: "BOT" };
  expect(manageGameSessionInputSchema.safeParse(request).success).toBe(false);
  expect(manageGameSessionInputSchema.safeParse({ ...request, scenario: {
    player0: { heroClass: "CRIMSON", heroCardId: "hero_spider_man", heroPowerCardId: "hero_power_web_shot" },
  } }).success).toBe(false);
  expect(manageGameSessionInputSchema.safeParse({ ...request, scenario: {
    ...emptyPosition, player1: { ...emptyPosition.player1, deckCardIds: undefined },
  } }).success).toBe(false);
  expect(manageGameSessionInputSchema.parse({ ...request, scenario: emptyPosition }).scenario).toEqual(emptyPosition);
  expect(manageGameSessionInputSchema.safeParse({ ...request, fromSnapshotId: "snapshot" }).success).toBe(true);
});

const mockSessionState: { sub?: string; email?: string; accessToken?: string } = {
  sub: "designer-alice",
  email: "alice@spellsource.com",
  accessToken: "",
};

// The MCP image contract runs against a captured native PNG in unit CI.
// Supplying the Linux worker URL exercises the complete Unity rendering path.
jest.mock("../../server/native-hand-worker", () => process.env.HAND_CARD_RENDERER_URL
  ? jest.requireActual("../../server/native-hand-worker")
  : {requestHandPng: async () => require("node:fs").readFileSync(require("node:path").join(__dirname,"../fixtures/native-hand-spark.png"))});

jest.mock("../../pages/api/auth/[...nextauth]", () => ({
  getSessionDirect: jest.fn(async () =>
    mockSessionState.sub
      ? {
          token: {
            sub: mockSessionState.sub,
            accessToken: mockSessionState.accessToken ?? "",
          },
          user: { email: mockSessionState.email ?? "designer@spellsource.com" },
        }
      : null
  ),
}));

const offlineFetch = (async () => {
  throw new Error("ECONNREFUSED offline local tenant test");
}) as unknown as typeof fetch;

function assertValidPngBuffer(base64Data: string): {
  bytes: Buffer;
  width: number;
  height: number;
} {
  expect(base64Data.startsWith("data:")).toBe(false);
  const bytes = Buffer.from(base64Data, "base64");
  expect(bytes.length).toBeGreaterThan(64);
  expect(Array.from(bytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const dims = pngDimensions(bytes);
  expect(dims.width).toBeGreaterThan(0);
  expect(dims.height).toBeGreaterThan(0);
  return { bytes, ...dims };
}

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: any = undefined;
  let rawBody: any = undefined;
  let ended = false;

  const res: any = {
    get statusCode() {
      return statusCode;
    },
    headersSent: false,
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = String(v);
      return res;
    },
    getHeader(k: string) {
      return headers[k.toLowerCase()];
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      jsonBody = payload;
      res.headersSent = true;
      ended = true;
      return res;
    },
    send(payload: unknown) {
      rawBody = payload;
      res.headersSent = true;
      ended = true;
      return res;
    },
    end() {
      res.headersSent = true;
      ended = true;
      return res;
    },
  };

  return {
    res,
    getStatus: () => statusCode,
    getJson: () => jsonBody,
    getRaw: () => rawBody,
    getHeaders: () => headers,
    isEnded: () => ended,
  };
}

test("conversation history uses the signed-in owner and paginates across projects", async () => {
  const cursors: unknown[] = [];
  const client = new AuthoringGraphQLDataClient({userSub:"owner", accessToken:"test-token"}, {fetchImpl:async (_url, options) => {
    const {query, variables} = JSON.parse(String(options?.body));
    expect(query).toContain("condition: {createdBySub: $owner}");
    expect(variables.owner).toBe("owner");
    expect((options?.headers as Record<string,string>).Authorization).toBe("Bearer test-token");
    cursors.push(variables.after);
    const row = (id: string, title: string, archivedProject = false) => ({id, projectId:"project-"+id, title, updatedAt:"2026-01-01",
      project:{title:"Project "+id, isArchived:archivedProject}});
    const nodes = variables.after ? [row("b","Second conversation")] : [row("a","Main Thread"),row("old","Hidden",true)];
    return new Response(JSON.stringify({data:{allAuthoringChatThreads:{nodes,pageInfo:{
      hasNextPage:!variables.after, endCursor:variables.after ? null : "next"}}}}), {status:200});
  }});
  expect((await client.listConversationHistory()).map(t => [t.id,t.projectTitle,t.title])).toEqual([["a","Project a","Main Thread"],["b","Project b","Second conversation"]]);
  expect(cursors).toEqual([null,"next"]);
});

async function createDesignerWorkspace(userSub: string, title: string, scope: "SINGLE_CARD" | "HERO_CLASS_OR_SET" | "ROGUE_ENCOUNTER" = "SINGLE_CARD") {
  const gqlClient = new AuthoringGraphQLDataClient(
    { userSub, accessToken: "", email: `${userSub}@spellsource.com` },
    { fetchImpl: offlineFetch }
  );
  const project = await gqlClient.createProject({ title, scope });
  const thread = await gqlClient.ensureChatThread(project.id, undefined, `${title} Main Thread`);
  const sandboxClient = new KubernetesAuthoringSandboxClient({
    userSub,
    projectId: project.id,
  });
  const quotaManager = new AuthoringQuotaManager({}, { forceInMemory: true });
  let generationContext: GenerationContextJson = thread.generationContextJson;

  const core = new SpellsourceToolCore({
    userSub,
    projectId: project.id,
    threadId: thread.id,
    gqlClient,
    sandboxClient,
    quotaManager,
    getHeadState: async () => {
      const latest = (await gqlClient.getProject(project.id))!;
      return {
        headRevisionId: latest.headRevisionId,
        cardsMap: latest.headRevision?.cardsMap ?? {},
        encounterSpec: latest.headRevision?.encounterSpec ?? null,
        testsMap: latest.headRevision?.testsMap ?? {},
        generationContext,
      };
    },
    onGenerationContextUpdated: async (next) => {
      generationContext = next;
    },
  });

  const mcpServer = new SpellsourceMcpServer({
    userSub,
    defaultProjectId: project.id,
    defaultThreadId: thread.id,
    gqlClient,
    quotaManager,
    sandboxClientFactory: (u, p) => new KubernetesAuthoringSandboxClient({ userSub: u, projectId: p }),
  });

  return { gqlClient, project, thread, sandboxClient, quotaManager, core, mcpServer };
}

test("compile_card_script persists executable Wasm and its spell binding in the project revision", async () => {
  const { mcpServer, project, gqlClient, sandboxClient } = await createDesignerWorkspace("script-designer", "Script Workshop");
  const client = createInMemoryMcpStdioClient(mcpServer);
  const source = "export function onCast(api: SpellHost, p: i32, s: i32, t: i32, v: i32): i32 { return v; }";
  try {
    const result = await client.request<{ structuredContent: { persisted: boolean } }>("tools/call", {
      name: "compile_card_script",
      arguments: { moduleId: "example.fire", cardKey: "spell_fire", language: "assemblyscript", source },
    });
    expect(result.structuredContent.persisted).toBe(true);
    const reopened = await gqlClient.getProject(project.id);
    const entry = reopened?.headRevision?.cardsMap.spell_fire;
    expect(entry?.cardDesc.spell).toMatchObject({ class: "ScriptSpell", description: "example.fire/onCast" });
    expect(entry?.scriptModule).toMatchObject({ source, artifactKind: "WASM_BINARY", exportedEntryPoints: ["onCast"] });
    jest.spyOn(sandboxClient, "isKubernetesMode").mockReturnValue(false);
    const validation = await sandboxClient.validateAndTestCards({ cardsMap: reopened!.headRevision!.cardsMap });
    expect(validation.cardResults.spell_fire).toMatchObject({ jitCompiled: false, fuzzGamesPlayed: 0 });
    expect(validation.status).toBe("FAILED");
    const invalid = await client.request<{ structuredContent: { ok: boolean; diagnostics: string[] } }>("tools/call", {
      name: "compile_card_script",
      arguments: { moduleId: "example.fire", cardKey: "spell_fire", language: "assemblyscript", source, entryPoint: "absent" },
    });
    expect(invalid.structuredContent.ok).toBe(false);
    expect(invalid.structuredContent.diagnostics.join(" ")).toContain("absent");
    expect((await gqlClient.getProject(project.id))?.headRevisionId).toBe(reopened?.headRevisionId);
    expect(WebAssembly.validate(Uint8Array.from(Buffer.from(entry!.scriptModule!.base64Payload, "base64")))).toBe(true);
  } finally {
    await client.close();
  }
}, 20_000);

describe("10 Hearthstone / MTG Nuts & Bolts Designer Scenarios across Web Tool Core & MCP JSON-RPC", () => {
  test("Scenario 1: Collectible minion + companion token + .aseprite edit + ParticleHierarchySpec VFX + custom Spell sandbox experiment + rendered PNG verification", async () => {
    const { core, mcpServer, project } = await createDesignerWorkspace(
      "scen1-designer",
      "Beetle Knight Workshop"
    );
    const stdio = createInMemoryMcpStdioClient(mcpServer);

    try {
      const init = await stdio.request<{ protocolVersion: string; serverInfo: { name: string } }>(
        "initialize",
        { protocolVersion: "2025-03-26" }
      );
      expect(init.protocolVersion).toBe("2025-03-26");
      expect(init.serverInfo.name).toBe("spellsource-authoring-mcp");
      stdio.notify("notifications/initialized");
      await expect(stdio.request("ping")).resolves.toEqual({});

      const toolsList = await stdio.request<{ tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }>(
        "tools/list"
      );
      expect(toolsList.tools.map((t) => t.name)).toEqual(
        expect.arrayContaining([
          "upsert_cards",
          "patch_project_state",
          "inspect_project_and_catalogue",
          "validate_and_test_cards",
          "execute_sandbox_check",
          "edit_aseprite_asset",
          "build_spell_vfx",
          "author_art_and_vfx",
          "manage_game_session",
          "manage_collection_decks_and_invites",
        ])
      );

      // Upsert collectible minion + companion token via MCP tools/call
      const upsertMcp = await stdio.request<{
        isError: boolean;
        content: Array<{ type: string; data?: string; mimeType?: string; text?: string }>;
        structuredContent: Record<string, any>;
      }>("tools/call", {
        name: "upsert_cards",
        arguments: {
          summary: "Author Carapace Vanguard and Scarab Hatchling token",
          cards: [
            {
              cardKey: "token_scarab_hatchling",
              cardDesc: {
                name: "Scarab Hatchling",
                type: "MINION",
                heroClass: "AMBER",
                rarity: "FREE",
                baseManaCost: 1,
                baseAttack: 1,
                baseHp: 1,
                race: "BEAST",
                description: "Dash.",
                collectible: false,
              },
            },
            {
              cardKey: "minion_carapace_vanguard",
              cardDesc: {
                name: "Carapace Vanguard",
                type: "MINION",
                heroClass: "AMBER",
                rarity: "RARE",
                baseManaCost: 3,
                baseAttack: 2,
                baseHp: 4,
                race: "BEAST",
                description: "Guard. Opener: Summon a 1/1 Scarab Hatchling with Dash.",
                battlecry: {
                  targetSelection: "NONE",
                  spell: {
                    class: "SummonSpell",
                    card: "token_scarab_hatchling",
                  },
                },
                collectible: true,
              },
            },
          ],
        },
      });

      expect(upsertMcp.isError).toBe(false);
      expect(upsertMcp.structuredContent.status).toBe("COMMITTED");
      // upsert_cards emits URL-only UI card previews (no inline base64 PNG bloat in LLM/MCP context).
      const imageBlocks = upsertMcp.content.filter((c) => c.type === "image");
      expect(imageBlocks).toHaveLength(0);

      // Verify MCP resources/list and resources/read for both .json and .png
      const resList = await stdio.request<{ resources: Array<{ uri: string; mimeType: string }> }>(
        "resources/list"
      );
      const cardPngUri = `spellsource://projects/${project.id}/cards/minion_carapace_vanguard.png`;
      const cardJsonUri = `spellsource://projects/${project.id}/cards/minion_carapace_vanguard.json`;
      expect(resList.resources.some((r) => r.uri === cardPngUri)).toBe(true);

      const pngResource = await stdio.request<{ contents: Array<{ uri: string; blob: string }> }>(
        "resources/read",
        { uri: cardPngUri }
      );
      assertValidPngBuffer(pngResource.contents[0].blob);

      const jsonResource = await stdio.request<{ contents: Array<{ uri: string; text: string }> }>(
        "resources/read",
        { uri: cardJsonUri }
      );
      expect(JSON.parse(jsonResource.contents[0].text)).toMatchObject({
        name: "Carapace Vanguard",
        attributes: { TAUNT: true, BATTLECRY: true },
      });

      // Edit .aseprite asset (2 frames + 50 PPU foot pivot + localized pixel)
      const aseEdit = await core.editAsepriteAsset({
        cardKey: "minion_carapace_vanguard",
        operation: "art_ase_apply_ops",
        opArguments: {
          width: 32,
          height: 32,
          frameCount: 2,
          pivotX: 16,
          pivotY: 28,
          pixels: [
            { frame: 0, x: 15, y: 15, rgba: [255, 200, 64, 255] },
            { frame: 1, x: 16, y: 14, rgba: [255, 220, 96, 255] },
          ],
        },
      });
      expect(aseEdit.media).toHaveLength(1);
      expect(aseEdit.media![0].kind).toBe("aseprite_sheet");
      assertValidPngBuffer(aseEdit.media![0].base64Data);

      // Build stepped 10 FPS ParticleHierarchySpec VFX compiling the saved .aseprite animation + patch
      const vfxOut = await core.buildSpellVfx({
        cardKey: "minion_carapace_vanguard",
        animationCardKey: "minion_carapace_vanguard",
        effectCategory: "IMPACT",
        durationSeconds: 0.8,
        colorStopsHex: ["#fff3b0", "#e09f3e", "#9e2a2b"],
        hierarchyPatches: [
          { op: "add", path: "/description", value: "12 FPS amber carapace impact" },
        ],
      });
      expect(vfxOut.media?.map(m => m.metadata?.capture)).toEqual(["diagram", "native-hand"]);
      expect(vfxOut.media![0].kind).toBe("vfx_preview");
      const vfxDims = assertValidPngBuffer(vfxOut.media![0].base64Data);
      expect(vfxDims.width).toBe(320);
      expect(vfxDims.height).toBe(200);
      expect(vfxOut.webglCommands).toEqual([
        expect.objectContaining({
          action: "set_authoring_mode",
          mode: "vfx_preview",
          hierarchyJson: expect.any(String),
        }),
        expect.objectContaining({
          action: "control_particles",
          playbackAction: "restart",
        }),
      ]);

      // Also exercise author_art_and_vfx procedural sprite mode
      const procSprite = await core.authorArtAndVfx({
        mode: "procedural_sprite",
        cardKey: "token_scarab_hatchling",
        seed: 777,
      });
      assertValidPngBuffer(procSprite.media![0].base64Data);

      // Run sandbox validation + Groovy test + custom Java Spell experiment
      const sbx = await core.validateAndTestCards({
        fuzzGames: 5,
        groovyOrJavaTest: {
          testKey: "CarapaceVanguardSummonTest",
          language: "GROOVY",
          commitToProject: true,
          source: `
            runGym { context, player, opponent ->
              def vanguard = playMinionCard(context, player, "minion_carapace_vanguard")
              assert player.minions.size() == 2
            }
          `,
        },
        customSpellExperiment: {
          language: "JAVA",
          spellClassName: "AmberCarapaceBurstSpell",
          spellSource: `
            package net.demilich.metastone.game.spells.custom;
            import net.demilich.metastone.game.GameContext;
            import net.demilich.metastone.game.Player;
            import net.demilich.metastone.game.entities.Entity;
            import net.demilich.metastone.game.spells.Spell;
            import net.demilich.metastone.game.spells.desc.SpellDesc;
            public class AmberCarapaceBurstSpell extends Spell {
              @Override
              protected void onCast(GameContext context, Player player, SpellDesc desc, Entity source, Entity target) {}
            }
          `,
          testSource: `@Test void testBurst() { runGym((ctx, p, o) -> assert true); }`,
        },
      });
      expect((sbx.structured as any).report.status).toBe("PASSED");
      expect((sbx.structured as any).customSpellExperiment.ok).toBe(true);
      expect((sbx.structured as any).customSpellExperiment.suggestedRepoPath).toContain(
        "AmberCarapaceBurstSpell.java"
      );
    } finally {
      await stdio.close();
    }
  });

  test("Scenario 2: Full Team 5 Hero Class (CLASS + HERO + 2-mana HERO_POWER + 10-card Core skeleton) + mana curve & NWO common complexity audit", async () => {
    const { core } = await createDesignerWorkspace(
      "scen2-designer",
      "Astral Chronomancer",
      "HERO_CLASS_OR_SET"
    );

    const coreCards: Array<{ cardKey: string; cardDesc: AuthoringCardDesc }> = [
      {
        cardKey: "class_chronomancer",
        cardDesc: {
          name: "Chronomancer",
          type: "CLASS",
          heroClass: "TEAL",
          rarity: "FREE",
          collectible: true,
          art: {
            primary: { r: 0.13, g: 0.49, b: 0.52, a: 1 },
            secondary: { r: 0.07, g: 0.28, b: 0.31, a: 1 },
            highlight: { r: 0.45, g: 0.89, b: 0.93, a: 1 },
            shadow: { r: 0.04, g: 0.14, b: 0.16, a: 1 },
          },
        },
      },
      {
        cardKey: "hero_chronomancer_lyra",
        cardDesc: {
          name: "Archchronist Lyra",
          type: "HERO",
          heroClass: "TEAL",
          rarity: "FREE",
          baseManaCost: 0,
          baseHp: 30,
          heroPower: "hero_power_rewind_pulse",
          attributes: { MAX_HP: 30 },
          collectible: false,
        },
      },
      {
        cardKey: "hero_power_rewind_pulse",
        cardDesc: {
          name: "Rewind Pulse",
          type: "HERO_POWER",
          heroClass: "TEAL",
          rarity: "FREE",
          baseManaCost: 2,
          description: "Deal 1 damage. Gain 1 Armor.",
          targetSelection: "ANY",
          spell: {
            class: "MetaSpell",
            spells: [
              { class: "DamageSpell", value: 1 },
              { class: "BuffSpell", target: "FRIENDLY_HERO", armorBonus: 1 },
            ],
          },
          collectible: false,
        },
      },
      ...[1, 1, 2, 2, 3, 3, 4, 5, 6, 7].map((cost, idx) => ({
        cardKey: `minion_chrono_core_${idx + 1}`,
        cardDesc: {
          name: `Chrono Sentinel ${idx + 1}`,
          type: "MINION",
          heroClass: "TEAL",
          rarity: idx === 9 ? "LEGENDARY" : idx >= 7 ? "RARE" : "COMMON",
          baseManaCost: cost,
          baseAttack: cost,
          baseHp: cost + 1,
          description:
            idx === 0
              ? "Whenever a minion takes damage and whenever you cast a spell while holding another spell except on odd turns deal 1 damage to each other minion and draw a card."
              : "Guard.",
          ...(idx === 0
            ? {
                triggers: [
                  { eventTrigger: { class: "AfterSpellCastedTrigger" }, spell: { class: "DrawCardSpell", value: 1 } },
                  { eventTrigger: { class: "DamageReceivedTrigger" }, spell: { class: "DamageSpell", target: "ALL_MINIONS", value: 1 } },
                ],
              }
            : {}),
          collectible: true,
        } satisfies AuthoringCardDesc,
      })),
    ];

    await core.upsertCards({
      summary: "Seed Chronomancer Hero Class + 10-card Core skeleton",
      cards: coreCards,
    });

    // Remove default starter BLUE cards so project holds purely our TEAL class skeleton
    const inspect1 = await core.inspectProjectAndCatalogue({
      heroClass: "TEAL",
      includeAnalytics: true,
      includeHistory: true,
    });
    const analytics1 = (inspect1.structured as any).analytics;
    expect(analytics1.team5Audit.heroClassCompleteness.hasClassCard).toBe(true);
    expect(analytics1.team5Audit.heroClassCompleteness.hasHeroCard).toBe(true);
    expect(analytics1.team5Audit.heroClassCompleteness.hasTwoManaHeroPower).toBe(true);
    expect(analytics1.team5Audit.heroClassCompleteness.collectibleSkeletonCount).toBeGreaterThanOrEqual(10);
    // Common #1 intentionally violates NWO complexity (>24 words + 2 triggers)
    expect(analytics1.nwoCommonComplexity.passed).toBe(false);
    expect(
      analytics1.nwoCommonComplexity.flaggedCommons.some((f: any) => f.cardKey === "minion_chrono_core_1")
    ).toBe(true);

    // Fix NWO violation by simplifying rules text & promoting trigger engine or trimming text via patch_project_state
    await core.patchProjectState({
      summary: "Simplify Chrono Sentinel 1 to satisfy NWO Common complexity",
      patches: [
        {
          op: "replace",
          path: "/cards_map/minion_chrono_core_1/cardDesc/description",
          value: "Guard. Dash.",
        },
        {
          op: "remove",
          path: "/cards_map/minion_chrono_core_1/cardDesc/triggers",
        },
      ],
    });

    const inspect2 = await core.inspectProjectAndCatalogue({ includeAnalytics: true });
    expect((inspect2.structured as any).analytics.nwoCommonComplexity.passed).toBe(true);
  });

  test("Scenario 3: Publishing custom cards -> Constructed 30-card deck creation (cardIds & multiline deckList) -> update_deck -> validationReport.valid === true", async () => {
    const { core } = await createDesignerWorkspace("scen3-designer", "Constructed Deck Foundry");

    // Author 16 distinct collectible BLUE cards (14 Commons/Rares x2 + 2 Legendaries x1 = 30 cards!)
    const cards: Array<{ cardKey: string; cardDesc: AuthoringCardDesc }> = [];
    for (let i = 1; i <= 14; i++) {
      const cost = (i % 7) + 1;
      cards.push({
        cardKey: `minion_frost_adept_${i}`,
        cardDesc: {
          name: `Frost Adept ${i}`,
          type: "MINION",
          heroClass: "BLUE",
          rarity: i <= 10 ? "COMMON" : "RARE",
          baseManaCost: cost,
          baseAttack: cost,
          baseHp: cost + 1,
          description: "Guard.",
          collectible: true,
        },
      });
    }
    cards.push(
      {
        cardKey: "minion_archmage_solaris",
        cardDesc: {
          name: "Archmage Solaris",
          type: "MINION",
          heroClass: "BLUE",
          rarity: "LEGENDARY",
          baseManaCost: 6,
          baseAttack: 5,
          baseHp: 6,
          description: "Opener: Draw 2 cards.",
          battlecry: {
            targetSelection: "NONE",
            spell: { class: "DrawCardSpell", value: 2 },
          },
          collectible: true,
        },
      },
      {
        cardKey: "minion_glacier_titan",
        cardDesc: {
          name: "Glacier Titan",
          type: "MINION",
          heroClass: "BLUE",
          rarity: "LEGENDARY",
          baseManaCost: 8,
          baseAttack: 8,
          baseHp: 8,
          description: "Guard. Drain.",
          collectible: true,
        },
      }
    );

    await core.upsertCards({ summary: "Author 16 BLUE constructed cards", cards });

    const pub = await core.manageCollectionDecksAndInvites({
      operation: "publish_project_cards",
      cardKeys: cards.map((c) => c.cardKey),
    });
    expect((pub.structured as any).publishedCards).toHaveLength(16);

    // 1. Build 30-card deck via explicit cardIds array
    const cardIds30: string[] = [];
    for (let i = 1; i <= 14; i++) {
      cardIds30.push(`minion_frost_adept_${i}`, `minion_frost_adept_${i}`);
    }
    cardIds30.push("minion_archmage_solaris", "minion_glacier_titan");
    expect(cardIds30).toHaveLength(30);

    const deckFromIds = await core.manageCollectionDecksAndInvites({
      operation: "create_deck",
      deckName: "Frost Midrange (IDs)",
      heroClass: "BLUE",
      cardIds: cardIds30,
    });
    const d1 = (deckFromIds.structured as any).deck;
    expect(d1.validationReport.valid).toBe(true);
    expect(d1.cardIds).toHaveLength(30);

    // 2. Build 30-card deck via community multiline deckList import!
    const deckListText = [
      "### Frost Midrange (Imported)",
      "Class: Mage",
      "Format: Custom",
      ...Array.from({ length: 14 }, (_, i) => `2x (${((i + 1) % 7) + 1}) Frost Adept ${i + 1}`),
      "1x (6) Archmage Solaris",
      "1x (8) Glacier Titan",
    ].join("\n");

    const deckFromList = await core.manageCollectionDecksAndInvites({
      operation: "create_deck",
      deckList: deckListText,
    });
    const d2 = (deckFromList.structured as any).deck;
    expect(d2.name).toBe("Frost Midrange (Imported)");
    expect(d2.heroClass).toBe("BLUE");
    expect(d2.cardIds).toHaveLength(30);
    expect(d2.validationReport.valid).toBe(true);

    // 3. Mutate deck via update_deck (pull 1 card + push 1 neutral built-in card + rename)
    const updated = await core.manageCollectionDecksAndInvites({
      operation: "update_deck",
      deckId: d2.id,
      pullAllCardIds: ["minion_glacier_titan"],
      pushCardIds: ["minion_chillwind_yeti"],
      deckName: "Frost Yeti Hybrid",
    });
    const d2Updated = (updated.structured as any).deck;
    expect(d2Updated.name).toBe("Frost Yeti Hybrid");
    expect(d2Updated.cardIds).toHaveLength(30);
    expect(d2Updated.validationReport.valid).toBe(true);

    // Launch constructed AI bot match with the valid 30-card deck
    const botMatch = await core.manageGameSession({
      operation: "start_constructed_bot_match",
      deckId: d2Updated.id,
    });
    expect((botMatch.structured as any).enqueued).toBe(true);

    // Duplicate & delete duplicated deck
    const dup = await core.manageCollectionDecksAndInvites({
      operation: "duplicate_deck",
      deckId: d2Updated.id,
    });
    const dupId = (dup.structured as any).deck.id;
    const saved = await core.manageCollectionDecksAndInvites({ operation: "list_saved_content" });
    expect((saved.structured as any).decks.length).toBeGreaterThanOrEqual(3);

    const del = await core.manageCollectionDecksAndInvites({
      operation: "delete_deck",
      deckId: dupId,
    });
    expect((del.structured as any).deleted).toBe(true);
  });

  test("Scenario 4: 8-card Enabler/Payoff synergy package + bulk-recode + selective approve + atomic revert", async () => {
    mockSessionState.sub = "scen4-designer";
    const { core, project, gqlClient } = await createDesignerWorkspace(
      "scen4-designer",
      "Mech Overclock Package",
      "HERO_CLASS_OR_SET"
    );

    const packageCards: Array<{ cardKey: string; cardDesc: AuthoringCardDesc }> = [
      // 5 Enablers (MECH tribe + token/draw/buff generators)
      ...Array.from({ length: 5 }, (_, idx) => ({
        cardKey: `minion_clockwork_enabler_${idx + 1}`,
        cardDesc: {
          name: `Clockwork Tinker ${idx + 1}`,
          type: "MINION",
          heroClass: "GOLD",
          rarity: "COMMON",
          baseManaCost: idx + 1,
          baseAttack: idx + 1,
          baseHp: idx + 2,
          race: "MECH",
          description: "Guard.",
          collectible: true,
        },
      })),
      // 3 Payoffs (scale off MECHs controlled)
      ...Array.from({ length: 3 }, (_, idx) => ({
        cardKey: `minion_overclock_payoff_${idx + 1}`,
        cardDesc: {
          name: `Overclock Overseer ${idx + 1}`,
          type: "MINION",
          heroClass: "GOLD",
          rarity: "RARE",
          baseManaCost: idx + 3,
          baseAttack: idx + 2,
          baseHp: idx + 4,
          description: "Opener: Gain +1/+1 for each friendly Mech you control.",
          battlecry: {
            targetSelection: "NONE",
            spell: {
              class: "BuffSpell",
              target: "SELF",
              value: {
                class: "EntityCountValueProvider",
                target: "FRIENDLY_MINIONS",
                filter: { class: "RaceFilter", race: "MECH" },
              },
            },
          },
          collectible: true,
        },
      })),
    ];

    const upserted = await core.upsertCards({
      summary: "Author 8-card Mech Enabler/Payoff package",
      cards: packageCards,
    });
    const baseRevId = (upserted.structured as any).revisionId;
    const baseCardsMap = (upserted.structured as any).cardsMap;

    const inspect = await core.inspectProjectAndCatalogue({
      heroClass: "GOLD",
      includeAnalytics: true,
    });
    const syn = (inspect.structured as any).analytics.team5Audit.synergyPackage;
    expect(syn.enablerCount).toBeGreaterThanOrEqual(5);
    expect(syn.payoffCount).toBeGreaterThanOrEqual(3);
    expect(syn.healthyRatio).toBe(true);

    // Stage 4 spreadsheet edits (2 text edits needing recode + 2 pure stat edits)
    let staged = {};
    staged = stageSpreadsheetRowEdit(staged, "minion_clockwork_enabler_1", baseCardsMap.minion_clockwork_enabler_1.cardDesc, {
      description: "Opener: Deal 2 damage.",
    });
    staged = stageSpreadsheetRowEdit(staged, "minion_clockwork_enabler_2", baseCardsMap.minion_clockwork_enabler_2.cardDesc, {
      description: "Aftermath: Draw a card.",
    });
    staged = stageSpreadsheetRowEdit(staged, "minion_clockwork_enabler_3", baseCardsMap.minion_clockwork_enabler_3.cardDesc, {
      baseHp: 6,
    });
    staged = stageSpreadsheetRowEdit(staged, "minion_clockwork_enabler_4", baseCardsMap.minion_clockwork_enabler_4.cardDesc, {
      baseAttack: 5,
    });
    const rows: BulkRecodeRow[] = Object.values(staged);
    const bulkSchema = createAuthoringAgentGraphQLSchema({
      createDataClient: () => gqlClient,
    });
    const runBulkGql = async (input: Record<string, unknown>) => {
      const out = await graphql({
        schema: bulkSchema,
        source:
          "mutation BulkRecode($input: AuthoringBulkRecodeInput!) { mutateAuthoringBulkRecode(input: $input) { resultJson } }",
        variableValues: { input },
        contextValue: {
          auth: {
            userSub: mockSessionState.sub || "designer-alice",
            accessToken: "",
            isGuest: false,
          },
        },
      });
      expect(out.errors).toBeUndefined();
      return JSON.parse(
        (out.data?.mutateAuthoringBulkRecode as { resultJson: string }).resultJson
      );
    };

    // 1. commit_recode
    const recodeOut = await runBulkGql({
      action: "commit_recode",
      projectId: project.id,
      baseRevisionId: baseRevId,
      rowsJson: JSON.stringify(rows),
    });
    expect(recodeOut.status).toBe(200);
    expect(recodeOut.promptCacheKey).toBe(`spellsource-bulk-recode:${project.id}`);
    const batchId = recodeOut.batch.id;

    // 2. Selective apply_approved (approve ONLY enabler_1 and enabler_3; leave enabler_2 and enabler_4 untouched!)
    const applyOut = await runBulkGql({
      action: "apply_approved",
      projectId: project.id,
      batchId,
      approvedCardKeys: ["minion_clockwork_enabler_1", "minion_clockwork_enabler_3"],
    });
    expect(applyOut.status).toBe(200);
    const appliedRev = applyOut.revision;
    expect(appliedRev.cardsMap.minion_clockwork_enabler_1.cardDesc.attributes.BATTLECRY).toBe(true);
    expect(appliedRev.cardsMap.minion_clockwork_enabler_3.cardDesc.baseHp).toBe(6);
    // Unapproved rows remained untouched!
    expect(appliedRev.cardsMap.minion_clockwork_enabler_4.cardDesc.baseAttack).toBe(4);

    // 3. Atomic revert_batch
    const revertOut = await runBulkGql({
      action: "revert_batch",
      projectId: project.id,
      batchId,
    });
    expect(revertOut.status).toBe(200);
    const revertedRev = revertOut.revision;
    expect(revertedRev.cardsMap.minion_clockwork_enabler_3.cardDesc.baseHp).toBe(4);
    expect(revertedRev.cardsMap.minion_clockwork_enabler_1.cardDesc.description).toBe("Guard.");
  });

  test("Scenario 5: MTG Nuts & Bolts 5-card signpost cycle + ASFAN mechanical density + cycle symmetry + in-slot playtest card replacement & RFC 6902 copy/move", async () => {
    const { gqlClient } = await createDesignerWorkspace("scen5-designer", "Signpost Cycle Init");
    const cycleProject = await gqlClient.createProject({
      title: "Guild Signpost Cycle",
      scope: "SINGLE_CARD",
      initialCardsMap: {},
    });
    const thread = await gqlClient.ensureChatThread(cycleProject.id);
    const core = new SpellsourceToolCore({
      userSub: "scen5-designer",
      projectId: cycleProject.id,
      threadId: thread.id,
      gqlClient,
      sandboxClient: new KubernetesAuthoringSandboxClient({
        userSub: "scen5-designer",
        projectId: cycleProject.id,
      }),
      quotaManager: new AuthoringQuotaManager({}, { forceInMemory: true }),
      getHeadState: async () => {
        const p = (await gqlClient.getProject(cycleProject.id))!;
        return {
          headRevisionId: p.headRevisionId,
          cardsMap: p.headRevision?.cardsMap ?? {},
          encounterSpec: p.headRevision?.encounterSpec ?? null,
          testsMap: p.headRevision?.testsMap ?? {},
          generationContext: thread.generationContextJson,
        };
      },
      onGenerationContextUpdated: async () => undefined,
    });

    const classes = ["BLUE", "RED", "GREEN", "GOLD", "VIOLET"];
    await core.upsertCards({
      summary: "Create 5-card multi-class Rare signpost cycle",
      cards: classes.map((hc, i) => ({
        cardKey: `minion_signpost_${hc.toLowerCase()}`,
        cardDesc: {
          name: `${hc} Signpost Herald`,
          type: "MINION",
          heroClass: hc,
          rarity: "RARE",
          baseManaCost: 4,
          baseAttack: 4,
          baseHp: 5,
          race: "ELEMENTAL",
          description: i < 3 ? "Guard. Drain." : "Guard.",
          collectible: true,
        },
      })),
    });

    const inspect1 = await core.inspectProjectAndCatalogue({
      includeAnalytics: true,
      analyticsThemes: ["ELEMENTAL", "Drain"],
      cycleCardKeys: classes.map((hc) => `minion_signpost_${hc.toLowerCase()}`),
    });
    const analytics1 = (inspect1.structured as any).analytics;
    // 5 cards in pool, all 5 have Guard & ELEMENTAL -> ASFAN in 5-card pack = 5.0; 3/5 have Drain -> ASFAN = 3.0!
    expect(analytics1.asfan.keywordAsfan.GUARD).toBeCloseTo(5.0, 2);
    expect(analytics1.asfan.keywordAsfan.DRAIN).toBeCloseTo(3.0, 2);
    expect(analytics1.asfan.tribeAsfan.ELEMENTAL).toBeCloseTo(5.0, 2);
    expect(analytics1.cycleSymmetry[0].symmetric).toBe(true);

    // In-slot playtest card replacement + RFC 6902 copy/move + batchTransform
    const replaced = await core.patchProjectState({
      summary: "Replace VIOLET signpost slot with Void Ascendant and buff cycle HP by +1",
      replaceCardSlot: {
        oldCardKey: "minion_signpost_violet",
        newCardKey: "minion_void_ascendant",
        newCardDesc: {
          name: "Void Ascendant",
          type: "MINION",
          heroClass: "VIOLET",
          rarity: "RARE",
          baseManaCost: 4,
          baseAttack: 3,
          baseHp: 5,
          race: "ELEMENTAL",
          description: "Guard. Drain.",
          collectible: true,
        },
      },
      patches: [
        {
          op: "copy",
          from: "/cards_map/minion_signpost_blue/cardDesc/race",
          path: "/cards_map/minion_void_ascendant/cardDesc/race",
        },
      ],
      batchTransform: {
        filter: { rarity: "RARE" },
        adjustHp: 1,
      },
    });
    const updatedMap = (replaced.structured as any).cardsMap;
    expect(updatedMap.minion_signpost_violet).toBeUndefined();
    expect(updatedMap.minion_void_ascendant.cardDesc.baseHp).toBe(6);
    expect(updatedMap.minion_signpost_blue.cardDesc.baseHp).toBe(6);
    expect(replaced.media!.length).toBeGreaterThanOrEqual(5);
  });

  test("Scenario 6: DiscoverSpell pool breadth & zero self-recursion check + live play_action Discover choice stepping", async () => {
    const { core } = await createDesignerWorkspace("scen6-designer", "Arcane Discovery Lab");

    // First author a self-recursive DiscoverSpell (no excludeSource!) + 3 BLUE spells so pool has >=3
    await core.upsertCards({
      summary: "Author 3 BLUE spells + recursive Discover spell",
      cards: [
        {
          cardKey: "spell_arcane_spark",
          cardDesc: {
            name: "Arcane Spark",
            type: "SPELL",
            heroClass: "BLUE",
            rarity: "COMMON",
            baseManaCost: 1,
            description: "Deal 2 damage.",
            targetSelection: "ANY",
            spell: { class: "DamageSpell", value: 2 },
            collectible: true,
          },
        },
        {
          cardKey: "spell_frost_lance",
          cardDesc: {
            name: "Frost Lance",
            type: "SPELL",
            heroClass: "BLUE",
            rarity: "COMMON",
            baseManaCost: 2,
            description: "Deal 3 damage.",
            targetSelection: "ANY",
            spell: { class: "DamageSpell", value: 3 },
            collectible: true,
          },
        },
        {
          cardKey: "spell_time_echo",
          cardDesc: {
            name: "Time Echo",
            type: "SPELL",
            heroClass: "BLUE",
            rarity: "RARE",
            baseManaCost: 2,
            description: "Discover a BLUE Spell.",
            targetSelection: "NONE",
            spell: {
              class: "DiscoverSpell",
              spell: { class: "ReceiveCardSpell" },
              cardFilter: { class: "CardFilter", heroClass: "BLUE", cardType: "SPELL" },
            },
            collectible: true,
          },
        },
      ],
    });

    const auditBefore = await core.inspectProjectAndCatalogue({
      includeAnalytics: true,
      includeCatalogue: true,
      heroClass: "BLUE",
      type: "SPELL",
    });
    const discBefore = (auditBefore.structured as any).analytics.team5Audit.discoverAndTokenPools.discoverAudits[0];
    expect(discBefore.sufficientBreadth).toBe(true);
    expect(discBefore.zeroSelfRecursion).toBe(false);

    // Fix self-recursion by patching excludeSource: true
    await core.patchProjectState({
      summary: "Add excludeSource: true to Time Echo DiscoverSpell",
      patches: [
        {
          op: "add",
          path: "/cards_map/spell_time_echo/cardDesc/spell/excludeSource",
          value: true,
        },
      ],
    });

    const auditAfter = await core.inspectProjectAndCatalogue({ includeAnalytics: true });
    const discAfter = (auditAfter.structured as any).analytics.team5Audit.discoverAndTokenPools.discoverAudits[0];
    expect(discAfter.sufficientBreadth).toBe(true);
    expect(discAfter.zeroSelfRecursion).toBe(true);
    expect((auditAfter.structured as any).analytics.team5Audit.discoverAndTokenPools.allHealthy).toBe(true);

    // Launch live match with Time Echo in hand and step play_action -> Discover choice!
    const started = await core.manageGameSession({
      operation: "start_match",
      mode: "BOT",
      scenario: {
        ...emptyPosition,
        player0: {
          ...emptyPosition.player0,
          mana: 5,
          maxMana: 5,
          handCardIds: ["spell_time_echo"],
        },
      },
    });
    const session = (started.structured as any).session;
    assertValidPngBuffer(started.media![0].base64Data);

    const inspected = await core.manageGameSession({
      operation: "inspect_state",
      sessionId: session.id,
    });
    const playEchoAction = (inspected.structured as any).matchState.actions.all[0];
    expect(playEchoAction.description).toContain("Time Echo");
    expect(playEchoAction.choices.length).toBeGreaterThanOrEqual(2);

    // Step 1: Cast Time Echo -> transitions legal actions to DISCOVER choices
    const afterCast = await core.manageGameSession({
      operation: "play_action",
      sessionId: session.id,
      playerSecret: session.playerSecret,
      actionIndex: playEchoAction.action,
    });
    const discoverChoices = (afterCast.structured as any).matchState.actions.all;
    expect(discoverChoices[0].actionType).toBe("DISCOVER");

    // Step 2: Select choice #0 -> adds discovered spell to Player 0's hand!
    const afterPick = await core.manageGameSession({
      operation: "play_action",
      sessionId: session.id,
      playerSecret: session.playerSecret,
      actionIndex: 0,
    });
    expect((afterPick.structured as any).matchState.summary).toMatch(/Discovered/i);
  });

  test("Scenario 7: Rogue Run boss encounter + scaling enchantment + equipment_* passive treasure submission", async () => {
    const { core } = await createDesignerWorkspace(
      "scen7-designer",
      "Obsidian Warden Boss",
      "ROGUE_ENCOUNTER"
    );

    await core.upsertCards({
      summary: "Author custom passive treasure equipment_obsidian_aegis",
      cards: [
        {
          cardKey: "equipment_obsidian_aegis",
          cardDesc: {
            name: "Obsidian Aegis",
            type: "ENCHANTMENT",
            heroClass: "ANY",
            rarity: "EPIC",
            description: "Passive: At the start of your turn, gain 3 Armor.",
            triggers: [
              {
                eventTrigger: { class: "TurnStartTrigger", targetPlayer: "SELF" },
                spell: { class: "BuffSpell", target: "FRIENDLY_HERO", armorBonus: 3 },
              },
            ],
            attributes: { EQUIPMENT: true },
            collectible: false,
          },
        },
      ],
    });

    await core.patchProjectState({
      summary: "Raise Rogue encounter level to 5 and register reward treasure",
      patches: [
        { op: "replace", path: "/encounter_spec/encounterLevel", value: 5 },
        { op: "add", path: "/encounter_spec/rewardTreasureCardKeys/-", value: "equipment_obsidian_aegis" },
      ],
    });

    const submitted = await core.manageGameSession({
      operation: "submit_rogue_treasure",
      cardKey: "equipment_obsidian_aegis",
    });
    expect((submitted.structured as any).submission.reviewStatus).toBe("PENDING_REVIEW");

    const bossMatch = await core.manageGameSession({
      operation: "start_match",
      mode: "ROGUE_ENCOUNTER",
    });
    expect((bossMatch.structured as any).session.mode).toBe("ROGUE_ENCOUNTER");
  });

  test("Scenario 8: Live AI Bot & Hotseat Match + mid-match steering + 3-tier snapshot fork (PINNED, FAST_FORWARD, TRANSPLANT) + webglCommands", async () => {
    const { core } = await createDesignerWorkspace("scen8-designer", "Snapshot Time Machine");

    const started = await core.manageGameSession({
      operation: "start_match",
      mode: "HOTSEAT_STEERED",
      scenario: {
        ...emptyPosition,
        player0: { ...emptyPosition.player0, mana: 4, maxMana: 4, boardCardIds: ["minion_chillwind_yeti"] },
        player1: { ...emptyPosition.player1, mana: 4, maxMana: 4, boardCardIds: ["minion_bloodfen_raptor"] },
      },
    });
    const session = (started.structured as any).session;
    expect(started.webglCommands).toEqual([
      { action: "set_authoring_mode", mode: "live_match" },
      {
        action: "connect_authoring_match",
        playerKey: session.playerKey,
        playerSecret: session.playerSecret,
        mode: "HOTSEAT_STEERED",
      },
    ]);

    // Mid-match steering across resources, card injection, entity damage, opponent mode, and bot stepping
    await core.manageGameSession({
      operation: "steer_match",
      sessionId: session.id,
      steerAction: "SET_OPPONENT_MODE",
      steerPayload: { opponentMode: "PAUSED" },
    });
    await core.manageGameSession({
      operation: "steer_match",
      sessionId: session.id,
      steerAction: "SET_PLAYER_RESOURCES",
      steerPayload: { playerIndex: 0, mana: 10, maxMana: 10, armor: 5 },
    });
    const injected = await core.manageGameSession({
      operation: "steer_match",
      sessionId: session.id,
      steerAction: "DRAW_OR_INJECT_CARD",
      steerPayload: { playerIndex: 0, cardId: "spell_fireball", zone: "HAND" },
    });
    assertValidPngBuffer(injected.media![0].base64Data);

    await core.manageGameSession({
      operation: "steer_match",
      sessionId: session.id,
      steerAction: "ADVANCE_BOT_STEP",
      steerPayload: {},
    });

    // Save durable snapshot
    const savedSnap = await core.manageGameSession({
      operation: "save_snapshot",
      sessionId: session.id,
      snapshotLabel: "Turn 2 Board Checkpoint",
    });
    const snapshotId = (savedSnap.structured as any).snapshot.id;
    expect(savedSnap.webglCommands![0]).toMatchObject({ action: "load_visual_snapshot" });

    const listed = await core.manageGameSession({ operation: "list_snapshots" });
    expect((listed.structured as any).snapshots).toHaveLength(1);

    // Mutate project HEAD revision after snapshot was taken
    await core.upsertCards({
      summary: "Buff card after snapshot",
      cards: [
        {
          cardKey: "minion_time_traveler",
          cardDesc: {
            name: "Time Traveler",
            type: "MINION",
            heroClass: "ANY",
            rarity: "RARE",
            baseManaCost: 3,
            baseAttack: 4,
            baseHp: 4,
            description: "Dash.",
            collectible: true,
          },
        },
      ],
    });

    // Fork snapshot across all 3 compatibility tiers: PINNED, FAST_FORWARD, TRANSPLANT
    for (const tier of ["PINNED", "FAST_FORWARD", "TRANSPLANT"] as const) {
      const forked = await core.manageGameSession({
        operation: "start_match",
        mode: "BOT",
        fromSnapshotId: snapshotId,
        compatibilityMode: tier,
      });
      expect((forked.structured as any).session.compatibilityMode).toBe(tier);
      expect((forked.structured as any).session.originSnapshotId).toBe(snapshotId);
    }
  });

  test("Scenario 9: PvP Match Invitation (create_match_invite_qr) -> verify https://spellsource.com/game?room=<uuid>, QR PNG contrast pixels, and Player B inspect -> accept pairing", async () => {
    const playerA = await createDesignerWorkspace("player-a-host", "Player A PvP Deck");
    const playerB = await createDesignerWorkspace("player-b-guest", "Player B PvP Deck");

    // Both players create valid 30-card decks using built-in classic cards (15 x 2 = 30)
    const thirtyClassicIds: string[] = [];
    const builtInSample = await playerA.core.inspectProjectAndCatalogue({
      includeCatalogue: true,
      heroClass: "ANY",
      type: "MINION",
      catalogueLimit: 30,
      includeAnalytics: false,
    });
    const collectibleNeutralIds = ((builtInSample.structured as any).catalogueMatches.items as any[])
      .filter((c) => c.cardDesc.collectible !== false && (c.cardDesc.rarity ?? "COMMON") !== "LEGENDARY")
      .slice(0, 15)
      .map((c) => c.cardId);
    for (const cid of collectibleNeutralIds) {
      thirtyClassicIds.push(cid, cid);
    }
    expect(thirtyClassicIds).toHaveLength(30);

    const deckA = (
      await playerA.core.manageCollectionDecksAndInvites({
        operation: "create_deck",
        deckName: "Player A Challenge Deck",
        heroClass: "BLUE",
        cardIds: thirtyClassicIds,
      })
    ).structured as any;
    expect(deckA.deck.validationReport.valid).toBe(true);

    const deckB = (
      await playerB.core.manageCollectionDecksAndInvites({
        operation: "create_deck",
        deckName: "Player B Counter Deck",
        heroClass: "RED",
        cardIds: thirtyClassicIds,
      })
    ).structured as any;
    expect(deckB.deck.validationReport.valid).toBe(true);

    // Player A generates PvP Match Invite QR Code via MCP tools/call
    const stdioA = createInMemoryMcpStdioClient(playerA.mcpServer);
    try {
      const inviteRes = await stdioA.request<{
        isError: boolean;
        content: Array<{ type: string; data?: string; mimeType?: string }>;
        structuredContent: Record<string, any>;
      }>("tools/call", {
        name: "manage_collection_decks_and_invites",
        arguments: {
          operation: "create_match_invite_qr",
          deckId: deckA.deck.id,
          message: "Best of 3 custom challenge!",
        },
      });
      expect(inviteRes.isError).toBe(false);
      const { inviteId, queueId, joinUrl } = inviteRes.structuredContent;
      expect(joinUrl).toMatch(/^https:\/\/spellsource\.com\/game\?room=[0-9a-f-]{36}$/);
      expect(queueId).toBe(`invite-${inviteId}`);

      const qrImg = inviteRes.content.find((c) => c.type === "image")!;
      expect(qrImg.mimeType).toBe("image/png");
      const { bytes, width, height } = assertValidPngBuffer(qrImg.data!);
      expect(width).toBeGreaterThanOrEqual(200);
      expect(height).toBeGreaterThan(width); // caption height included

      // Decode raw pixels with sharp to verify crisp black & white high-contrast QR modules
      const { data: rawPixels, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
      let darkPixels = 0;
      let lightPixels = 0;
      for (let i = 0; i < rawPixels.length; i += info.channels) {
        const luma = (rawPixels[i] + rawPixels[i + 1] + rawPixels[i + 2]) / 3;
        if (luma < 32) darkPixels++;
        else if (luma > 224) lightPixels++;
      }
      expect(darkPixels).toBeGreaterThan(2000);
      expect(lightPixels).toBeGreaterThan(darkPixels);

      // Also read QR code PNG over MCP resources/read `spellsource://invites/{id}/qr.png`
      const qrResource = await stdioA.request<{ contents: Array<{ blob: string }> }>(
        "resources/read",
        { uri: `spellsource://invites/${inviteId}/qr.png` }
      );
      assertValidPngBuffer(qrResource.contents[0].blob);

      // Player B inspects and accepts the invite -> pairs both players into private queue
      const inspectedByB = await playerB.core.manageCollectionDecksAndInvites({
        operation: "inspect_invite",
        inviteId,
      });
      expect((inspectedByB.structured as any).invite.status).toBe("PENDING");

      const acceptedByB = await playerB.core.manageCollectionDecksAndInvites({
        operation: "accept_invite",
        inviteId,
        deckId: deckB.deck.id,
      });
      expect((acceptedByB.structured as any).invite.status).toBe("ACCEPTED");
      expect((acceptedByB.structured as any).invite.queueId).toBe(`invite-${inviteId}`);
      expect((acceptedByB.structured as any).invite.toUserId).toBe("player-b-guest");
    } finally {
      await stdioA.close();
    }
  });

  test("Scenario 10: Multi-thread conversation switching + multi-project isolation + stream-resume + /try/[cardId] share & fork + /api/mcp HTTP + /api/readiness", async () => {
    mockSessionState.sub = "scen10-architect";
    const ws1 = await createDesignerWorkspace("scen10-architect", "Project Alpha");
    const ws2 = await createDesignerWorkspace("scen10-architect", "Project Beta");

    const subgraphSchema = createAuthoringAgentGraphQLSchema({
      createDataClient: () => ws1.gqlClient,
    });
    const subgraphSchemaBeta = createAuthoringAgentGraphQLSchema({
      createDataClient: () => ws2.gqlClient,
    });
    const authCtx = {
      auth: { userSub: "scen10-architect", accessToken: "test-token", isGuest: false },
    };

    // 1. Multi-thread lifecycle via GraphQL mutations
    const createT2Res = await graphql({
      schema: subgraphSchema,
      source: `mutation($p: ID!, $title: String) {
        createAuthoringThread(projectId: $p, title: $title) { id title }
      }`,
      variableValues: { p: ws1.project.id, title: "Balance Exploration Thread" },
      contextValue: authCtx,
    });
    expect(createT2Res.errors).toBeUndefined();
    const thread2Id = (createT2Res.data?.createAuthoringThread as { id: string }).id;
    const afterCreateProj = await ws1.gqlClient.getProject(ws1.project.id);
    expect(afterCreateProj?.threads?.length).toBe(2);

    const renameT2Res = await graphql({
      schema: subgraphSchema,
      source: `mutation($t: ID!, $title: String!) {
        renameAuthoringThread(threadId: $t, title: $title) { id title }
      }`,
      variableValues: { t: thread2Id, title: "Aggro Balance Pass" },
      contextValue: authCtx,
    });
    expect(renameT2Res.errors).toBeUndefined();
    expect((renameT2Res.data?.renameAuthoringThread as { title: string }).title).toBe(
      "Aggro Balance Pass"
    );

    // Persist distinct messages in Thread 1 vs Thread 2 + Project Beta to verify zero cross-talk
    await ws1.gqlClient.upsertChatMessage({
      id: "msg-t1",
      threadId: ws1.thread.id,
      projectId: ws1.project.id,
      authorSub: "scen10-architect",
      role: "user",
      partsJson: [{ type: "text", text: "Hello Thread 1" }],
      status: "COMPLETE",
      createdAt: new Date().toISOString(),
    });
    await ws1.gqlClient.upsertChatMessage({
      id: "msg-t2",
      threadId: thread2Id,
      projectId: ws1.project.id,
      authorSub: "scen10-architect",
      role: "user",
      partsJson: [{ type: "text", text: "Hello Thread 2" }],
      status: "COMPLETE",
      createdAt: new Date().toISOString(),
    });

    const beforeSwitch = await ws1.gqlClient.getChatThread(ws1.thread.id);
    const beforeOrder = (await ws1.gqlClient.listConversationHistory()).map((t) => t.id);
    const switchT1Res = await graphql({
      schema: subgraphSchema,
      source: `mutation($t: ID!) {
        switchAuthoringThread(threadId: $t) { messagesJson }
      }`,
      variableValues: { t: ws1.thread.id },
      contextValue: authCtx,
    });
    expect(switchT1Res.errors).toBeUndefined();
    const switchedMessages = JSON.parse(
      (switchT1Res.data?.switchAuthoringThread as { messagesJson: string }).messagesJson
    );
    expect(switchedMessages).toHaveLength(1);
    expect(switchedMessages[0].id).toBe("msg-t1");

    // Verify getProject returns threads[] ordered by updatedAt DESC with chatThread = threads[0]
    const projHydrated = await ws1.gqlClient.getProject(ws1.project.id);
    expect(projHydrated!.threads!.length).toBe(2);
    expect((await ws1.gqlClient.getChatThread(ws1.thread.id))!.updatedAt).toBe(
      beforeSwitch!.updatedAt
    );
    expect((await ws1.gqlClient.listConversationHistory()).map((t) => t.id)).toEqual(beforeOrder);

    // Archive Thread 2 and confirm authoringProject.threads only shows active threads
    const archiveT2Res = await graphql({
      schema: subgraphSchema,
      source: `mutation($t: ID!, $p: ID) {
        archiveAuthoringThread(threadId: $t, projectId: $p) { id isArchived }
      }`,
      variableValues: { t: thread2Id, p: ws1.project.id },
      contextValue: authCtx,
    });
    expect(archiveT2Res.errors).toBeUndefined();
    const projAlphaAfterArchive = await graphql({
      schema: subgraphSchema,
      source: `query($p: ID!) { authoringProject(projectId: $p) { threads { id isArchived } } }`,
      variableValues: { p: ws1.project.id },
      contextValue: authCtx,
    });
    expect(
      (
        projAlphaAfterArchive.data?.authoringProject as {
          threads: Array<{ id: string; isArchived: boolean }>;
        }
      ).threads
        .filter((t) => !t.isArchived)
        .map((t) => t.id)
    ).toEqual([ws1.thread.id]);

    // Verify Project Beta has zero messages or threads from Project Alpha
    const projBetaRes = await graphql({
      schema: subgraphSchemaBeta,
      source: `query($p: ID!) { authoringProject(projectId: $p) { threads { id isArchived } } }`,
      variableValues: { p: ws2.project.id },
      contextValue: authCtx,
    });
    expect(
      (
        projBetaRes.data?.authoringProject as {
          threads: Array<{ id: string; isArchived: boolean }>;
        }
      ).threads
        .filter((t) => !t.isArchived)
        .map((t) => t.id)
    ).toEqual([ws2.thread.id]);

    // 2. A reopened conversation names the response that is still running
    const run = await ChatRun.claim({
      threadId: ws1.thread.id,
      projectId: ws1.project.id,
      messageId: "msg-stream-10",
      gqlClient: ws1.gqlClient,
    });
    const streamingRow = {
      id: "msg-stream-10", threadId: ws1.thread.id, projectId: ws1.project.id, authorSub: "designer-alice",
      role: "assistant" as const, partsJson: [], status: "STREAMING" as const, createdAt: new Date().toISOString(),
    };
    await ws1.gqlClient.upsertChatMessage(streamingRow);
    const openThread = async () => {
      const res = await graphql({
        schema: subgraphSchema,
        source: `query($t: ID!) { authoringConversation(threadId: $t) { activeMessageId messagesJson } }`,
        variableValues: { t: ws1.thread.id },
        contextValue: { auth: { userSub: "scen10-architect", accessToken: "test-token" } },
      });
      expect(res.errors).toBeUndefined();
      const conv = res.data?.authoringConversation as { activeMessageId: string | null; messagesJson: string };
      return {
        active: conv.activeMessageId ? { messageId: conv.activeMessageId, finishedToolCallIds: [] } : null,
        messages: JSON.parse(conv.messagesJson),
      };
    };
    expect((await openThread()).active).toEqual({ messageId: "msg-stream-10", finishedToolCallIds: [] });
    await ws1.gqlClient.upsertChatMessage({ ...streamingRow, status: "COMPLETE", partsJson: [{ type: "text", text: "Done" }] });
    await run.finish();
    const reopened = await openThread();
    expect(reopened.active).toBeNull();
    expect(reopened.messages.at(-1)).toMatchObject({ id: "msg-stream-10", status: "COMPLETE" });

    // 3. Public /try/[cardId] share QR, anonymous preview + instant play, and Player B fork!
    const firstCardKey = Object.keys(ws1.project.headRevision!.cardsMap)[0];
    const sharedQr = await ws1.core.manageCollectionDecksAndInvites({
      operation: "create_match_invite_qr",
      inviteTarget: "shared_card",
      sharedCardKey: firstCardKey,
    });
    expect((sharedQr.structured as any).joinUrl).toContain(`/try/${firstCardKey}`);
    assertValidPngBuffer(sharedQr.media![0].base64Data);

    mockSessionState.sub = undefined; // Anonymous viewer!
    const previewRes = await graphql({
      schema: subgraphSchema,
      source: `query($p: ID!, $c: String) { authoringSharedCardPreview(projectId: $p, cardKey: $c) }`,
      variableValues: { p: ws1.project.id, c: firstCardKey },
      contextValue: { auth: null },
    });
    expect(previewRes.errors).toBeUndefined();
    const parsedPreview = JSON.parse(String(previewRes.data?.authoringSharedCardPreview));
    expect(parsedPreview.cardKey).toBe(firstCardKey);

    const playSharedRes = await graphql({
      schema: subgraphSchema,
      source: `mutation($op: String!, $payloadJson: String!) { mutateAuthoringSharePlay(operation: $op, payloadJson: $payloadJson) }`,
      variableValues: {
        op: "start_shared_match",
        payloadJson: JSON.stringify({
          projectId: ws1.project.id,
          cardKey: firstCardKey,
        }),
      },
      contextValue: { auth: null },
    });
    expect(playSharedRes.errors).toBeUndefined();
    const parsedPlayShared = JSON.parse(String(playSharedRes.data?.mutateAuthoringSharePlay));
    expect(parsedPlayShared.status).toBe(200);
    expect(parsedPlayShared.match.sessionId).toBeTruthy();

    // Player B forks shared project
    const playerBForker = await createDesignerWorkspace("scen10-player-b", "Player B Workspace");
    const forkedOut = await playerBForker.core.manageCollectionDecksAndInvites({
      operation: "fork_shared_project",
      sourceProjectId: ws1.project.id,
      sharedCardKey: firstCardKey,
      deckName: "Player B Forked Alpha",
    });
    expect((forkedOut.structured as any).project.forkedFromProjectId).toBe(ws1.project.id);

    // 4. HTTP /api/mcp endpoint (Bearer JWT, GET discovery, POST batch + notifications + errors)
    process.env.AUTHORING_ALLOW_INSECURE_DEV_AUTH = "true";
    const fakeJwtPayload = Buffer.from(
      JSON.stringify({ sub: "scen10-architect", email: "arch@spellsource.com" })
    ).toString("base64url");
    const fakeJwt = `eyJhbGciOiJSUzI1NiJ9.${fakeJwtPayload}.sig`;

    const mcpGet = createMockRes();
    await spellsourceMcpApiHandler(
      { method: "GET", headers: { authorization: `Bearer ${fakeJwt}` } } as any,
      mcpGet.res
    );
    expect(mcpGet.getStatus()).toBe(200);
    expect(mcpGet.getJson().protocolVersions).toContain("2025-03-26");

    const mcpNotif = createMockRes();
    await spellsourceMcpApiHandler(
      {
        method: "POST",
        headers: { authorization: `Bearer ${fakeJwt}` },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      } as any,
      mcpNotif.res
    );
    expect(mcpNotif.getStatus()).toBe(202);

    const mcpBatch = createMockRes();
    await spellsourceMcpApiHandler(
      {
        method: "POST",
        headers: { authorization: `Bearer ${fakeJwt}` },
        query: { projectId: ws1.project.id },
        body: [
          { jsonrpc: "2.0", id: 1, method: "resources/templates/list" },
          { jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "spellsource://projects" } },
          { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "spellsource://decks" } },
          { jsonrpc: "2.0", id: 4, method: "unknown/method" },
          { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nonexistent_tool" } },
        ],
      } as any,
      mcpBatch.res
    );
    expect(mcpBatch.getStatus()).toBe(200);
    const batchOut = mcpBatch.getJson();
    expect(batchOut).toHaveLength(5);
    expect(batchOut[0].result.resourceTemplates.length).toBeGreaterThanOrEqual(4);
    expect(JSON.parse(batchOut[1].result.contents[0].text).projects.length).toBeGreaterThanOrEqual(2);
    expect(batchOut[3].error.code).toBe(-32601);
    expect(batchOut[4].error.code).toBe(-32602);

    // Malformed JSON -> -32700 Parse error
    const mcpBadJson = createMockRes();
    await spellsourceMcpApiHandler(
      {
        method: "POST",
        headers: { authorization: `Bearer ${fakeJwt}` },
        body: "{bad-json",
      } as any,
      mcpBadJson.res
    );
    expect(mcpBadJson.getJson().error.code).toBe(-32700);

    // 5. /api/readiness returns 200 { ok: true } when Keycloak & GraphQL succeed
    const origFetch = global.fetch;
    global.fetch = jest.fn(async () => ({ ok: true, status: 200 } as Response)) as any;
    try {
      const readyRes = createMockRes();
      await readinessHandler({ method: "GET" } as any, readyRes.res);
      expect(readyRes.getStatus()).toBe(200);
      expect(readyRes.getJson()).toEqual({ ok: true });
    } finally {
      global.fetch = origFetch;
      delete process.env.AUTHORING_ALLOW_INSECURE_DEV_AUTH;
      mockSessionState.sub = "designer-alice";
    }
  });

  test("Comprehensive MCP, RFC 6902, Analytics, Catalogue & Multimedia Renderer branch verification", async () => {
    // 1. RFC 6902 full edge cases & error guards
    const baseDoc = {
      cardsMap: {
        a: { name: "Alpha", tags: ["t1", "t2"] },
        b: { name: "Beta", tags: ["t3"] },
      },
      testsMap: {},
    };
    expect(getJsonPointerValue(baseDoc, "")).toEqual(baseDoc);
    expect(getJsonPointerValue(baseDoc, "/cards_map/a/tags/1", true)).toBe("t2");
    expect(() => getJsonPointerValue(baseDoc, "no-slash")).toThrow(/Invalid JSON Pointer/);
    expect(() => getJsonPointerValue(baseDoc, "/cardsMap/a/name/sub")).toThrow(/does not exist/);
    expect(() => getJsonPointerValue(baseDoc, "/cardsMap/a/tags/notanumber")).toThrow(/Invalid array index/);
    expect(() => getJsonPointerValue(baseDoc, "/cardsMap/a/tags/99")).toThrow(/out of bounds/);
    expect(() => getJsonPointerValue(baseDoc, "/cardsMap/missing")).toThrow(/not found/);

    const movedAndVivified = applyRfc6902Patches(
      baseDoc,
      [
        { op: "move", from: "/cards_map/a/tags/0", path: "/cards_map/b/tags/-" },
        { op: "move", from: "/cards_map/b/name", path: "/cards_map/b/name" }, // no-op self move
        { op: "add", path: "/tests_map/suite1/case1", value: "ok" },
      ],
      { normalizeProjectRoot: true, autoVivifyParents: true }
    );
    expect(movedAndVivified.cardsMap.a.tags).toEqual(["t2"]);
    expect(movedAndVivified.cardsMap.b.tags).toEqual(["t3", "t1"]);
    expect((movedAndVivified.testsMap as any).suite1.case1).toBe("ok");

    expect(applyRfc6902Patches({ x: 1 }, [{ op: "replace", path: "", value: { y: 2 } }])).toEqual({ y: 2 });
    expect(() => applyRfc6902Patches({ x: 1 }, [{ op: "remove", path: "" }])).toThrow(/Cannot remove root/);
    expect(() => applyRfc6902Patches(baseDoc, [{ op: "copy", path: "/cardsMap/c" }])).toThrow(/requires 'from'/);
    expect(() => applyRfc6902Patches(baseDoc, [{ op: "move", path: "/cardsMap/c" }])).toThrow(/requires 'from'/);
    expect(() =>
      applyRfc6902Patches(baseDoc, [{ op: "move", from: "/cardsMap/a", path: "/cardsMap/a/sub" }])
    ).toThrow(/own descendant/);
    expect(() =>
      applyRfc6902Patches(baseDoc, [{ op: "replace", path: "/cardsMap/a/missingField", value: 1 }])
    ).toThrow(/Missing target/);
    expect(() =>
      applyRfc6902Patches(baseDoc, [{ op: "add", path: "/cardsMap/missingParent/x", value: 1 }])
    ).toThrow(/Missing parent/);
    expect(() =>
      applyRfc6902Patches(baseDoc, [{ op: "add", path: "/cardsMap/a/tags/bad", value: "z" }])
    ).toThrow(/Invalid array index/);
    expect(() =>
      applyRfc6902Patches(baseDoc, [{ op: "replace", path: "/cardsMap/a/tags/5", value: "z" }])
    ).toThrow(/Invalid array index/);

    // 2. QR Encoder Versions 7..10 (BCH(18,6) Version Info + multi-block RS interleaving) & guards
    expect(() => encodeQrMatrix("")).toThrow(/non-empty/);
    expect(() => encodeQrMatrix("x".repeat(400))).toThrow(/exceeds Version 10-M/);
    const longUrl = `https://spellsource.com/game?room=550e8400-e29b-41d4-a716-446655440000&utm_source=tournament&deck=chronomancer-control-v2-extended-${"a".repeat(45)}`;
    const qrV9 = await renderQrCodePng(longUrl); // no caption -> captionHeight=0 branch
    expect(qrV9.version).toBeGreaterThanOrEqual(8);
    assertValidPngBuffer(qrV9.base64Data);

    // 3. Card PNG Renderer: WEAPON, embedded data:image/png, long title >22 chars, >5 wrapped lines, 0..255 RGB colors
    const sampleSprite = await renderProceduralSpritePng(99, ["#112233", "#ddeeff"], 32);
    const weaponPng = await renderCardFramePng(
      "weapon_runeblade_of_eternal_twilight",
      {
        cardKey: "weapon_runeblade_of_eternal_twilight",
        cardDesc: {
          name: "Runeblade of Eternal Twilight",
          type: "WEAPON",
          heroClass: "CRIMSON",
          rarity: "LEGENDARY",
          baseManaCost: 5,
          damage: 4,
          durability: 3,
          description:
            "Drain. Double Attack. Whenever your hero attacks a minion, gain 2 Armor, draw a card from your deck, deal 1 damage to all enemy minions, and restore 2 Health to all friendly characters on the board.",
          art: {
            primary: { r: 180, g: 30, b: 60, a: 255 },
            secondary: { r: 90, g: 15, b: 30, a: 255 },
          },
        },
      },
      { embeddedArtBase64Png: `data:image/png;base64,${sampleSprite.base64Data}` }
    );
    assertValidPngBuffer(weaponPng.base64Data);

    // 4. Catalogue Loader & CCG Analytics multi-rarity ASFAN + all keywords + Discover explicit/invert filters
    expect(
      matchesCardFilter(
        "card_dual",
        {
          name: "Dual Guild",
          type: "MINION",
          heroClasses: ["BLUE", "RED"],
          rarity: "EPIC",
          race: "DRAGON",
          baseManaCost: 4,
          description: "Guard. Charge. Dodge. Hidden. Toxic. Elusive. Double Attack.",
          spell: { class: "DamageSpell", value: 2 },
          collectible: true,
        },
        {
          collectibleOnly: true,
          heroClass: "RED",
          type: "MINION",
          rarity: "EPIC",
          race: "DRAGON",
          minManaCost: 3,
          maxManaCost: 5,
          keywords: ["GUARD", "ELUSIVE"],
          spellClass: "DamageSpell",
          query: "dual guild",
        }
      )
    ).toBe(true);
    expect(
      matchesCardFilter("uncoll", { collectible: false, type: "MINION" }, { collectibleOnly: true })
    ).toBe(false);
    expect(
      matchesCardFilter("cost_low", { baseManaCost: 1, type: "MINION" }, { minManaCost: 3 })
    ).toBe(false);
    expect(
      matchesCardFilter("cost_high", { baseManaCost: 7, type: "MINION" }, { maxManaCost: 5 })
    ).toBe(false);
    expect(
      matchesCardFilter("missing_kw", { description: "Guard.", type: "MINION" }, { keywords: ["TOXIC"] })
    ).toBe(false);
    expect(
      matchesCardFilter("missing_spell", { type: "MINION" }, { spellClass: "DiscoverSpell" })
    ).toBe(false);

    const catSearch = queryCatalogueCards({
      collectibleOnly: true,
      minManaCost: 2,
      maxManaCost: 4,
      query: "damage",
      spellClass: "DamageSpell",
      limit: 10,
    });
    expect(catSearch.items.length).toBeGreaterThanOrEqual(1);

    const richAnalytics = computeCcgDesignAnalytics(
      {
        c1: {
          cardKey: "c1",
          cardDesc: {
            name: "Tiny Wisp",
            type: "MINION",
            heroClass: "BLUE",
            rarity: "COMMON",
            baseManaCost: 4,
            baseAttack: 1,
            baseHp: 1, // UNDERSTATED
            description: "Hidden. Elusive.",
            collectible: true,
          },
        },
        r1: {
          cardKey: "r1",
          cardDesc: {
            name: "Overpushed Colossus",
            type: "MINION",
            heroClass: "RED",
            rarity: "RARE",
            baseManaCost: 2,
            baseAttack: 6,
            baseHp: 6, // PUSHED
            description: "Charge. Dodge. Toxic. Double Attack.",
            collectible: true,
          },
        },
        e1: {
          cardKey: "e1",
          cardDesc: {
            name: "Explicit Discover",
            type: "SPELL",
            heroClass: "GREEN",
            rarity: "EPIC",
            baseManaCost: 1,
            description: "Discover a classic card.",
            spell: {
              class: "DiscoverSpell",
              cards: ["minion_bloodfen_raptor", "minion_chillwind_yeti", "spell_fireball"],
            },
            collectible: true,
          },
        },
        l1: {
          cardKey: "l1",
          cardDesc: {
            name: "Filtered Discover & Missing Token",
            type: "MINION",
            heroClass: "GOLD",
            rarity: "LEGENDARY",
            baseManaCost: 9,
            baseAttack: 4,
            baseHp: 12,
            description: "Opener: Discover a Spell.",
            battlecry: {
              targetSelection: "NONE",
              spell: {
                class: "MetaSpell",
                spells: [
                  { class: "SummonSpell", card: "token_does_not_exist_anywhere" },
                  {
                    class: "DiscoverSpell",
                    cardFilter: {
                      class: "AndFilter",
                      heroClass: "SELF",
                      cardType: "MINION",
                      notCardId: "c1",
                      filters: [{ invert: true, cardId: "l1", cardIds: ["l1"] }],
                    },
                  },
                ],
              },
            },
            collectible: true,
          },
        },
      },
      { cycleCardKeys: ["c1", "r1", "l1"], themes: ["Dodge"] }
    );
    expect(richAnalytics.asfan.keywordAsfan.CHARGE).toBeGreaterThan(0);
    expect(richAnalytics.asfan.keywordAsfan.DODGE).toBeGreaterThan(0);
    expect(richAnalytics.asfan.keywordAsfan.HIDDEN).toBeGreaterThan(0);
    expect(richAnalytics.asfan.keywordAsfan.TOXIC).toBeGreaterThan(0);
    expect(richAnalytics.asfan.keywordAsfan.ELUSIVE).toBeGreaterThan(0);
    expect(richAnalytics.asfan.keywordAsfan.WINDFURY).toBeGreaterThan(0);
    expect(richAnalytics.cycleSymmetry[0].symmetric).toBe(false);
    expect(richAnalytics.team5Audit.statBudgetBenchmarks.map((b) => b.verdict)).toEqual(
      expect.arrayContaining(["UNDERSTATED", "PUSHED"])
    );
    expect(richAnalytics.team5Audit.discoverAndTokenPools.unresolvedTokenRefs).toHaveLength(1);

    // 5. MCP Server all remaining tool dispatches, error paths, auto-project creation & Stdio CLI
    expect(() => new SpellsourceMcpServer({ userSub: "" })).toThrow(/requires an authenticated userSub/);
    const autoMcp = new SpellsourceMcpServer({
      userSub: "auto-mcp-designer",
      gqlClient: new AuthoringGraphQLDataClient(
        { userSub: "auto-mcp-designer", accessToken: "" },
        { fetchImpl: offlineFetch }
      ),
    });
    expect(autoMcp.isInitialized()).toBe(false);
    const initLegacy = (await autoMcp.handlePayload({
      jsonrpc: "2.0",
      id: 10,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    })) as any;
    expect(initLegacy.result.protocolVersion).toBe("2024-11-05");
    expect(autoMcp.isInitialized()).toBe(true);

    // Invalid JSON-RPC shapes
    expect(((await autoMcp.handlePayload([])) as any).error.code).toBe(-32600);
    expect(((await autoMcp.handlePayload("not-an-obj")) as any).error.code).toBe(-32600);
    expect(((await autoMcp.handlePayload({ jsonrpc: "1.0", id: 1, method: "" })) as any).error.code).toBe(-32600);
    expect(await autoMcp.handlePayload([{ jsonrpc: "2.0", method: "notifications/cancelled" }])).toBeNull();

    // Auto-creates workspace on first tools/call and exercises every tool descriptor through MCP!
    const callTool = async (name: string, args: Record<string, unknown>) =>
      ((await autoMcp.handlePayload({
        jsonrpc: "2.0",
        id: name,
        method: "tools/call",
        params: { name, arguments: args },
      })) as any).result;

    const inspectRes = await callTool("inspect_project_and_catalogue", {
      renderCardKeys: ["minion_mcp_authoring_workspace"],
    });
    expect(inspectRes.isError).toBe(false);

    const cardKey = inspectRes.structuredContent.matchingProjectCards[0].cardKey;
    expect((await callTool("patch_project_state", {
      summary: "Buff via MCP",
      patches: [{ op: "replace", path: `/cards_map/${cardKey}/cardDesc/baseHp`, value: 7 }],
    })).isError).toBe(false);

    expect((await callTool("edit_aseprite_asset", {
      cardKey,
      operation: "art_ase_apply_ops",
      opArguments: { width: 16, height: 16 },
    })).isError).toBe(false);

    expect((await callTool("build_spell_vfx", {
      cardKey,
      hierarchySpecOverride: {
        schemaVersion: "1.0",
        effectCategory: "SpellVfx",
        inlineTextures: [],
        root: { name: "override_root" },
      },
    })).isError).toBe(false);

    expect((await callTool("author_art_and_vfx", {
      mode: "aseprite_edit",
      cardKey,
    })).isError).toBe(false);

    expect((await callTool("author_art_and_vfx", {
      mode: "vfx_hierarchy",
      cardKey,
      hierarchySpecOverride: {
        schemaVersion: "1.0",
        effectCategory: "OngoingStatus",
        inlineTextures: [],
        root: { name: "aura_root" },
      },
    })).isError).toBe(false);

    expect((await callTool("validate_and_test_cards", { fuzzGames: 2 })).isError).toBe(false);
    expect((await callTool("execute_sandbox_check", { fuzzGames: 2 })).isError).toBe(false);
    expect((await callTool("manage_game_session", { operation: "list_snapshots" })).isError).toBe(false);

    // Tool execution error returns isError: true
    const errCall = await callTool("manage_game_session", { operation: "play_action" });
    expect(errCall.isError).toBe(true);

    // Read full project resource & verify missing resource errors
    const autoProjects = await callTool("manage_collection_decks_and_invites", {
      operation: "list_saved_content",
    });
    const autoProjId = autoProjects.structuredContent.projects[0].id;
    const projRes = (await autoMcp.handlePayload({
      jsonrpc: "2.0",
      id: 99,
      method: "resources/read",
      params: { uri: `spellsource://projects/${autoProjId}` },
    })) as any;
    expect(JSON.parse(projRes.result.contents[0].text).id).toBe(autoProjId);

    for (const badUri of [
      "",
      "spellsource://unknown/thing",
      "spellsource://projects/nonexistent-id",
      `spellsource://projects/${autoProjId}/cards/missing.json`,
    ]) {
      const badRes = (await autoMcp.handlePayload({
        jsonrpc: "2.0",
        id: 100,
        method: "resources/read",
        params: { uri: badUri },
      })) as any;
      expect(badRes.error.code).toBe(-32602);
    }

    // Stdio CLI helper + error rejection
    const cliIn = new PassThrough();
    const cliOut = new PassThrough();
    const cliTransport = startSpellsourceMcpStdioCli({
      userSub: "cli-user",
      input: cliIn,
      output: cliOut,
    });
    cliIn.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`);
    await cliTransport.close();

    const errStdio = createInMemoryMcpStdioClient(autoMcp);
    await expect(errStdio.request("no/such/method")).rejects.toThrow(/MCP Error/);
    await errStdio.close();

    // 6. /api/mcp HTTP auth & method branches (session cookie, dev header, non-JWT bearer, 401, 405, object 202)
    mockSessionState.sub = "cookie-session-user";
    const cookieGet = createMockRes();
    await spellsourceMcpApiHandler({ method: "GET", headers: {} } as any, cookieGet.res);
    expect(cookieGet.getStatus()).toBe(200);

    const put405 = createMockRes();
    await spellsourceMcpApiHandler({ method: "PUT", headers: {} } as any, put405.res);
    expect(put405.getStatus()).toBe(405);

    process.env.AUTHORING_ALLOW_INSECURE_DEV_AUTH = "true";
    const objNotif = createMockRes();
    await spellsourceMcpApiHandler(
      {
        method: "POST",
        headers: { authorization: "Bearer opaque-dev-token-123" },
        body: { jsonrpc: "2.0", method: "notifications/initialized" },
      } as any,
      objNotif.res
    );
    expect(objNotif.getStatus()).toBe(202);

    mockSessionState.sub = undefined;
    const devAnonGet = createMockRes();
    await spellsourceMcpApiHandler(
      { method: "GET", headers: { "x-spellsource-dev-user": "custom-dev-user" } } as any,
      devAnonGet.res
    );
    expect(devAnonGet.getStatus()).toBe(200);

    process.env.AUTHORING_REQUIRE_GRAPHQL = "true";
    try {
      const unauth401 = createMockRes();
      await spellsourceMcpApiHandler({ method: "GET", headers: {} } as any, unauth401.res);
      expect(unauth401.getStatus()).toBe(401);
    } finally {
      delete process.env.AUTHORING_REQUIRE_GRAPHQL;
      delete process.env.AUTHORING_ALLOW_INSECURE_DEV_AUTH;
      mockSessionState.sub = "designer-alice";
    }

    // 7. Additional branch coverage across renderers, analytics, tool-core, MCP server/stdio, and /api/mcp
    // Minimal card & fallback hero/weapon/board rendering branches
    const minCardPng = await renderCardFramePng("card_minimal", {
      cardKey: "card_minimal",
      cardDesc: { heroClass: "UNKNOWN_CLASS", rarity: "MYTHIC" },
    });
    assertValidPngBuffer(minCardPng.base64Data);

    const heroMaxHpPng = await renderCardFramePng("hero_maxhp", {
      cardKey: "hero_maxhp",
      cardDesc: { name: "Medium Hero Title!", type: "HERO", attributes: { MAX_HP: 40 }, description: "Short rule." },
    });
    assertValidPngBuffer(heroMaxHpPng.base64Data);

    const weaponFallbackPng = await renderCardFramePng("weapon_fallback", {
      cardKey: "weapon_fallback",
      cardDesc: { name: "Fallback Blade", type: "WEAPON", baseAttack: 3, baseHp: 2 },
    });
    assertValidPngBuffer(weaponFallbackPng.base64Data);

    const emptyVfxPng = await renderVfxPreviewPng(
      "vfx_empty_palette",
      {
        schemaVersion: "1.0",
        effectCategory: "SpellVfx",
        inlineTextures: [{ name: "tex", base64Png: sampleSprite.base64Data, gridCols: 1, gridRows: 1, pixelsPerUnit: 50 }],
        root: { name: "root" },
      },
      []
    );
    assertValidPngBuffer(emptyVfxPng.base64Data);

    const emptyBoardPng = await renderBoardDiagramPng({});
    assertValidPngBuffer(emptyBoardPng.base64Data);

    // Analytics auto-cycle, minimal card, single trigger+aura+battlecry+deathrattle NWO branches
    const autoCycleAnalytics = computeCcgDesignAnalytics(
      {
        m_min: { cardKey: "m_min", cardDesc: { description: "   $$$   " } },
        m_blue: {
          cardKey: "m_blue",
          cardDesc: {
            heroClass: "BLUE",
            rarity: "COMMON",
            type: "MINION",
            baseManaCost: 2,
            baseAttack: 2,
            baseHp: 3,
            trigger: { eventTrigger: { class: "TurnEndTrigger" }, spell: { class: "DrawCardSpell", value: 1 } },
            aura: { class: "AttributeAura", attribute: "AURA_TAUNT", target: "SELF" },
            battlecry: { targetSelection: "NONE", spell: { class: "MetaSpell", spells: [{ class: "MetaSpell", spells: [{ class: "DrawCardSpell", value: 1 }] }] } },
            deathrattle: { class: "DrawCardSpell", value: 1 },
            description: "Deal 1 damage to each other minion except Mechs.",
          },
        },
        m_red: {
          cardKey: "m_red",
          cardDesc: { heroClass: "RED", rarity: "RARE", type: "MINION", baseManaCost: 8, baseAttack: 8, baseHp: 8 },
        },
        m_green: {
          cardKey: "m_green",
          cardDesc: { heroClass: "GREEN", rarity: "COMMON", type: "MINION", baseManaCost: 2, baseAttack: 2, baseHp: 3 },
        },
      },
      { themes: ["", "Guard"] }
    );
    expect(autoCycleAnalytics.cycleSymmetry.length).toBe(1);
    expect(autoCycleAnalytics.nwoCommonComplexity.passed).toBe(false);

    // Tool-core remaining branches: badge assignment, batchTransformmana/attack/setFields, conflicts, query_graphql, steering damage/remove/force/end_turn/shared_match
    const edgeWs = await createDesignerWorkspace("edge-designer", "Edge Coverage Studio");
    const badgeAlloc = await edgeWs.gqlClient.appendArtSeries(edgeWs.thread.id, [
      {
        sha256: "e".repeat(64),
        artUrl: `/art/${"e".repeat(64)}.png`,
        width: 64,
        height: 64,
        prompt: "test sprite",
        seed: 11,
        modelUri: "pixel-canvas-editor",
        createdAt: new Date().toISOString(),
      },
    ]);
    await edgeWs.core.ctx.onGenerationContextUpdated(badgeAlloc.nextContext);

    const upWithBadge = await edgeWs.core.upsertCards({
      summary: "Upsert with badge A1 and testsMap",
      cards: [{ cardKey: "minion_badged", assignBadgeOrArtHash: "A1" }],
      encounterSpec: null,
      testsMap: {},
    });
    expect((upWithBadge.structured as any).status).toBe("COMMITTED");

    await edgeWs.core.patchProjectState({
      summary: "Batch adjust mana, attack, and setFields",
      batchTransform: {
        setFields: { race: "MECH" },
        adjustManaCost: 1,
        adjustAttack: 2,
      },
    });

    // Conflict branches on upsertCards & patchProjectState
    const conflictCore = new SpellsourceToolCore({
      ...edgeWs.core.ctx,
      gqlClient: {
        ...edgeWs.gqlClient,
        commitProjectPatch: async () => ({
          ok: false as const,
          conflict: {
            kind: "REVISION_CONFLICT" as const,
            projectId: edgeWs.project.id,
            expectedBaseRevisionId: "old",
            actualHeadRevisionId: "new",
            conflicts: [],
          },
        }),
      } as any,
    });
    expect(((await conflictCore.upsertCards({ summary: "c", cards: [{ cardKey: "x" }] })).structured as any).status).toBe("CONFLICT");
    expect(((await conflictCore.patchProjectState({ summary: "c", patches: [] })).structured as any).status).toBe("CONFLICT");

    // Live match steering: REMOVE_OR_DAMAGE_ENTITY, FORCE_ACTION_INDEX, END_TURN, inspect_state null, start_shared_match
    const noMatchInspect = await edgeWs.core.manageGameSession({
      operation: "inspect_state",
      sessionId: "nonexistent-session",
    });
    expect((noMatchInspect.structured as any).matchState).toBeNull();

    const mStart = await edgeWs.core.manageGameSession({
      operation: "start_match",
      mode: "BOT",
      includeBoardDiagram: false,
      scenario: { ...emptyPosition, player0: { ...emptyPosition.player0, boardCardIds: ["minion_badged"] } },
    });
    const mSid = (mStart.structured as any).session.id;
    const mSec = (mStart.structured as any).session.playerSecret;
    const st1 = await edgeWs.core.manageGameSession({ operation: "inspect_state", sessionId: mSid });
    const minionEnt = ((st1.structured as any).matchState.gameState.entities as any[]).find(
      (e) => e.location?.zone === "BATTLEFIELD"
    );
    await edgeWs.core.manageGameSession({
      operation: "steer_match",
      sessionId: mSid,
      steerAction: "REMOVE_OR_DAMAGE_ENTITY",
      steerPayload: { entityId: minionEnt.id, damage: 1 },
    });
    await edgeWs.core.manageGameSession({
      operation: "steer_match",
      sessionId: mSid,
      steerAction: "REMOVE_OR_DAMAGE_ENTITY",
      steerPayload: { entityId: minionEnt.id, remove: true },
    });
    await edgeWs.core.manageGameSession({
      operation: "steer_match",
      sessionId: mSid,
      steerAction: "FORCE_ACTION_INDEX",
      steerPayload: { actionIndex: 0 },
    });
    // Play END_TURN action
    const endTurnAction = ((st1.structured as any).matchState.actions.all as any[]).find(
      (a) => a.actionType === "END_TURN"
    );
    await edgeWs.core.manageGameSession({
      operation: "play_action",
      sessionId: mSid,
      playerSecret: mSec,
      actionIndex: endTurnAction.action,
      includeBoardDiagram: false,
    });

    await edgeWs.core.manageCollectionDecksAndInvites({
      operation: "set_project_sharing",
      isShared: true,
      sharedCardKey: "minion_badged",
    });
    const sharedStarted = await edgeWs.core.manageGameSession({
      operation: "start_shared_match",
      cardKey: "minion_badged",
    });
    expect((sharedStarted.structured as any).matchState.sessionId).toBeTruthy();

    // query_graphql (mocked online GraphQL client) + introspection guard + missing param guards
    const mockOnlineGql = new AuthoringGraphQLDataClient(
      { userSub: "gql-tester", accessToken: "jwt" },
      {
        fetchImpl: (async () => ({
          ok: true,
          status: 200,
          json: async () => ({ data: { currentUserId: "gql-tester" } }),
        })) as any,
      }
    );
    const onlineCore = new SpellsourceToolCore({ ...edgeWs.core.ctx, gqlClient: mockOnlineGql });
    const gqlQueryOut = await onlineCore.manageCollectionDecksAndInvites({
      operation: "query_graphql",
      graphqlQuery: "query WhoAmI { currentUserId }",
    });
    expect((gqlQueryOut.structured as any).data.currentUserId).toBe("gql-tester");
    await expect(
      onlineCore.manageCollectionDecksAndInvites({
        operation: "query_graphql",
        graphqlQuery: "{ __schema { types { name } } }",
      })
    ).rejects.toThrow(/introspection/);
    await expect(
      onlineCore.manageCollectionDecksAndInvites({ operation: "query_graphql" })
    ).rejects.toThrow(/graphqlQuery is required/);
    await expect(
      edgeWs.core.manageCollectionDecksAndInvites({ operation: "update_deck" })
    ).rejects.toThrow(/deckId is required/);
    await expect(
      edgeWs.core.manageCollectionDecksAndInvites({ operation: "duplicate_deck" })
    ).rejects.toThrow(/deckId is required/);
    await expect(
      edgeWs.core.manageCollectionDecksAndInvites({ operation: "delete_deck" })
    ).rejects.toThrow(/deckId is required/);
    await expect(
      edgeWs.core.manageCollectionDecksAndInvites({ operation: "inspect_invite" })
    ).rejects.toThrow(/inviteId is required/);
    await expect(
      edgeWs.core.manageCollectionDecksAndInvites({ operation: "accept_invite" })
    ).rejects.toThrow(/inviteId is required/);
    await expect(
      edgeWs.core.manageCollectionDecksAndInvites({ operation: "fork_shared_project" })
    ).rejects.toThrow(/sourceProjectId is required/);
    await expect(
      edgeWs.core.manageGameSession({ operation: "start_constructed_bot_match" })
    ).rejects.toThrow(/deckId is required/);
    await expect(
      edgeWs.core.manageGameSession({ operation: "submit_rogue_treasure" })
    ).rejects.toThrow(/cardKey is required/);
    await expect(
      edgeWs.core.manageGameSession({ operation: "start_shared_match" })
    ).rejects.toThrow(/cardKey is required/);

    // MCP Server & Stdio & /api/mcp remaining branches
    const defaultServer = new SpellsourceMcpServer({ userSub: "scen10-architect" });
    const initFallback = (await defaultServer.handlePayload({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    })) as any;
    expect(initFallback.result.protocolVersion).toBe("2025-03-26");
    const initNoVer = (await defaultServer.handlePayload({
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
    })) as any;
    expect(initNoVer.result.protocolVersion).toBe("2025-03-26");

    // Notification to unknown method swallows error per JSON-RPC 2.0 spec
    expect(await defaultServer.handlePayload({ jsonrpc: "2.0", method: "unknown/notif" })).toBeNull();
    // tools/call missing name -> -32602
    expect(
      ((await defaultServer.handlePayload({ jsonrpc: "2.0", id: 3, method: "tools/call", params: {} })) as any)
        .error.code
    ).toBe(-32602);
    // tools/call with explicit projectId + threadId inside arguments
    const explicitCall = (await defaultServer.handlePayload({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "inspect_project_and_catalogue",
        arguments: { projectId: edgeWs.project.id, threadId: edgeWs.thread.id, includeAnalytics: false },
      },
    })) as any;
    // Different user cannot access edge-designer's project -> tool returns isError: true
    expect(explicitCall.result.isError).toBe(true);

    // Internal -32603 error when listProjects throws unexpectedly
    const brokenServer = new SpellsourceMcpServer({
      userSub: "broken",
      gqlClient: {
        listProjects: async () => {
          throw new Error("DB fatal crash");
        },
      } as any,
    });
    expect(
      ((await brokenServer.handlePayload({ jsonrpc: "2.0", id: 5, method: "resources/list" })) as any).error.code
    ).toBe(-32603);

    // Stdio string encoding, write-after-close, notify with params, default CLI constructor
    const strIn = new PassThrough();
    strIn.setEncoding("utf8");
    const strOut = new PassThrough();
    strOut.setEncoding("utf8");
    const defaultCli = startSpellsourceMcpStdioCli({ input: strIn, output: strOut });
    strIn.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`);
    await defaultCli.close();
    strIn.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}\n`); // ignored after close

    const defaultStdinCli = startSpellsourceMcpStdioCli();
    await defaultStdinCli.close();

    const notifyClient = createInMemoryMcpStdioClient(defaultServer);
    notifyClient.notify("notifications/cancelled", { requestId: 99 });
    await notifyClient.close();

    // /api/mcp malformed JWT payload + array query/header branches
    process.env.AUTHORING_ALLOW_INSECURE_DEV_AUTH = "true";
    mockSessionState.sub = "session-fallback-after-bad-jwt";
    mockSessionState.accessToken = "session-tok";
    mockSessionState.email = "";
    const badJwtGet = createMockRes();
    await spellsourceMcpApiHandler(
      {
        method: "POST",
        headers: { authorization: "Bearer eyJ.!!!not-valid-json!!!.sig" },
        query: { projectId: [edgeWs.project.id] },
        body: { jsonrpc: "2.0", id: 1, method: "ping" },
      } as any,
      badJwtGet.res
    );
    expect(badJwtGet.getStatus()).toBe(200);

    mockSessionState.sub = undefined;
    const arrDevGet = createMockRes();
    await spellsourceMcpApiHandler(
      {
        method: "GET",
        headers: { "x-spellsource-dev-user": ["array-dev-user"] },
      } as any,
      arrDevGet.res
    );
    expect(arrDevGet.getStatus()).toBe(200);

    const emptyDevGet = createMockRes();
    await spellsourceMcpApiHandler({ method: "GET", headers: {} } as any, emptyDevGet.res);
    expect(emptyDevGet.getStatus()).toBe(200);
    delete process.env.AUTHORING_ALLOW_INSECURE_DEV_AUTH;
    mockSessionState.sub = "designer-alice";

    // 8. Exercise remaining tool-core defaults (JAVA test, GROOVY customSpell, friend invite, default args, sandbox pixel op)
    const revProduced = jest.fn();
    const fullCbCore = new SpellsourceToolCore({
      ...edgeWs.core.ctx,
      onRevisionProduced: revProduced,
    });
    await fullCbCore.upsertCards({
      summary: "Update existing card",
      cards: [{ cardKey: "minion_badged", cardDesc: { name: "Updated Badged", type: "MINION", baseAttack: 2, baseHp: 3 } }],
    });
    await fullCbCore.patchProjectState({
      summary: "Remove & replace same slot",
      replaceCardSlot: {
        oldCardKey: "minion_badged",
        newCardKey: "minion_badged",
        newCardDesc: { name: "Same Slot", type: "MINION", baseAttack: 3, baseHp: 3 },
      },
      batchTransform: { filter: { heroClass: "NONEXISTENT_CLASS" }, adjustHp: 1 },
    });
    await fullCbCore.validateAndTestCards({
      groovyOrJavaTest: {
        testKey: "JavaGymTest",
        language: "JAVA",
        source: "@Test void check() { assert true; }",
        commitToProject: true,
      },
      customSpellExperiment: {
        language: "GROOVY",
        spellClassName: "GroovyPingSpell",
        spellSource: "class GroovyPingSpell extends net.demilich.metastone.game.spells.Spell { void onCast(a,b,c,d,e) {} }",
      },
    });
    await fullCbCore.editAsepriteAsset({
      cardKey: "minion_badged",
      operation: "art_ase_apply_ops",
      opArguments: { pixels: [{ x: 1, y: 1, rgba: [255, 0, 0, 255] }] },
    });
    // Sandbox fallback pixel op + mock non-PNG result fallback
    const mockPixelCore = new SpellsourceToolCore({
      ...edgeWs.core.ctx,
      sandboxClient: {
        isKubernetesMode: () => true,
        callInPodArtMcpTool: async () => ({ ok: true }),
      } as any,
    });
    await mockPixelCore.editAsepriteAsset({
      cardKey: "minion_badged",
      operation: "art_pixel_lint_rules",
      opArguments: {},
    });
    await expect(
      mockPixelCore.buildSpellVfx({ cardKey: "unknown_card_xyz" })
    ).rejects.toThrow(/Unknown project card/);
    await expect(
      mockPixelCore.buildSpellVfx({ cardKey: "minion_badged" })
    ).rejects.toThrow(/playable particle hierarchy/);
    expect(revProduced).toHaveBeenCalled();

    // Default arguments on manageGameSession, authorArtAndVfx, and friend invites
    await fullCbCore.authorArtAndVfx({ mode: "procedural_sprite", cardKey: "minion_badged" });
    const defMatch = await fullCbCore.manageGameSession({ operation: "start_match", mode: "BOT", scenario: emptyPosition });
    const defSid = (defMatch.structured as any).session.id;
    const defSec = (defMatch.structured as any).session.playerSecret;
    // Create session without playerSecret check by passing empty secret on steering/save
    await fullCbCore.manageGameSession({ operation: "steer_match" });
    await fullCbCore.manageGameSession({ operation: "save_snapshot" });
    await fullCbCore.manageGameSession({
      operation: "play_action",
      sessionId: defSid,
      playerSecret: defSec,
    });

    // Friend invite (queueId = null -> "friend" branch) + missing invite inspect + default sharing/fork args
    const friendInv = await fullCbCore.manageCollectionDecksAndInvites({
      operation: "create_match_invite_qr",
      friend: true,
      toUserId: "friend-bob",
    });
    const friendInviteId = (friendInv.structured as any).inviteId;
    const bobWs = await createDesignerWorkspace("friend-bob", "Bob Studio");
    await bobWs.core.manageCollectionDecksAndInvites({
      operation: "inspect_invite",
      inviteId: friendInviteId,
    });
    await bobWs.core.manageCollectionDecksAndInvites({
      operation: "inspect_invite",
      inviteId: "00000000-0000-0000-0000-000000000000",
    });
    await bobWs.core.manageCollectionDecksAndInvites({
      operation: "accept_invite",
      inviteId: friendInviteId,
    });
    await fullCbCore.manageCollectionDecksAndInvites({ operation: "set_project_sharing" });
    await fullCbCore.manageCollectionDecksAndInvites({
      operation: "create_match_invite_qr",
      inviteTarget: "shared_card",
    });
    await bobWs.core.manageCollectionDecksAndInvites({
      operation: "fork_shared_project",
      sourceProjectId: edgeWs.project.id,
    });

    // Server-side live game touch via user Bearer token (touch_live_game: is_in_match, touch_entity, send_game_action, send_mulligan, send_emote, concede_game)
    const touchCheck = await fullCbCore.manageGameSession({
      operation: "touch_live_game",
      touchOperation: "is_in_match",
    });
    expect((touchCheck.structured as any).touchOutcome.ok).toBe(true);
    expect(touchCheck.webglCommands).toEqual([{ action: "get_game_state" }]);

    for (const touchOperation of [
      "touch_entity",
      "send_game_action",
      "send_mulligan",
      "send_emote",
      "concede_game",
    ] as const) {
      const res = await fullCbCore.manageGameSession({
        operation: "touch_live_game",
        touchOperation,
        entityId: 1,
        actionIndex: 0,
        repliesTo: "1",
        discardedCardIndices: [0],
        emote: "WELL_PLAYED",
      });
      expect((res.structured as any).touchOutcome.ok).toBe(true);
    }
  });
});
