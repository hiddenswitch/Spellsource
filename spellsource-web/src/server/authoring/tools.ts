import { tool } from "ai";
import { assignCardArt } from "../../lib/assigned-card-art";
import { referenceEditModelUri } from "../../lib/art-prompt";
import { z } from "zod";
import type {
  ArtVariationBadgeEntry,
  AuthoringCardEntry,
  CardsMap,
  GenerationContextJson,
  ParticleHierarchySpec,
  Rfc6902PatchOp,
  TestsMap,
} from "../../lib/authoring-types";
import { validateAndNormalizeCardDesc } from "../../lib/card-consistency";
import { enqueueFlux3RedisArtJob, resolveArtRedisUrl } from "../../pages/api/art/generate";
import type { AuthoringGraphQLDataClient } from "./graphql-data-client";
import type { KubernetesAuthoringSandboxClient } from "./k8s-sandbox-client";
import type { AuthoringQuotaManager } from "./quotas";
import { resolveSingleBadge } from "./stream-buffer";

/**
 * Byte-stable system prompt for vLLM / OpenAI prefix-cache hits (zero per-request
 * timestamps or volatile pod names interpolated inside the static prefix).
 */
export const AUTHORING_SYSTEM_PROMPT = `You are the Spellsource Card, Pixel Art & Rogue Encounter Authoring Architect.
You design playable, balanced content directly in canonical net.demilich.metastone.game.cards.desc.CardDesc JSON.

CRITICAL SPELLSOURCE CARDDESC RULES:
1. Never invent duplicate schemas. Every collectible card, token, hero class ("type": "CLASS"), format ("type": "FORMAT"), Rogue passive treasure ("type": "ENCHANTMENT", attributes.EQUIPMENT = true), and Rogue reward choice ("type": "ROGUE_CHOICE") is a CardDesc.
2. Keyword-Attribute Synchronization:
   - "Opener:" -> cardDesc.battlecry = { targetSelection: "NONE"|"ANY"|..., spell: { class: "...", ... } } AND cardDesc.attributes.BATTLECRY = true.
   - "Aftermath:" -> cardDesc.deathrattle = { class: "...", ... } (UNWRAPPED SpellDesc, NEVER { spell: ... }!) AND cardDesc.attributes.DEATHRATTLES = true.
   - Guard -> TAUNT: true; Dash -> RUSH: true; Charge -> CHARGE: true; Dodge -> DIVINE_SHIELD: true; Hidden -> STEALTH: true; Drain -> LIFESTEAL: true; Toxic -> POISONOUS: true; Double Attack -> WINDFURY: true; Elusive -> UNTARGETABLE_BY_SPELLS: true.
3. Pixel Art & Variations:
   - Use generate_card_art_variations to produce batched flux3-pixel (FLUX.3 Klein Distilled @ 16 steps, CFG 1.0) variations badged A1..An, B1..Bn.
   - Use generate_card_set_art for whole sets, with a distinct visual brief per saved card and a consistent style. Its results carry cardKey and badge. To assign the set, send those mappings to upsert_cards in one call. Report unfinished cards if the worker stops.
   - When the user says "assign A2 to <card>" or "use B3", resolve the badge via upsert_cards (assignBadgeOrArtHash).
   - Use edit_aseprite_asset for localized pixel, palette, 50 PPU slice pivot, or frame-tag edits (leaving untouched pixels bit-identical).
   - Use build_spell_vfx to author 50 PPU 10 FPS stepped ParticleHierarchySpec v1.0 JSON on CardDesc.art.particleHierarchyJson.
4. Verification & Live Play:
   - Always verify drafted or modified mechanics with validate_and_test_cards in the project's isolated sandbox.
   - Use manage_game_session to launch scenarios, steer live matches, or save/fork durable snapshots.`;

export interface AuthoringToolExecutionContext {
  dimetricView?: boolean;
  styleSheetReference?: string;
  userSub: string;
  projectId: string;
  threadId: string;
  gqlClient: AuthoringGraphQLDataClient;
  sandboxClient: KubernetesAuthoringSandboxClient;
  quotaManager: AuthoringQuotaManager;
  getHeadState: () => Promise<{
    headRevisionId: string;
    cardsMap: CardsMap;
    testsMap: TestsMap;
    generationContext: GenerationContextJson;
  }>;
  onGenerationContextUpdated: (ctx: GenerationContextJson) => Promise<void>;
  onRevisionProduced?: (revisionId: string) => void;
}

function escapePointer(key: string): string {
  return key.replace(/~/g, "~0").replace(/\//g, "~1");
}

const artVariationsInput = z.object({
  brief: z
    .string()
    .describe(
      "Subject visual description (or `backticked verbatim -cv3 prompt`). Avoid body hex codes in non-palette text."
    ),
  batchSize: z.number().int().min(1).max(8).default(4),
  view: z.enum(["front-facing", "2:1 dimetric"]).default("front-facing"),
  backgroundSource: z.enum(["border", "rect", "none"]).default("border"),
  referenceBadge: z
    .string()
    .optional()
    .describe("Optional prior badge like 'A2' to derive variations from"),
});

async function generateArtSeries(ctx: AuthoringToolExecutionContext,
  { brief, batchSize, view: requestedView, backgroundSource, referenceBadge }: z.infer<typeof artVariationsInput>,
  generationContext: GenerationContextJson, cardKey?: string) {
  const view = ctx.dimetricView ? "2:1 dimetric" : requestedView;
  const lease = await ctx.quotaManager.acquireLease(ctx.userSub, "ART_JOB", batchSize, true);
  try {
    const referenceHash = (reference?: string) => {
      if (!reference?.trim()) return undefined;
      const value = reference.trim();
      if (/^[a-f0-9]{64}$/i.test(value)) return value.toLowerCase();
      const entry = generationContext.badges?.[value.toUpperCase()];
      if (!entry) throw new Error(`Unknown art reference: ${value}`);
      return entry.sha256;
    };
    const referenceArtHash = referenceHash(referenceBadge);
    const styleSheetArtHash = referenceHash(ctx.styleSheetReference);
    if (referenceArtHash) backgroundSource = "none";
    if (!resolveArtRedisUrl()) throw new Error("Art generation worker is unavailable");

    const enhanced = await ctx.sandboxClient.callInPodArtMcpTool<{
      enhancedPrompt: string;
      verbatim: boolean;
    }>({
      toolName: "art_lora_enhance_prompt",
      arguments: {
        brief,
        model: referenceArtHash ? "qwen2_1_edit_rgba" : "flux3-pixel",
        art_width: 64,
        art_height: 64,
        view,
        background_mode: backgroundSource,
      },
    });

    const baseSeed = Math.floor(Math.random() * 900_000_000) + 10_000;
    const modelUri = referenceArtHash ? referenceEditModelUri : "flux3-pixel-ep24-klein-distilled-qkv-int8-convrot.safetensors";
    const projection = view === "2:1 dimetric" ? "iso_2to1" : "orthogonal";
    const job = await enqueueFlux3RedisArtJob({
      positiveText: enhanced.enhancedPrompt,
      negativeText: "",
      seed: String(baseSeed),
      batchSize,
      backgroundSource,
      projection,
      referenceArtHash,
      styleSheetArtHash,
      modelUri,
      projectId: ctx.projectId,
      userSub: ctx.userSub,
      timeoutMs: 30 * 60_000,
    });
    if (job.status === "FAILED") throw new Error(job.error || "Art generation failed");
    const rawItems: Omit<ArtVariationBadgeEntry, "badge">[] = (job.items ?? []).map((item, idx) => ({
      ...(cardKey ? { cardKey } : {}),
      sha256: item.sha256,
      artUrl: item.url || `/art/${item.sha256}.png`,
      preview8xUrl: item.preview8xUrl,
      prompt: enhanced.enhancedPrompt,
      seed: item.seed ?? baseSeed + idx,
      modelUri,
      projection,
      backgroundSource,
      rankScore: item.rankScore,
      width: item.width,
      height: item.height,
      scale: item.scale,
      createdAt: new Date().toISOString(),
    }));
    if (!rawItems.length) throw new Error("Art worker returned no image assets");

    const { nextContext, allocated, seriesPrefix } = await ctx.gqlClient.appendArtSeries(ctx.threadId, rawItems);
    await ctx.onGenerationContextUpdated(nextContext);

    await ctx.quotaManager.recordUsage(ctx.gqlClient, {
      userSub: ctx.userSub,
      projectId: ctx.projectId,
      kind: "ART_GEN",
      modelOrQueue: modelUri,
      gpuImages: allocated.length,
    });

    return {
      kind: "data-artGrid" as const,
      seriesPrefix,
      prompt: enhanced.enhancedPrompt,
      modelUri,
      view,
      backgroundSource,
      items: allocated,
    };
  } finally {
    await lease.release();
  }
}

export function createAuthoringAgentTools(ctx: AuthoringToolExecutionContext) {
  return {
    upsert_cards: tool({
      description:
        "Create or update one or more Spellsource cards (or assign an A1..An art badge / SHA256 hash) via optimistic CAS commitProjectPatch with automatic keyword-attribute consistency validation.",
      inputSchema: z.object({
        summary: z.string().describe("Concise revision commit summary"),
        cards: z
          .array(
            z.object({
              cardKey: z
                .string()
                .describe("Logical card key, e.g. minion_beetle_knight or spell_ember_bolt"),
              cardDesc: z
                .record(z.string(), z.unknown())
                .optional()
                .describe("Canonical Spellsource CardDesc JSON object"),
              assignBadgeOrArtHash: z
                .string()
                .optional()
                .describe("Variation badge like 'A2' or 64-char SHA256 art hash to assign"),
            })
          )
          .min(1),
      }),
      execute: async ({ summary, cards }) => {
        const state = await ctx.getHeadState();
        const nextCardsMap: CardsMap = JSON.parse(JSON.stringify(state.cardsMap));
        const patches: Rfc6902PatchOp[] = [];
        const consistencyNotes: Record<string, { warnings: string[]; errors: string[] }> = {};

        for (const item of cards) {
          const existing = nextCardsMap[item.cardKey];
          const mergedRawDesc = (item.cardDesc ??
            existing?.cardDesc ?? {
              name: item.cardKey,
              type: "MINION",
              baseManaCost: 1,
              baseAttack: 1,
              baseHp: 1,
            }) as AuthoringCardEntry["cardDesc"];

          const check = validateAndNormalizeCardDesc(item.cardKey, mergedRawDesc);
          consistencyNotes[item.cardKey] = {
            warnings: check.warnings,
            errors: check.errors,
          };

          let updatedEntry: AuthoringCardEntry = {
            ...(existing ?? {}),
            cardKey: item.cardKey,
            cardDesc: check.normalizedCardDesc,
            dirtyDescriptionOnly: false,
          };

          if (item.assignBadgeOrArtHash) {
            const badge = resolveSingleBadge(item.assignBadgeOrArtHash, state.generationContext);
            updatedEntry = assignCardArt(updatedEntry, badge?.sha256 ?? item.assignBadgeOrArtHash);
          }
          nextCardsMap[item.cardKey] = updatedEntry;
          patches.push({
            op: existing ? "replace" : "add",
            path: `/cards_map/${escapePointer(item.cardKey)}`,
            value: updatedEntry,
          });
        }

        const result = await ctx.gqlClient.commitProjectPatch({
          projectId: ctx.projectId,
          expectedBaseRevisionId: state.headRevisionId,
          patches,
          proposedCardsMap: nextCardsMap,
          source: "CHAT_TOOL",
          summary,
        });

        if (!result.ok) {
          return {
            kind: "data-cardPatch" as const,
            status: "CONFLICT" as const,
            conflict: result.conflict,
            consistencyNotes,
          };
        }

        ctx.onRevisionProduced?.(result.revision.id);

        return {
          kind: "data-cardPatch" as const,
          status: "COMMITTED" as const,
          revisionId: result.revision.id,
          revisionNumber: result.revision.revisionNumber,
          summary: result.revision.summary,
          updatedCardKeys: cards.map((c) => c.cardKey),
          cardsMap: result.revision.cardsMap,
          consistencyNotes,
        };
      },
    }),

    validate_and_test_cards: tool({
      description:
        "Run CardValidation, DescBytecodeCompiler hidden-class JIT, GameStateValueBehaviour fuzz smoke games, and optional Java/Groovy JUnit 6 TestBase.runGym scripts inside the isolated project Kubernetes sandbox.",
      inputSchema: z.object({
        fuzzGames: z.number().int().min(1).max(25).optional(),
        groovyOrJavaTest: z
          .object({
            testKey: z.string(),
            language: z.enum(["GROOVY", "JAVA"]),
            source: z.string(),
          })
          .optional(),
      }),
      execute: async ({ fuzzGames, groovyOrJavaTest }) => {
        const state = await ctx.getHeadState();
        const testsMap: TestsMap = { ...(state.testsMap ?? {}) };
        if (groovyOrJavaTest) {
          testsMap[groovyOrJavaTest.testKey] = groovyOrJavaTest;
        }

        const report = await ctx.sandboxClient.validateAndTestCards({
          cardsMap: state.cardsMap,
          testsMap,
          fuzzGames: fuzzGames ?? 5,
        });

        await ctx.quotaManager.recordUsage(ctx.gqlClient, {
          userSub: ctx.userSub,
          projectId: ctx.projectId,
          kind: "SANDBOX_EXEC",
          modelOrQueue: report.sandboxBackend,
          sandboxMs: report.durationMs,
        });

        return {
          kind: "data-testReport" as const,
          revisionId: state.headRevisionId,
          report,
        };
      },
    }),

    generate_card_art_variations: tool({
      description:
        "Generate pixel-art variations or edit an existing sprite by supplying its reference badge. Returns badged cells (A1..An, B1..Bn). Backticked briefs bypass -cv3 rewriting verbatim.",
      inputSchema: artVariationsInput,
      execute: async (input) => generateArtSeries(ctx, input, (await ctx.getHeadState()).generationContext),
    }),

    generate_card_set_art: tool({
      description: "Create one gallery sprite per saved card using a separate visual brief for each. Reuse existing set proposals on retries. Pass regenerate to request fresh art.",
      inputSchema: z.object({
        cards: z.array(z.object({ cardKey: z.string().min(1), brief: z.string().trim().min(1).optional() })).min(1),
        view: z.enum(["front-facing", "2:1 dimetric"]).default("front-facing"),
        regenerate: z.boolean().default(false),
      }),
      execute: async ({ cards, view, regenerate }, { abortSignal }) => {
        const { cardsMap, generationContext } = await ctx.getHeadState();
        const keys = new Set<string>();
        for (const { cardKey } of cards) {
          if (!Object.prototype.hasOwnProperty.call(cardsMap, cardKey)) throw new Error(`Unknown project card: ${cardKey}`);
          if (keys.has(cardKey)) throw new Error(`Duplicate card: ${cardKey}`);
          keys.add(cardKey);
        }
        const existing = new Map<string, ArtVariationBadgeEntry>();
        for (const badge of Object.values(generationContext.badges ?? {})) {
          if (badge.cardKey && (!existing.has(badge.cardKey) || existing.get(badge.cardKey)!.createdAt < badge.createdAt))
            existing.set(badge.cardKey, badge);
        }
        const items: ArtVariationBadgeEntry[] = [];
        for (const [index, { cardKey, brief }] of cards.entries()) {
          const prior = existing.get(cardKey);
          if (!regenerate && prior) {
            items.push(prior);
            continue;
          }
          try {
            abortSignal?.throwIfAborted();
            const result = await generateArtSeries(ctx, {
              brief: brief ?? (cardsMap[cardKey].cardDesc.name || cardKey),
              batchSize: 1, view, backgroundSource: "border",
            }, generationContext, cardKey);
            items.push(...result.items);
          } catch (error) {
            return { items, remainingCardKeys: cards.slice(index).map(card => card.cardKey),
              error: error instanceof Error ? error.message : String(error) };
          }
        }
        return { items, remainingCardKeys: [] };
      },
    }),

    edit_aseprite_asset: tool({
      description:
        "Invoke binary-free in-pod spellsource_art_mcp (art_ase_* / art_pixel_*) to inspect, apply localized pixel/layer/50-PPU-slice-pivot edits, palettize faction ramps, or lint Spellsource style rules on an .aseprite asset.",
      inputSchema: z.object({
        cardKey: z.string(),
        operation: z.enum([
          "art_ase_inspect",
          "art_ase_apply_ops",
          "art_ase_export_unity_sheet",
          "art_pixel_snap_and_fix",
          "art_pixel_palettize",
          "art_pixel_lint_rules",
        ]),
        opArguments: z.record(z.string(), z.unknown()),
      }),
      execute: async ({ cardKey, operation, opArguments }) => {
        const result = await ctx.sandboxClient.callInPodArtMcpTool({
          toolName: operation,
          arguments: {
            card_key: cardKey,
            ...opArguments,
          },
        });
        return {
          kind: "data-asepriteOp" as const,
          cardKey,
          operation,
          result,
        };
      },
    }),

    build_spell_vfx: tool({
      description:
        "Build a 50 PPU, 10 FPS stepped Spellsource.Battlefield.ParticleHierarchySpec (v1.0) via art_vfx_build_spell_hierarchy, attach it to CardDesc.art.particleHierarchyJson, and emit a Unity WebGL preview command.",
      inputSchema: z.object({
        cardKey: z.string(),
        animationCardKey: z.string().optional().describe("Use the editable animation saved on this project card as the effect sprite sheet."),
        effectCategory: z
          .enum(["PROJECTILE", "AOE_NOVA", "BUFF_AURA", "BEAM", "IMPACT"])
          .default("PROJECTILE"),
        durationSeconds: z.number().min(0.2).max(5.0).default(0.8),
        colorStopsHex: z.array(z.string()).min(1).max(6).default(["#fff3b0", "#e09f3e", "#9e2a2b"]),
      }),
      execute: async ({ cardKey, animationCardKey, effectCategory, durationSeconds, colorStopsHex }) => {
        const state = await ctx.getHeadState();
        const entry = state.cardsMap[cardKey];
        if (!entry) throw new Error(`Unknown project card: ${cardKey}`);
        const source = animationCardKey ? state.cardsMap[animationCardKey]?.asepriteBase64 : undefined;
        if (animationCardKey && !source) throw new Error(`No saved Aseprite animation on ${animationCardKey}`);
        const vfxOut = await ctx.sandboxClient.callInPodArtMcpTool<{
          embeddedAsepriteCount?: number;
          particleHierarchySpec: ParticleHierarchySpec;
          particleHierarchyJson: string;
        }>({
          toolName: "art_vfx_build_spell_hierarchy",
          arguments: {
            effect_category: effectCategory,
            duration_seconds: durationSeconds,
            name: cardKey,
            palette_hexes: colorStopsHex,
            ...(source ? { sprites: [{ name: animationCardKey, aseprite_base64: source }] } : {}),
          },
        });

        if (!vfxOut.particleHierarchySpec?.root || !vfxOut.particleHierarchyJson) {
          throw new Error("The art sandbox did not return a playable particle hierarchy.");
        }
        if (source && vfxOut.embeddedAsepriteCount !== 1) {
          throw new Error("The art sandbox did not compile the selected animation.");
        }
        const nextMap: CardsMap = JSON.parse(JSON.stringify(state.cardsMap));
        nextMap[cardKey].cardDesc.art = {
          ...(nextMap[cardKey].cardDesc.art ?? {}),
          particleHierarchyJson: vfxOut.particleHierarchyJson,
        };
        const commitRes = await ctx.gqlClient.commitProjectPatch({
          projectId: ctx.projectId,
          expectedBaseRevisionId: state.headRevisionId,
          patches: [
            {
              op: "replace",
              path: `/cards_map/${escapePointer(cardKey)}`,
              value: nextMap[cardKey],
            },
          ],
          proposedCardsMap: nextMap,
          source: "CHAT_TOOL",
          summary: `Attached ${effectCategory} ParticleHierarchySpec VFX to ${cardKey}`,
        });
        if (!commitRes.ok) return { kind: "data-cardPatch" as const, status: "CONFLICT" as const, conflict: commitRes.conflict };
        ctx.onRevisionProduced?.(commitRes.revision.id);

        return {
          kind: "data-webglCommand" as const,
          cardKey,
          webglCommand: {
            command: "set_authoring_mode",
            mode: "vfx_preview",
            particleHierarchyJson: vfxOut.particleHierarchyJson,
          },
          particleHierarchySpec: vfxOut.particleHierarchySpec,
        };
      },
    }),

    manage_game_session: tool({
      description:
        "Start a live authoring match (or reopen/fork a snapshot under PINNED, FAST_FORWARD, or TRANSPLANT compatibility), steer an active match (inject cards, set mana/HP, pause/step bot), or save a durable snapshot.",
      inputSchema: z.object({
        operation: z.enum(["start_match", "steer_match", "save_snapshot"]),
        mode: z.enum(["BOT", "HOTSEAT_STEERED", "ROGUE_ENCOUNTER"]).optional(),
        fromSnapshotId: z.string().optional(),
        compatibilityMode: z.enum(["PINNED", "FAST_FORWARD", "TRANSPLANT"]).optional(),
        scenario: z.record(z.string(), z.unknown()).optional(),
        sessionId: z.string().optional(),
        steerAction: z
          .enum([
            "DRAW_OR_INJECT_CARD",
            "SET_PLAYER_RESOURCES",
            "SET_OPPONENT_MODE",
            "ADVANCE_BOT_STEP",
          ])
          .optional(),
        steerPayload: z.record(z.string(), z.unknown()).optional(),
        snapshotLabel: z.string().optional(),
      }),
      execute: async (args) => {
        const state = await ctx.getHeadState();

        if (args.operation === "start_match") {
          const session = await ctx.gqlClient.startAuthoringMatch({
            projectId: ctx.projectId,
            revisionId: state.headRevisionId,
            mode: args.mode ?? "BOT",
            scenario: args.scenario,
            fromSnapshotId: args.fromSnapshotId,
            compatibilityMode: args.compatibilityMode,
          });
          return {
            kind: "data-liveSession" as const,
            operation: "start_match" as const,
            session,
            webglCommand: {
              command: "connect_authoring_match",
              playerKey: session.playerKey,
              playerSecret: session.playerSecret,
            },
          };
        }

        if (args.operation === "steer_match") {
          const outcome = await ctx.gqlClient.steerAuthoringMatch({
            sessionId: args.sessionId ?? "active",
            action: args.steerAction ?? "DRAW_OR_INJECT_CARD",
            payload: args.steerPayload ?? {},
          });
          return {
            kind: "data-liveSession" as const,
            operation: "steer_match" as const,
            outcome,
          };
        }

        const snapshot = await ctx.gqlClient.saveAuthoringSnapshot({
          projectId: ctx.projectId,
          pinnedRevisionId: state.headRevisionId,
          sessionId: args.sessionId,
          label: args.snapshotLabel ?? `Snapshot @ Rev ${state.headRevisionId.slice(0, 8)}`,
          cardsManifestJson: state.cardsMap,
        });
        return {
          kind: "data-snapshotSaved" as const,
          operation: "save_snapshot" as const,
          snapshot,
        };
      },
    }),
  };
}
