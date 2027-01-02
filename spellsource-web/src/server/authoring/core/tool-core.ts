import {battlefieldStudyInput, resolveBattlefieldStudy} from "./battlefield-study";
import {mergeActorEvents} from "../actor-events";
import {validateVfxJson} from "../vfx-save";
import { summarizeLuauValidation } from "../../../lib/luau-validation";
import { celDurationMs } from "../../../lib/vfx-time";
import {vfxCritique} from "../../../lib/vfx-critique";
import {opponentDecks} from "../../../lib/opponent-decks";
import { gameSessionDescription, matchScenario, matchStart } from "./match-setup";
import { assignClassIds } from "./class-ids";
import {generatedArtBytes, resolveProjectArt} from "../project-art";
import { comfyCatalogue, WORKSHOP_ART_TIMEOUT_MS } from "../../comfy-client";
import { finishParticle, particleGuide, particleProof, type ParticleCandidate } from "../../particle-art";
import { comfyReference, generatedArtTarget, inspectComfy, inspectComfyDescription, inspectComfyInputSchema, prepareComfyRun, runComfyDescription, runComfyGraph, runComfyInputSchema } from "../comfy-tools";
import { parseEditorAction } from "../../../lib/besprited-operations";
import {
  type GroundedReferenceItem,
  retrieveGroundedReferences,
  searchReferenceArtDescription,
  searchReferenceArtInputSchema,
} from "../reference-art-grounding";
import {
  applyImportLayerToAsepriteDocument,
  BESPRITED_LUA_MAX_PARAM_BYTES,
  type BespritedLayerPreset,
  type BespritedSandboxMcpToolName,
  buildAsepriteFromPngBytes,
  buildBespritedImportLayerLuaPayload,
  buildBlankLayeredAsepriteBytes,
  callSandboxBespritedMcp,
  connectAndSealSandboxBespritedWidget,
  isBespritedSandboxMcpTool,
  readSandboxAsepriteBytes,
  toSandboxWorkspaceAsepritePath,
} from "../sandbox-besprited-client";
import {
  type BespritedStrokeDiffVisuals,
  buildStrokeDiffVisuals,
  buildZoomedMagentaDiffPng,
  buildZoomedSpritePng,
  humanizeArtifactTitle,
  recordBespritedArtifactVersion,
  simulatePreviewPatchCompositeRgba,
} from "../besprited-diff-webp";
import { queryEngineSource } from "../engine-source";
import {workspaceGradleDescription, workspaceGradleInput} from "../workspace-gradle";
import {battlefieldInput, prepareBattlefield, readBoardGuide, saveBoard} from "../battlefield-layout";
import {workspacePythonCode, workspacePythonDescription, workspacePythonInput} from "../workspace-python";
import {
  compileCardLayoutJson,
  compileStatusCompanion,
  prepareVfxHierarchy,
  luauVfxScriptInputSchema,
} from "../luau-vfx-compiler";
import {
  readArtifactDescription, searchArtifactDescription, readWorkshopArtifact, searchWorkshopArtifacts, materializeWorkshopArtifact,
  readWorkshopArtifactInputSchema, searchWorkshopArtifactsInputSchema,
} from "../workshop-artifact-tools";
import { uploadUrl, uploadedFile } from "../../../lib/authoring-uploads";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { resolveSpellsourceSkillsDir } from "../../mastra/skills-catalog";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import {
  buildUnityInlineSpriteSheetMetadata,
  compositeFrameToRgba,
  createBlankAsepriteDocument,
  packFramesToSpriteSheetRgba,
  readAsepriteDocument,
  setDocumentFootPivot,
  writeAsepriteDocument,
} from "../../../lib/aseprite-codec";
import { pixelAdapter } from "../../../lib/comfy-graph";
import { artModelUri } from "../../../lib/art-prompt";
import type {ArtworkChange, ArtworkDestination} from "../artwork-consent";
import {
  parseWorkspaceArtPath,
  prepareAssignedArt,
  privateArtBytes,
  readWorkspaceArtBytes,
  readWorkspaceImagePngBytes,
  storePrivateArt,
} from "../art-proposals";
import { assignCardArt, cardSpriteSlots, type CardSpriteSlot, contentAddressedArtHash, latestCardArtProposals, playableCardArt } from "../../../lib/assigned-card-art";
import type {
  ArtVariationBadgeEntry,
  AuthoringCardDesc,
  AuthoringCardEntry,
  AuthoringCardScriptModule,
  CardsMap,
  GenerationContextJson,
  ParticleHierarchySpec,
  ProjectScope,
  Rfc6902PatchOp,
  RogueEncounterSpec,
  TestsMap,
} from "../../../lib/authoring-types";
import type { ArtProgress } from "../../../lib/authoring-chat-stream";
import { validateAndNormalizeCardDesc } from "../../../lib/card-consistency";
import { submitArtPrompt } from "../../../pages/api/art/generate";
import {
  type AuthoringGraphQLDataClient,
  getLocalPublishedCardsOverlay,
} from "../graphql-data-client";
import type { KubernetesAuthoringSandboxClient } from "../k8s-sandbox-client";
import type { AuthoringQuotaManager } from "../quotas";
import { resolveSingleBadge } from "../stream-buffer";
import { computeCcgDesignAnalytics } from "./analytics";
import {
  renderBoardDiagramPng,
  renderCardFramePng,
  renderProceduralSpritePng,
  renderVfxPreviewPng,
} from "./card-png-renderer";
import { matchesCardFilter, queryCatalogueCards } from "./catalogue-loader";
import { renderQrCodePng } from "./qr-png-renderer";
import {
  applyProjectStatePatches,
  applyRfc6902Patches,
  escapeJsonPointerSegment,
} from "./rfc6902-patch";
import {
  canonicalJsonStringify,
  canonicalizeJsonValue,
  type SpellsourceMediaAttachment,
  type SpellsourceResourceAttachment,
  type SpellsourceToolOutput,
  type UnityBridgeCommandPayload,
} from "./types";

export interface SpellsourceToolCoreContext {
  accessToken?: string;
  authorizeArtwork?: (change: ArtworkChange, destinations?: ArtworkDestination[]) => Promise<boolean>;
  dimetricView?: boolean;
  attachedImageReference?: string;
  userSub: string;
  projectId: string;
  threadId: string;
  gqlClient: AuthoringGraphQLDataClient;
  sandboxClient: KubernetesAuthoringSandboxClient;
  quotaManager: AuthoringQuotaManager;
  getHeadState: () => Promise<{
    headRevisionId: string;
    ownerSub?: string;
    cardsMap: CardsMap;
    encounterSpec?: RogueEncounterSpec | null;
    testsMap: TestsMap;
    generationContext: GenerationContextJson;
  }>;
  onGenerationContextUpdated: (ctx: GenerationContextJson) => Promise<void>;
  onRevisionProduced?: (revisionId: string) => void;
}

type GeneratedSprite = Pick<ArtVariationBadgeEntry, "cardKey" | "sha256" | "artUrl"> & {
  badge?: string;
  layered?: {bytes: Buffer; animated: boolean};
};
type SpriteTarget = {artSlot?: CardSpriteSlot; previewOnly?: boolean};
type SpriteAssignment = {cardKey: string; source: string; artSlot: CardSpriteSlot};
type SpriteApplication = {
  applied: SpriteAssignment[];
  notApplied: (SpriteAssignment & {reason: string})[];
  revisionId?: string;
};

type ProjectHeadState = Awaited<ReturnType<SpellsourceToolCoreContext["getHeadState"]>>;

export interface ToolRunOptions {
  abortSignal?: AbortSignal;
  onProgress?: (progress: ArtProgress) => void;
}

export interface SpellsourceToolDescriptor<TInput = unknown, TStructured = Record<string, unknown>> {
  name: string;
  description: string;
  zodSchema: z.ZodType<TInput>;
  jsonSchema: Record<string, unknown>;
  execute: (
    input: TInput,
    options?: ToolRunOptions
  ) => Promise<SpellsourceToolOutput<TStructured>>;
}

function defineToolDescriptor<TInput, TStructured extends Record<string, unknown>>(
  descriptor: SpellsourceToolDescriptor<TInput, TStructured>
): SpellsourceToolDescriptor<unknown, Record<string, unknown>> {
  return {
    name: descriptor.name,
    description: descriptor.description,
    zodSchema: descriptor.zodSchema as z.ZodType<unknown>,
    jsonSchema: descriptor.jsonSchema,
    execute: (input: unknown, options?: { abortSignal?: AbortSignal }) =>
      descriptor.execute(descriptor.zodSchema.parse(input), options) as Promise<
        SpellsourceToolOutput<Record<string, unknown>>
      >,
  };
}

function buildJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, { target: "draft-7" }) as Record<string, unknown>;
  delete raw.$schema;
  return canonicalizeJsonValue(raw);
}

function isRealPngBase64(b64?: string | null): boolean {
  if (!b64) return false;
  const clean = b64.startsWith("data:") ? b64.slice(b64.indexOf(",") + 1) : b64;
  const bytes = Buffer.from(clean, "base64");
  return bytes.length > 24 && bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
}

// ─── Canonical Zod Input Schemas ─────────────────────────────────────────────

const effectSheetNames = ["spell_arcane_missile", "spell_buff_applied", "spell_frost_nova",
  "status_enchanted_aura", "status_frozen_ice", "status_shroud_veil"] as const;

function effectAsset(file: string) {
  return readFile(path.join(resolveSpellsourceSkillsDir(), "spellsource-art", "assets", file));
}

async function readPlanPreset(preset: "classic-arc" | "ember-recall" | "rim-light") {
  const dir = path.join(resolveSpellsourceSkillsDir(), "spellsource-art", "references");
  const read = (name: string) => readFile(path.join(dir, name + ".luau"), "utf8");
  const sprite = preset === "ember-recall"
    ? { name: "Ember", width: 9, height: 9, frameCount: 4, source: await read("ember-cels") }
    : preset === "rim-light"
      ? { name: "Glint", width: 7, height: 7, frameCount: 5, source: await read("glint-cels") }
      : undefined;
  return { apiVersion: 3, source: await read(preset), ...(sprite ? { proceduralSprites: [sprite] } : {}) };
}

export const inspectProjectInputSchema = z.object({
  query: z.string().optional().describe("Text filter across card keys, names, descriptions, and tribes"),
  heroClass: z.string().optional().describe("Hero class UUID, existing catalogue class ID, or ANY"),
  type: z.string().optional().describe("CardType filter, e.g. MINION, SPELL, WEAPON, HERO, HERO_POWER, CLASS, ENCHANTMENT"),
  rarity: z.string().optional().describe("Rarity filter, e.g. FREE, COMMON, RARE, EPIC, LEGENDARY"),
  minManaCost: z.number().int().optional(),
  maxManaCost: z.number().int().optional(),
  keywords: z.array(z.string()).optional(),
  race: z.string().optional(),
  spellClass: z.string().optional(),
  catalogueKey: z.string().regex(/^[a-z0-9_-]{1,64}$/).optional().describe("Explicit request only. Search a named catalogue by card ID, name, description or class instead of the default pool."),
  formatName: z.string().trim().min(1).max(100).optional().describe("Required with catalogueKey"),
  includeCatalogue: z.boolean().default(false).describe("Also search Spellsource built-in + published catalogue cards"),
  catalogueLimit: z.number().int().min(1).max(200).default(25),
  includeAnalytics: z.boolean().default(true).describe("Compute MTG Nuts & Bolts Skeleton/ASFAN/NWO & Team 5 audit"),
  analyticsThemes: z.array(z.string()).optional(),
  cycleCardKeys: z.array(z.string()).optional(),
  includeHistory: z.boolean().default(false).describe("Include revisions, snapshots, and conversation threads"),
  includeApprovedStatusReference: z.boolean().optional().describe("Return the approved AGY battlefield screenshot for Frozen and Shield comparison."),
  renderCardKeys: z.array(z.string()).optional().describe("Optional project card keys to render as PNG frames"),
});

export const upsertCardsInputSchema = z.object({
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
          .describe("Variation badge like 'A2', 64-char SHA256 art hash (including from besprited_save), or a /workspace/artifacts/...png path to assign"),
        artSlot: z
          .enum(cardSpriteSlots)
          .optional()
          .describe("Target art slot: default 'sprite' (both card & battlefield), 'cardSprite' (card face only), 'battlefieldSprite' (battlefield creature only), 'battlefieldCardSprite' (the 3D base card/pedestal underneath battlefield minions), or 'statusIcon' (custom 50-PPU effect icon for the card/battlefield effect Icon Tray)"),
        flipOverride: z
          .object({
            flipX: z.boolean().optional(),
            flipY: z.boolean().optional(),
            overrideFlip: z.boolean().optional(),
          })
          .optional()
          .describe("Optional explicit sprite flip override (sets overrideFlip: true when flipX/flipY is given)"),
      })
    )
    .min(1),
  encounterSpec: z.record(z.string(), z.unknown()).nullable().optional(),
  testsMap: z.record(z.string(), z.unknown()).optional(),
});

export const patchProjectStateInputSchema = z.object({
  summary: z.string().describe("Concise revision commit summary"),
  patches: z
    .array(
      z.object({
        op: z.enum(["add", "replace", "remove", "copy", "move"]),
        path: z.string().describe("RFC 6902 JSON Pointer across /cards_map, /encounter_spec, or /tests_map"),
        from: z.string().optional().describe("Source JSON Pointer required for copy and move operations"),
        value: z.unknown().optional(),
      })
    )
    .optional(),
  replaceCardSlot: z
    .object({
      oldCardKey: z.string(),
      newCardKey: z.string(),
      newCardDesc: z.record(z.string(), z.unknown()),
    })
    .optional()
    .describe("Atomically replace an existing design-skeleton slot card with a new playtest card"),
  batchTransform: z
    .object({
      filter: z
        .object({
          heroClass: z.string().optional(),
          type: z.string().optional(),
          rarity: z.string().optional(),
          race: z.string().optional(),
          query: z.string().optional(),
        })
        .optional(),
      setFields: z.record(z.string(), z.unknown()).optional(),
      adjustManaCost: z.number().int().optional(),
      adjustAttack: z.number().int().optional(),
      adjustHp: z.number().int().optional(),
    })
    .optional(),
});

export const authorPaletteInputSchema = z.object({
  operation: z.enum(["list", "save"]),
  name: z.string().trim().min(1).max(80).optional(),
  colors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).min(1).max(256).optional(),
  preferred: z.boolean().optional(),
});

export const searchSourceInputSchema = z.object({
  query: z.string().trim().min(1).max(1000),
  revision: z.enum(["compiler", "develop"]).default("compiler").describe("Use compiler for executable mechanics, or develop for the latest indexed documentation and examples."),
});

export const readSourceInputSchema = z.object({ path: z.string().min(1).max(500), start: z.number().int().positive().default(1),
  commit: z.string().regex(/^[0-9a-f]{40}$/).optional().describe("The exact commit returned by search_spellsource.") });

export const compileCardScriptInputSchema = z.object({
  moduleId: z
    .string()
    .min(1)
    .describe(
      "Logical script module identifier, e.g. custom.ember_bolt or legendaries.flik_skyshiv"
    ),
  language: z
    .enum(["groovy", "java", "assemblyscript"])
    .default("groovy")
    .describe(
      "Coherent SpellHost authoring language: groovy or java (Path 1 closed-world verified JVM bytecode) or assemblyscript (Path 2 Soroban-metered Chicory WebAssembly AOT)"
    ),
  source: z
    .string()
    .min(1)
    .describe(
      "Card script source declaring one or more SpellHost handlers, e.g. static void onCast(SpellHost api, int playerId, int sourceId, int targetId, int value)"
    ),
  cardKey: z
    .string()
    .optional()
    .describe(
      "Optional project cardKey to persist scriptModule onto and bind ScriptSpell"
    ),
  bindSlot: z
    .enum(["auto", "spell", "battlecry", "deathrattle", "none"])
    .default("auto")
    .describe(
      "CardDesc slot to wire { class: 'ScriptSpell', description: 'moduleId/entryPoint' } onto when cardKey is provided"
    ),
  entryPoint: z
    .string()
    .optional()
    .describe(
      "Handler function/method name to bind on ScriptSpell; defaults to first exported SpellHost entry point"
    ),
  spellValue: z
    .number()
    .int()
    .optional()
    .describe("Optional integer SpellArg.VALUE forwarded to the SpellHost handler's value parameter"),
  targetSelection: z
    .string()
    .optional()
    .describe(
      "Optional TargetSelection (NONE, ANY, MINIONS, ENEMY_MINIONS, FRIENDLY_MINIONS, HEROES, ENEMY_CHARACTERS)"
    ),
  persistToProject: z
    .boolean()
    .default(true)
    .describe(
      "Persist compiled scriptModule (source + SHA-256 + compiled bytecode/wasm) onto cardsMap[cardKey] as a new revision"
    ),
  summary: z
    .string()
    .optional()
    .describe("Optional revision commit summary when persisting onto cardKey"),
});

export const validateAndTestCardsInputSchema = z.object({
  fuzzGames: z
    .number()
    .int()
    .min(0)
    .max(25)
    .optional()
    .describe("Number of AI smoke fuzz games (default 5; pass 0 to run only schema/JIT + groovyOrJavaTest without smoke fuzzing)."),
  groovyOrJavaTest: z
    .object({
      testKey: z.string(),
      language: z.enum(["GROOVY", "JAVA"]),
      source: z.string(),
      commitToProject: z.boolean().optional(),
    })
    .optional(),
  customSpellExperiment: z
    .object({
      language: z.enum(["JAVA", "GROOVY"]).default("JAVA"),
      spellClassName: z.string(),
      spellSource: z.string(),
      testLanguage: z.enum(["JAVA", "GROOVY"]).optional(),
      testSource: z.string().optional(),
      testName: z.string().optional(),
    })
    .optional(),
});

export const artVariationsInputSchema = z.object({
  ...generatedArtTarget,
  purpose: z
    .enum(["card_sprite", "effect_concept", "vfx_concept", "reference_only"])
    .optional()
    .describe(
      "card_sprite applies a single finished illustration to a target draft, including spells and hero powers. Use effect_concept, vfx_concept, or reference_only for private reference frames without changing the card."
    ),
  conceptPhase: z
    .enum(["source_glint", "flight_silhouette", "target_burst", "status_aura"])
    .optional()
    .describe("Optional VFX concept pose stage when generating private reference art."),
  referenceOnly: z
    .boolean()
    .optional()
    .describe("When true, generates private reference frames without proposing or assigning a card portrait."),
  cardKey: z.string().optional().describe("Target project card when this sprite is for a card."),
  brief: z
    .string()
    .describe(
      "Subject visual description (or `backticked verbatim -cv3 prompt`). Avoid body hex codes in non-palette text."
    ),
  paletteName: z.string().trim().max(80).optional().describe("Name of a saved palette to apply to the artwork"),
  batchSize: z.number().int().min(1).max(8).optional().describe("Defaults to one for a target card, four for standalone variations. Multiple results are choices."),
  view: z.enum(["front-facing", "2:1 dimetric"]).default("front-facing"),
  backgroundSource: z.enum(["border", "rect", "none"]).default("border"),
  referenceBadge: z
    .string()
    .optional()
    .describe("Optional prior badge like 'A2' to derive variations from via ref+t2i"),
  referenceUrl: z
    .string()
    .trim()
    .max(512)
    .optional()
    .describe(
      "Optional reference image URL returned by search_reference_art (/art/<sha256>.png or private upload URL) to use as the explicit ref+t2i reference."
    ),
  autoGroundReference: z
    .boolean()
    .optional()
    .describe(
      "When true, automatically searches and retrieves visual reference art and conditions Krea 2 via explicit ref+t2i."
    ),
  groundingQuery: z
    .string()
    .trim()
    .max(240)
    .optional()
    .describe(
      "Optional explicit visual subject query for automatic reference art grounding (e.g. 'fiddler crab', 'brass owl lantern'); defaults to extracting the concrete subject from brief."
    ),
  groundingSource: z
    .enum(["auto", "both", "web", "spellsource"])
    .optional()
    .describe("Reference art search corpus when autoGroundReference or groundingQuery is set."),
});

export const cardSetArtInputSchema = z.object({
  previewOnly: generatedArtTarget.previewOnly,
  cards: z
    .array(
      z.object({
        cardKey: z.string().min(1),
        brief: z.string().trim().min(1).optional(),
      })
    )
    .min(1),
  view: z.enum(["front-facing", "2:1 dimetric"]).default("front-facing"),
  regenerate: z.boolean().default(false),
});

export const editAsepriteInputSchema = z.object({
  ...generatedArtTarget,
  referenceImage: z.string().optional().describe("Private uploaded image URL for the pixel fixer, palette or lint operation."),
  cardKey: z.string().describe("Card key, or active for the open Besprited editor."),
  operation: z.enum([
    "besprited_open",
    "besprited_create",
    "besprited_import_layer",
    "besprited_connect_widget",
    "besprited_status",
    "besprited_list_layers",
    "besprited_inspect",
    "besprited_capture",
    "besprited_capture_region",
    "besprited_probe_pixels",
    "besprited_audit_outlines",
    "besprited_inspect_fills",
    "besprited_validate_groups",
    "besprited_review_notes",
    "besprited_snapshot",
    "besprited_compare",
    "besprited_preview_patch",
    "besprited_paint",
    "besprited_lua",
    "besprited_structure",
    "besprited_set_layer_visibility",
    "besprited_copy_region",
    "besprited_edit_batch",
    "besprited_undo",
    "besprited_redo",
    "besprited_save",
    "art_ase_inspect",
    "art_ase_apply_ops",
    "art_ase_export_unity_sheet",
    "art_pixel_snap_and_fix",
    "art_pixel_palettize",
    "art_pixel_lint_rules",
  ]),
  opArguments: z.record(z.string(), z.unknown()),
});

const reviewActor = z.enum(["Dryad", "Dreadnaught", "Floating Eye", "Bogling", "Cat", "Tank Demon"]);
const effectClip = z.object({
  role: z.enum(["cast", "head", "wake", "hit", "fragment", "aura"]),
  directional: z.boolean().optional().describe("Head only. Supply five equal clips facing right through up in 22.5 degree increments."),
  referenceSheet: z.enum([...effectSheetNames, "combat_fragments"]).optional(),
  animationCardKey: z.string().min(1).optional(),
  tag: z.string().min(1).optional().describe("Exact Besprited animation tag, including held cels."),
  pngUrl: z.string().optional().describe("Owner upload URL of a pixel-corrected transparent concept or atlas."),
  columns: z.number().int().min(1).max(64).default(1),
  rows: z.number().int().min(1).max(64).default(1),
  frameCount: z.number().int().min(1).max(256).optional(),
});

const buildSpellVfxDescription =
  "Show one real Unity action, validate VFX or attach reviewed animation to a project card. Use spellsource-art and preview-inputs.md. For an inline turn supply previewOnly:true and battlefieldStudy. A normal attack takes the attacker’s cardKey, action 'attack', attackerIndex and one legal defender. Omit the hierarchy. For a minion use the same SpellVfx hierarchy in actorEvents.cast for triggered damage or actorEvents.attack for physical contact. Use trigger for the source cue. For a spell or hero power include the reviewed hierarchyPath and hierarchySha256. Design from the actual rules and recipients. A vfxStudy in run_workspace_python is optional. Use validateOnly for Luau coverage. A host aura or close-up preview omits battlefieldStudy. To attach the exact reviewed hierarchy set previewOnly:false and omit battlefieldStudy and validateOnly.";

export const buildSpellVfxInputSchema = z.object({
  battlefieldStudy: battlefieldStudyInput.optional(),
  clips: z.array(effectClip).min(1).max(5).optional()
    .describe("Use one source per role. For fragment, combat_fragments has sun_chip, frost_spall, mint_cross and ink_petal tags. Omitted phases use the matching pixel-art defaults."),
  fitActor: reviewActor.optional().describe("Fit a status shell or draw a projectile strike, impact or nova for this actor at native pitch. The review target stays independent."),
  caster: reviewActor.optional(),
  target: reviewActor.optional(),
  cardKey: z.string(),
  referenceSheet: z.enum(effectSheetNames).optional().describe("Use a bundled editable Spellsource animation as the emitter texture."),
  animationCardKey: z
    .string()
    .optional()
    .describe("Use the editable animation saved on this project card as the effect sprite sheet."),
  effectCategory: z
    .enum(["PROJECTILE", "AOE_NOVA", "BUFF_AURA", "BEAM", "IMPACT"])
    .default("PROJECTILE"),
  durationSeconds: z.number().min(0.2).max(5.0).optional().describe("Use 1/12 second cel steps. Defaults to 1.0s for projectiles and 0.8s otherwise. Projectiles and beams require at least 0.6s."),
  colorStopsHex: z.array(z.string()).min(1).max(6).default(["#932654", "#fb664f", "#ffcf62", "#fff3b0"]),
  hierarchySpecOverride: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Optional ParticleHierarchySpec v1.0 or {actorEvents} JSON object"),
  hierarchyPath: z.string().regex(/^\/workspace\/artifacts\/[A-Za-z0-9][A-Za-z0-9_./-]{0,180}\.json$/)
    .refine(value => !value.includes("..") && !value.includes("//"), "Use a workspace artifact path.")
    .optional().describe("Load an entire ParticleHierarchySpec or {actorEvents} map from your sandbox artifact, including edited cels and Luau source."),
  hierarchySha256: z.string().regex(/^[a-f0-9]{64}$/).optional()
    .describe("Digest from study.py or the preview. Reject a changed hierarchyPath before rendering or saving."),
  hierarchyPatches: z
    .array(
      z.object({
        op: z.enum(["add", "replace", "remove", "copy", "move"]),
        path: z.string(),
        from: z.string().optional(),
        value: z.unknown().optional(),
      })
    )
    .optional()
    .describe("Optional RFC 6902 patches applied onto the built or existing ParticleHierarchySpec"),
  luauPreset: z.enum(["classic-arc", "ember-recall", "rim-light"]).optional().describe(
    "Load editable API 3 source and procedural cels from spellsource-art. Use PROJECTILE for classic-arc or ember-recall, BUFF_AURA with status_enchanted_aura for rim-light. Omit luauScript."
  ),
  luauScript: luauVfxScriptInputSchema
    .optional()
    .describe(
      "Sandboxed Luau. Use apiVersion 3 to plan multi-target flights, contacts, reactions and status loops at 12 FPS with 60 FPS motion. Version 2 accepts event hooks. Both support procedural 50-PPU sprites."
    ),
  probeTargetCardId: z.string().regex(/^[A-Za-z0-9_.-]{1,63}$/).optional().describe(
    "Run two extra validation casts with this target card ID as hero and minion. Does not change the rendered actors or saved code."
  ),
  validateOnly: z.boolean().optional().describe(
    "Compile and probe Luau and procedural cels, verify bindings and return line coverage. Skips Unity, confirmation and saving."
  ),
  statusCompanion: z.object({
    source: z.string().min(1).max(65536), seed: z.number().int().nonnegative().max(0xffffffff).optional(),
  }).optional().describe("Compile and apply statusVisualJson.luauCompanion to the card. Use validateOnly to check the drawing without saving."),
  previewOnly: z
    .boolean()
    .optional()
    .describe(
      "Preview without committing a revision. With battlefieldStudy show the interactive Unity player. For a standalone VFX study render the Unity filmstrip, 60 FPS animated WebP and pixel metrics for critique."
    ),
});

export const saveGeneratedArtInputSchema = z.object({
  source: z.string().min(1), filename: z.string().trim().min(1).max(80),
});

export const authorArtAndVfxInputSchema = z.object({
  mode: z.enum(["procedural_sprite", "aseprite_edit", "vfx_hierarchy"]),
  cardKey: z.string(),
  seed: z.number().int().optional(),
  paletteHexes: z.array(z.string()).optional(),
  asepriteOperation: z
    .enum([
      "art_ase_inspect",
      "art_ase_apply_ops",
      "art_ase_export_unity_sheet",
      "art_pixel_snap_and_fix",
      "art_pixel_palettize",
      "art_pixel_lint_rules",
    ])
    .optional(),
  opArguments: z.record(z.string(), z.unknown()).optional(),
  animationCardKey: z.string().optional(),
  effectCategory: z
    .enum(["PROJECTILE", "AOE_NOVA", "BUFF_AURA", "BEAM", "IMPACT"])
    .optional(),
  durationSeconds: z.number().min(0.2).max(5.0).optional(),
  hierarchySpecOverride: z.record(z.string(), z.unknown()).optional(),
  hierarchyPatches: z
    .array(
      z.object({
        op: z.enum(["add", "replace", "remove", "copy", "move"]),
        path: z.string(),
        from: z.string().optional(),
        value: z.unknown().optional(),
      })
    )
    .optional(),
});

export const manageGameSessionInputSchema = z.object({
  operation: z.enum([
    "start_match",
    "inspect_state",
    "play_action",
    "steer_match",
    "touch_live_game",
    "save_snapshot",
    "share_snapshot",
    "revoke_snapshot_link",
    "list_snapshots",
    "start_constructed_bot_match",
    "submit_rogue_treasure",
    "start_shared_match",
  ]),
  mode: z.enum(["BOT", "HOTSEAT_STEERED", "ROGUE_ENCOUNTER"]).optional(),
  playLabel: z.string().trim().min(1).max(80).optional().describe("Short button label identifying this matchup or test. When offering alternatives, prepare each with a separate call and a distinct label."),
  fromSnapshotId: z.string().optional(),
  compatibilityMode: z.enum(["PINNED", "FAST_FORWARD", "TRANSPLANT"]).optional(),
  scenario: matchScenario.optional(),
  battlefield: battlefieldInput.optional(),
  opponentDecks: opponentDecks.optional(),
  sessionId: z.string().optional(),
  gameId: z.string().optional(),
  playerSecret: z.string().optional(),
  actionIndex: z.number().int().optional(),
  repliesTo: z.string().optional(),
  entityId: z.number().int().optional(),
  discardedCardIndices: z.array(z.number().int()).optional(),
  emote: z.string().optional(),
  touchOperation: z
    .enum([
      "is_in_match",
      "touch_entity",
      "send_game_action",
      "send_mulligan",
      "send_emote",
      "concede_game",
    ])
    .optional(),
  steerAction: z
    .enum([
      "DRAW_OR_INJECT_CARD",
      "SET_PLAYER_RESOURCES",
      "REMOVE_OR_DAMAGE_ENTITY",
      "SET_OPPONENT_MODE",
      "ADVANCE_BOT_STEP",
      "FORCE_ACTION_INDEX",
    ])
    .optional(),
  steerPayload: z.record(z.string(), z.unknown()).optional(),
  snapshotLabel: z.string().optional(),
  deckId: z.string().optional(),
  queueId: z.string().optional(),
  botDeckId: z.string().optional(),
  cardKey: z.string().optional(),
  includeBoardDiagram: z.boolean().default(true),
}).superRefine((input, ctx) => {
  if (input.operation !== "start_match") {
    if (input.battlefield) ctx.addIssue({code:"custom", path:["battlefield"], message:"Use a custom battlefield with start_match."});
    return;
  }
  const result = matchStart.safeParse(input);
  if (!result.success) for (const issue of result.error.issues) {
    ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
  }
});

export const manageCollectionDecksInvitesInputSchema = z.object({
  operation: z.enum([
    "list_saved_content",
    "create_project",
    "update_project_metadata",
    "revert_to_revision",
    "publish_project_cards",
    "create_deck",
    "update_deck",
    "duplicate_deck",
    "delete_deck",
    "create_match_invite_qr",
    "inspect_invite",
    "accept_invite",
    "set_project_sharing",
    "fork_shared_project",
    "query_graphql",
  ]),
  projectTitle: z.string().optional(),
  projectScope: z.enum(["SINGLE_CARD", "HERO_CLASS_OR_SET", "ROGUE_ENCOUNTER"]).optional(),
  defaultStyleSheetArtHash: z.string().nullable().optional(),
  defaultPaletteHexes: z.array(z.string()).optional(),
  isArchived: z.boolean().optional(),
  targetRevisionId: z
    .string()
    .optional()
    .describe("Revision UUID or integer revisionNumber to restore via revert_to_revision"),
  cardKeys: z.array(z.string()).optional(),
  deckId: z.string().optional(),
  deckName: z.string().optional(),
  heroClass: z.string().optional(),
  format: z.string().optional(),
  cardIds: z.array(z.string()).optional(),
  deckList: z.string().optional().describe("Community multiline decklist format (### Name, Class: ..., 2x Card Name)"),
  pushCardIds: z.array(z.string()).optional(),
  pullAllCardIds: z.array(z.string()).optional(),
  inviteId: z.string().optional(),
  inviteTarget: z.enum(["pvp_deck", "shared_card"]).default("pvp_deck"),
  friend: z.boolean().optional(),
  toUserId: z.string().optional(),
  message: z.string().optional(),
  isShared: z.boolean().optional(),
  sharedCardKey: z.string().optional(),
  sourceProjectId: z.string().optional(),
  graphqlQuery: z.string().optional(),
  graphqlVariables: z.record(z.string(), z.unknown()).optional(),
});

export interface StaticToolSchemaEntry {
  name: string;
  description: string;
  zodSchema: z.ZodType;
  jsonSchema: Record<string, unknown>;
}

const STATIC_TOOL_SCHEMA_ENTRIES: StaticToolSchemaEntry[] = [
  {
    name: "author_art_and_vfx",
    description:
      "Composable pixel-art sprite preview, binary-free .aseprite layer/pivot editor, and 50 PPU 12 FPS cel / 60 FPS motion ParticleHierarchySpec VFX builder returning real PNG media and Unity WebGL preview commands.",
    zodSchema: authorArtAndVfxInputSchema,
    jsonSchema: buildJsonSchema(authorArtAndVfxInputSchema),
  },
  {
    name: "build_spell_vfx",
    description: buildSpellVfxDescription,
    zodSchema: buildSpellVfxInputSchema,
    jsonSchema: buildJsonSchema(buildSpellVfxInputSchema),
  },
  {
    name: "author_palette",
    description: "Save a named palette, change its colors or preferred status, or list the signed-in designer’s palettes. Read the palette first to keep existing swatches across edits. Return palettes as a swatch widget.",
    zodSchema: authorPaletteInputSchema,
    jsonSchema: buildJsonSchema(authorPaletteInputSchema),
  },
  {
    name: "inspect_comfy", description: inspectComfyDescription,
    zodSchema: inspectComfyInputSchema, jsonSchema: buildJsonSchema(inspectComfyInputSchema),
  },
  {
    name: "run_comfy_workflow", description: runComfyDescription,
    zodSchema: runComfyInputSchema, jsonSchema: buildJsonSchema(runComfyInputSchema),
  },
  {
    name: "run_workspace_gradle", description: workspaceGradleDescription,
    zodSchema: workspaceGradleInput, jsonSchema: buildJsonSchema(workspaceGradleInput),
  },
  {
    name: "run_workspace_python", description: workspacePythonDescription,
    zodSchema: workspacePythonInput, jsonSchema: buildJsonSchema(workspacePythonInput),
  },
  {
    name: "search_workshop_artifacts", description: searchArtifactDescription,
    zodSchema: searchWorkshopArtifactsInputSchema, jsonSchema: buildJsonSchema(searchWorkshopArtifactsInputSchema),
  },
  {
    name: "read_workshop_artifact", description: readArtifactDescription,
    zodSchema: readWorkshopArtifactInputSchema, jsonSchema: buildJsonSchema(readWorkshopArtifactInputSchema),
  },
  {
    name: "search_spellsource",
    description: "Search the pinned game engine, card catalogue, tests and documentation by symbol or mechanic. Returns excerpts and line numbers.",
    zodSchema: searchSourceInputSchema,
    jsonSchema: buildJsonSchema(searchSourceInputSchema),
  },
  {
    name: "read_spellsource_source",
    description: "Read up to 80 lines from an indexed source path at the pinned game revision.",
    zodSchema: readSourceInputSchema,
    jsonSchema: buildJsonSchema(readSourceInputSchema),
  },
  {
    name: "compile_card_script",
    description:
      "Compile, closed-world verify, Soroban fuel-instrument, and durably persist a custom card script written in Groovy, Java, or AssemblyScript against the SpellHost API, optionally binding ScriptSpell onto a project card and rendering a card frame PNG.",
    zodSchema: compileCardScriptInputSchema,
    jsonSchema: buildJsonSchema(compileCardScriptInputSchema),
  },
  {
    name: "edit_aseprite_asset",
    description:
      "Import generated or blank art into a sandbox .aseprite file with zero token burn (besprited_open / besprited_create), copy raw image bytes directly from any badge (A1..E2), URL, or card into a new or existing layer of the open .aseprite file in one atomic undoable step (besprited_import_layer), connect the live browser Besprited widget (besprited_connect_widget), inspect full unchunked sprites at 8x nearest-neighbor zoom up to 1024x1024 for 128x128 sprites without chunking slices (besprited_capture, besprited_list_layers, besprited_audit_outlines, besprited_inspect_fills, besprited_probe_pixels), preview full 8x composite + magenta diff 1x1 pixel batches (besprited_preview_patch), apply pixel/layer/frame edits directly on Generated base or custom layers (besprited_paint, besprited_structure, besprited_undo, besprited_redo, besprited_save), and run live Lua 5.4 utility transactions for layers/frames/palettes/sel-out/seeded fills (besprited_lua — never for procedural outer-perimeter contour blobs).",
    zodSchema: editAsepriteInputSchema,
    jsonSchema: buildJsonSchema(editAsepriteInputSchema),
  },
  {
    name: "execute_sandbox_check",
    description:
      "Execute isolated sandbox verification for cards and mechanics: CardValidation + DescBytecodeCompiler JIT, AI smoke fuzzing, Groovy/Java TestBase.runGym test scripts (with optional commitToProject), and custom Spell class experiments. Do NOT use throwaway reflection tests or deliberate throws to inspect engine/proto schemas—use search_spellsource and read_spellsource_source instead.",
    zodSchema: validateAndTestCardsInputSchema,
    jsonSchema: buildJsonSchema(validateAndTestCardsInputSchema),
  },
  {
    name: "save_generated_art",
    description: "Save a selected generated image as a named file in the designer’s private workspace. Only call when the user explicitly requests saving. Accept a variation badge or a private generated image URL.",
    zodSchema: saveGeneratedArtInputSchema,
    jsonSchema: buildJsonSchema(saveGeneratedArtInputSchema),
  },
  {
    name: "search_reference_art",
    description: searchReferenceArtDescription,
    zodSchema: searchReferenceArtInputSchema,
    jsonSchema: buildJsonSchema(searchReferenceArtInputSchema),
  },
  {
    name: "generate_card_art_variations",
    description:
      "Generate pixel-art variations with the main Krea 2 sprite model (krea2-sprites-s8-fit step 35761) at 544x544 (68x68 cells at 8x scale, centering a 64x64 sprite with a 2-cell border margin). Uses normal t2i (CLIPTextEncode) when no reference is passed, and ref+t2i (TextEncodeQwenImageEditPlus) when an explicit reference is passed via referenceBadge, referenceUrl, or autoGroundReference: true. Returns badged cells (A1..An, B1..Bn) and preview PNG media.",
    zodSchema: artVariationsInputSchema,
    jsonSchema: buildJsonSchema(artVariationsInputSchema),
  },
  {
    name: "generate_card_set_art",
    description:
      "Generate and apply one sprite per draft card. Return protected cards in notApplied. Reuse finished set images on retry unless regenerate is true.",
    zodSchema: cardSetArtInputSchema,
    jsonSchema: buildJsonSchema(cardSetArtInputSchema),
  },
  {
    name: "inspect_project_and_catalogue",
    description:
      "Search and filter project cards, encounter specs, tests, history, and Spellsource catalogue cards, and compute MTG Nuts & Bolts Design Skeleton, ASFAN density, NWO Common complexity lint, and Team 5 balance/Discover audits.",
    zodSchema: inspectProjectInputSchema,
    jsonSchema: buildJsonSchema(inspectProjectInputSchema),
  },
  {
    name: "manage_collection_decks_and_invites",
    description:
      "List saved projects/cards/decks, publish custom cards to collection, create/import/edit 30-card constructed decks, generate scannable PvP match invite QR code PNGs, inspect/accept invites, share/fork projects, or run authenticated GraphQL queries.",
    zodSchema: manageCollectionDecksInvitesInputSchema,
    jsonSchema: buildJsonSchema(manageCollectionDecksInvitesInputSchema),
  },
  {
    name: "manage_game_session",
    description: gameSessionDescription,
    zodSchema: manageGameSessionInputSchema,
    jsonSchema: buildJsonSchema(manageGameSessionInputSchema),
  },
  {
    name: "patch_project_state",
    description:
      "Apply full RFC 6902 JSON Patches (add, replace, remove, copy, move), batch predicate transforms, or in-slot playtest card replacements across cardsMap, encounterSpec, and testsMap, rendering updated card frame PNGs.",
    zodSchema: patchProjectStateInputSchema,
    jsonSchema: buildJsonSchema(patchProjectStateInputSchema),
  },
  {
    name: "upsert_cards",
    description:
      "Create or update one or more Spellsource cards (or assign an A1..An art badge / SHA256 hash) with automatic keyword-attribute consistency validation and rendered card frame PNG previews.",
    zodSchema: upsertCardsInputSchema,
    jsonSchema: buildJsonSchema(upsertCardsInputSchema),
  },
  {
    name: "validate_and_test_cards",
    description:
      "Run CardValidation, DescBytecodeCompiler JIT, GameStateValueBehaviour fuzz smoke games, Java/Groovy JUnit 6 TestBase.runGym scripts, and optional custom Spell class compilation experiments in the isolated project sandbox.",
    zodSchema: validateAndTestCardsInputSchema,
    jsonSchema: buildJsonSchema(validateAndTestCardsInputSchema),
  },
];

export function getStaticCanonicalToolDescriptors(): StaticToolSchemaEntry[] {
  return [...STATIC_TOOL_SCHEMA_ENTRIES].sort((a, b) => a.name.localeCompare(b.name));
}

// ─── Composable SpellsourceToolCore Implementation ───────────────────────────

const activeSandboxAsepriteByCard = new Map<string, string>();

export function resetActiveSandboxAsepriteSessions(): void {
  activeSandboxAsepriteByCard.clear();
}

function sandboxAsepriteSessionKey(userSub: string, projectId: string, cardKey: string): string {
  return `${userSub}::${projectId}::${cardKey}`;
}

function extractBespritedPixelCoordKey(px: unknown): string | null {
  if (Array.isArray(px) && px.length >= 2) {
    const x = Math.trunc(Number(px[0]));
    const y = Math.trunc(Number(px[1]));
    if (Number.isFinite(x) && Number.isFinite(y)) return `${x},${y}`;
  } else if (px && typeof px === "object") {
    const rec = px as Record<string, unknown>;
    const x = Math.trunc(Number(rec.x));
    const y = Math.trunc(Number(rec.y));
    if (Number.isFinite(x) && Number.isFinite(y)) return `${x},${y}`;
  }
  return null;
}

function normalizeBespritedPixelList(rawPixels: unknown, rawRuns: unknown): unknown[] | undefined {
  const out: unknown[] = [];
  const seen = new Map<string, number>();
  const pushPixel = (px: unknown) => {
    const key = extractBespritedPixelCoordKey(px);
    if (key !== null) {
      const existing = seen.get(key);
      if (existing !== undefined) {
        out[existing] = px;
        return;
      }
      seen.set(key, out.length);
    }
    out.push(px);
  };
  if (Array.isArray(rawPixels)) {
    for (const item of rawPixels) {
      if (Array.isArray(item) && item.length >= 6) {
        pushPixel({
          x: Math.trunc(Number(item[0])),
          y: Math.trunc(Number(item[1])),
          rgba: [
            Number(item[2]) & 255,
            Number(item[3]) & 255,
            Number(item[4]) & 255,
            Number(item[5]) & 255,
          ],
        });
      } else {
        pushPixel(item);
      }
    }
  }
  if (Array.isArray(rawRuns)) {
    for (const run of rawRuns) {
      if (!run || typeof run !== "object") continue;
      const r = run as Record<string, unknown>;
      const x0 = Math.trunc(Number(r.x));
      const y0 = Math.trunc(Number(r.y));
      const len = Math.max(0, Math.min(4096, Math.trunc(Number(r.length ?? r.len ?? 0))));
      const dx = r.dx !== undefined ? Math.trunc(Number(r.dx)) : 1;
      const dy = r.dy !== undefined ? Math.trunc(Number(r.dy)) : 0;
      if (!Number.isFinite(x0) || !Number.isFinite(y0) || len <= 0) continue;
      for (let i = 0; i < len; i++) {
        const px: Record<string, unknown> = { x: x0 + i * dx, y: y0 + i * dy };
        if (Array.isArray(r.rgba) && r.rgba.length >= 4) px.rgba = r.rgba.slice(0, 4);
        if (typeof r.paletteIndex === "number") px.paletteIndex = r.paletteIndex;
        pushPixel(px);
      }
    }
  }
  return out.length > 0 ? out : Array.isArray(rawPixels) ? out : undefined;
}

function deduplicateBatchesAcrossLayers(
  batches: unknown[],
  fallbackLayer: unknown
): unknown[] {
  // Walk in reverse so later batches win (painter's order) when multiple color batches target the same layer.
  const claimedByLayer = new Map<string, Set<string>>();
  const dedupedReversed: unknown[] = [];
  for (let i = batches.length - 1; i >= 0; i--) {
    const entry = batches[i];
    if (!entry || typeof entry !== "object") {
      dedupedReversed.push(entry);
      continue;
    }
    const rec = { ...(entry as Record<string, unknown>) };
    if (!Array.isArray(rec.pixels)) {
      dedupedReversed.push(rec);
      continue;
    }
    const layerRef = rec.layerPath ?? rec.layer ?? fallbackLayer ?? "__active__";
    const layerKey =
      typeof layerRef === "string"
        ? `path:${layerRef.trim().toLowerCase()}`
        : `idx:${String(layerRef)}`;
    let claimed = claimedByLayer.get(layerKey);
    if (!claimed) {
      claimed = new Set<string>();
      claimedByLayer.set(layerKey, claimed);
    }
    const kept: unknown[] = [];
    for (const px of rec.pixels) {
      const coord = extractBespritedPixelCoordKey(px);
      if (coord !== null) {
        if (claimed.has(coord)) continue;
        claimed.add(coord);
      }
      kept.push(px);
    }
    if (kept.length > 0) {
      rec.pixels = kept;
      dedupedReversed.push(rec);
    }
  }
  return dedupedReversed.reverse();
}

export function normalizeBespritedPaintOrPreviewArgs(
  operation: "besprited_preview_patch" | "besprited_paint",
  args: Record<string, unknown>
): Record<string, unknown> {
  if (operation === "besprited_paint") {
    if (typeof args.previewId === "string" && args.previewId.trim().length > 0) {
      const previewId = args.previewId.trim();
      const expectedRevision =
        typeof args.expectedRevision === "number" ? args.expectedRevision : undefined;
      for (const k of Object.keys(args)) delete args[k];
      args.previewId = previewId;
      if (expectedRevision !== undefined) args.expectedRevision = expectedRevision;
      return args;
    }
    delete args.zoom;
    delete args.rect;
  }
  const normalizeBatch = (entry: unknown): unknown => {
    if (!entry || typeof entry !== "object") return entry;
    const rec = { ...(entry as Record<string, unknown>) };
    const normalizedPixels = normalizeBespritedPixelList(rec.pixels, rec.runs);
    if (normalizedPixels) rec.pixels = normalizedPixels;
    delete rec.runs;
    delete rec.rect;
    delete rec.zoom;
    return rec;
  };
  const fallbackLayer = args.layerPath ?? args.layer;
  if (Array.isArray(args.edits) && !args.batches && !args.pixels && !args.variants) {
    args.batches = deduplicateBatchesAcrossLayers(args.edits.map(normalizeBatch), fallbackLayer);
    delete args.edits;
    delete args.rect;
  } else if (Array.isArray(args.batches)) {
    args.batches = deduplicateBatchesAcrossLayers(args.batches.map(normalizeBatch), fallbackLayer);
  } else if (Array.isArray(args.pixels) || Array.isArray(args.runs)) {
    const normalizedPixels = normalizeBespritedPixelList(args.pixels, args.runs);
    if (normalizedPixels) args.pixels = normalizedPixels;
    delete args.runs;
  }
  return args;
}

const recentVfxVisualsCache = new Map<
  string,
  {
    durationSeconds?: number;
    scriptEvaluation?: string;
    filmstripBase64: string;
    filmstripWidth: number;
    filmstripHeight: number;
    filmstripUrl?: string;
    animatedUrl?: string;
    panelWidth?: number;
    panelHeight?: number;
    renderer: string;
    metrics?: import("../../native-hand-worker").UnityVfxMetrics;
    frames?: Array<Omit<import("../../native-hand-worker").UnityVfxFrameMetrics, "base64Png">>;
  }
>();

export class SpellsourceToolCore {
  public readonly ctx: SpellsourceToolCoreContext;

  constructor(ctx: SpellsourceToolCoreContext) {
    this.ctx = ctx;
  }

  private async confirmArtwork(change: ArtworkChange, destinations?: ArtworkDestination[]): Promise<SpellsourceToolOutput | undefined> {
    if (!this.ctx.authorizeArtwork || await this.ctx.authorizeArtwork(change, destinations)) return;
    return {
      summaryText:
        "No artwork was saved or assigned. Honor a request for previews, alternatives or no assignment. If the designer wants this change but approval or a choice is missing, ask once about the proposed artwork and destination. Do not retry in this turn.",
      structured: {kind: "data-artworkConfirmation", change, ...(change.operation === "assign" && {
        applied: [], notApplied: change.assignments.map(item => {
          const publication = destinations?.find(d => d.cardKey === item.cardKey)?.publication;
          return {...item, reason: publication === "unpublished" ? "held" : publication ?? "unknown"};
        }),
      })},
    };
  }

  private async artworkDestinations(
    state: ProjectHeadState,
    next: CardsMap, cardKeys: string[]
  ): Promise<ArtworkDestination[]> {
    const keys = [...new Set(cardKeys)];
    let published: Set<string> | undefined;
    if (keys.length && state.ownerSub && this.ctx.gqlClient.publishedProjectCardKeys) {
      try {
        published = await this.ctx.gqlClient.publishedProjectCardKeys({
          projectId:this.ctx.projectId, ownerSub:state.ownerSub, headRevisionId:state.headRevisionId,
          targets:keys.map(cardKey => ({
            cardKey,
            ids:[state.cardsMap[cardKey]?.cardDesc.id, next[cardKey]?.cardDesc.id]
              .filter((id): id is string => typeof id === "string" && id.length > 0),
          })),
        });
      } catch {
        // Missing, partial or stale data keeps the explicit approval policy.
      }
    }
    return keys.map(cardKey => ({
      cardKey, publication: !published ? "unknown" : published.has(cardKey) ? "published" : "unpublished",
    }));
  }

  private async resolveMergedProjectGenerationContext(
    threadContext?: GenerationContextJson | null
  ): Promise<GenerationContextJson> {
    const mergedBadges: Record<string, ArtVariationBadgeEntry> = {};
    const listThreads = (
      this.ctx.gqlClient as {
        listChatThreads?: (
          projectId: string
        ) => Promise<
          Array<{
            id: string;
            projectId?: string;
            createdBySub?: string;
            generationContextJson?: GenerationContextJson | null;
          }>
        >;
      }
    ).listChatThreads;
    if (typeof listThreads === "function") {
      try {
        const siblingThreads = await listThreads.call(this.ctx.gqlClient, this.ctx.projectId);
        const chronological = [...(siblingThreads ?? [])].reverse();
        for (const thread of chronological) {
          if (thread.id === this.ctx.threadId) continue;
          if (thread.createdBySub && thread.createdBySub !== this.ctx.userSub) continue;
          if (thread.projectId && thread.projectId !== this.ctx.projectId) continue;
          for (const [key, entry] of Object.entries(thread.generationContextJson?.badges ?? {})) {
            if (entry) mergedBadges[key.toUpperCase()] = entry;
          }
        }
      } catch {
        // Offline or lightweight test mocks may omit listChatThreads
      }
    }
    for (const [key, entry] of Object.entries(threadContext?.badges ?? {})) {
      if (entry) mergedBadges[key.toUpperCase()] = entry;
    }
    return {
      nextSeriesIndex: threadContext?.nextSeriesIndex ?? 0,
      badges: mergedBadges,
    };
  }

  private async prepareArtChanges(
    state: ProjectHeadState,
    next: CardsMap,
    extraPendingUrls?: Map<string, string>,
    verifiedDestinations?: ArtworkDestination[],
  ) {
    const {cardsMap:previous, generationContext:context, headRevisionId:baseRevisionId} = state;
    const proposals = Object.values(context?.badges ?? {});
    const assignments: Array<{cardKey: string; source: string}> = [];
    const hashes = new Set<string>();
    const labels: Record<string, string> = {
      particleHierarchyJson: "particle effect", statusVisualJson: "status visual",
      vfxProgramJson: "effect program", skinOverridesJson: "skin overrides", cardLayoutJson: "card layout",
    };
    // The whole art descriptor goes into play. A layout, tint or actor edit
    // counts even if it references no new PNG.
    for (const [cardKey, entry] of Object.entries(next)) {
      const prior = previous?.[cardKey];
      const before = prior?.cardDesc?.art ?? {};
      const art = entry.cardDesc?.art ?? {};
      const fields = new Set([...Object.keys(before), ...Object.keys(art)]);
      if (entry.artHash !== prior?.artHash) fields.add("sprite");
      for (const field of fields) {
        const value = art[field];
        const serialized = canonicalJsonStringify(value ?? null);
        if (serialized === canonicalJsonStringify(before[field] ?? null) &&
            (field !== "sprite" || entry.artHash === prior?.artHash)) continue;
        const named = typeof value === "object" && value && "named" in value && typeof value.named === "string"
          ? value.named : field === "statusIcon" ? art.statusIcon : undefined;
        if (named && uploadedFile(named)) throw new Error("Assign the selected artwork using its conversation badge.");
        for (const match of serialized.matchAll(/\/art\/([0-9a-f]{64})\.png/gi)) hashes.add(match[1].toLowerCase());
        if (field === "sprite" && (before.sprite?.named !== named || prior?.artHash !== entry.artHash)) {
          const namedHash = contentAddressedArtHash(named);
          if (namedHash && entry.artHash && entry.artHash !== namedHash) {
            throw new Error("Assign a single consistent sprite reference using its badge.");
          }
          const hash = namedHash || entry.artHash;
          if (hash && named !== `/art/${hash}.aseprite`) hashes.add(hash);
          const badge = proposals.find(p => p.sha256 === hash || p.artUrl === named);
          const source = badge?.badge || named || hash;
          if (source) {
            assignments.push({cardKey, source});
            continue;
          }
        }
        // Non-portrait operations must never be replayed as a badge assignment.
        const digest = createHash("sha256").update(typeof value === "string" ? value : serialized).digest("hex").slice(0, 12);
        assignments.push({cardKey, source: (labels[field] ?? field) + " " + digest});
      }
    }
    if (!assignments.length) return;
    const destinations = verifiedDestinations ?? (this.ctx.authorizeArtwork
      ? await this.artworkDestinations(state, next, assignments.map(c => c.cardKey)) : undefined);
    const confirmation = await this.confirmArtwork({operation:"assign", assignments}, destinations);
    if (confirmation) {
      if (confirmation.structured && typeof confirmation.structured === "object") {
        confirmation.structured = {
          ...confirmation.structured,
          baseRevisionId,
          ...(extraPendingUrls?.size ? {resolvedArtUrls: Object.fromEntries(extraPendingUrls)} : {}),
        };
      }
      return confirmation;
    }
    // A hash copied from another conversation has no badge in this one.
    // Resolve the complete set after consent, before writing any revision.
    const pending = new Map<string, string>();
    const missing = new Set<string>();
    for (const hash of hashes) {
      const url = extraPendingUrls?.get(hash) ?? proposals.find(p => p.sha256 === hash)?.artUrl;
      if (url) pending.set(hash, url);
      else missing.add(hash);
    }
    const resolved = await resolveProjectArt(
      this.ctx.gqlClient,
      this.ctx.userSub,
      this.ctx.projectId,
      missing,
      this.ctx.threadId,
      this.ctx.accessToken
    );
    for (const [hash, url] of resolved) pending.set(hash, url);
    for (const [hash, url] of pending) await prepareAssignedArt(this.ctx, url, hash);
  }

  private async buildCardArtifacts(
    cardsMap: CardsMap,
    updatedKeys: string[],
    revisionId: string
  ): Promise<{
    media: SpellsourceMediaAttachment[];
    resources: SpellsourceResourceAttachment[];
    webglCommands: UnityBridgeCommandPayload[];
  }> {
    const media: SpellsourceMediaAttachment[] = [];
    const resources: SpellsourceResourceAttachment[] = [];
    const draftCardsPayload: Array<Record<string, unknown>> = [];

    for (const key of updatedKeys.slice(0, 8)) {
      const entry = cardsMap[key];
      if (!entry) continue;
      // Card previews are rendered client-side via LargeCardPreview and served on-demand by URL.
      // Never inline base64 PNGs here: they bloat Postgres parts_json and are not sent to LLM vision.
      const cardImageUrl =
        `/api/authoring/card-image?projectId=${encodeURIComponent(this.ctx.projectId)}` +
        `&cardKey=${encodeURIComponent(key)}` +
        `&revisionId=${encodeURIComponent(revisionId)}`;
      media.push({
        kind: "card_render",
        label: `${entry.cardDesc.name || key} (${key})`,
        mimeType: "image/png",
        url: cardImageUrl,
        base64Data: "",
        metadata: { cardKey: key, revisionId, uiOnly: true },
      });
    }

    for (const key of updatedKeys) {
      const entry = cardsMap[key];
      if (!entry) continue;
      const canonicalDescJson = canonicalJsonStringify(entry.cardDesc, 2);
      resources.push({
        uri: `spellsource://projects/${this.ctx.projectId}/cards/${encodeURIComponent(key)}.json`,
        mimeType: "application/json",
        text: canonicalDescJson,
      });
      draftCardsPayload.push({
        cardId: entry.cardDesc.id || key,
        cardDescJson: canonicalJsonStringify(entry.cardDesc),
      });
    }

    const webglCommands: UnityBridgeCommandPayload[] =
      draftCardsPayload.length > 0
        ? [
            {
              action: "upsert_draft_cards",
              revisionId,
              selectedCardId: updatedKeys[0],
              cards: draftCardsPayload,
            },
          ]
        : [];

    return { media, resources, webglCommands };
  }

  async inspectProjectAndCatalogue(
    rawInput: z.input<typeof inspectProjectInputSchema>
  ): Promise<SpellsourceToolOutput> {
    const input = inspectProjectInputSchema.parse(rawInput);
    const state = await this.ctx.getHeadState();
    const filter = {
      query: input.query,
      heroClass: input.heroClass,
      type: input.type,
      rarity: input.rarity,
      minManaCost: input.minManaCost,
      maxManaCost: input.maxManaCost,
      keywords: input.keywords,
      race: input.race,
      spellClass: input.spellClass,
    };

    const matching = Object.entries(state.cardsMap)
      .filter(([cardKey, entry]) => matchesCardFilter(cardKey, entry.cardDesc, filter));
    const destinations = await this.artworkDestinations(state, state.cardsMap, matching.map(([key]) => key));
    const publication = new Map(destinations.map(item => [item.cardKey, item.publication]));
    const matchingProjectCards = matching
      .map(([cardKey, entry]) => ({
        cardKey,
        publication: publication.get(cardKey),
        cardDesc: entry.cardDesc,
        hasArt: Boolean(
          entry.artHash ||
            entry.cardDesc.art?.sprite?.named ||
            entry.cardDesc.art?.cardSprite?.named
        ),
        hasAseprite: Boolean(entry.asepriteBase64 || entry.asepriteUri),
        hasVfx: Boolean(entry.cardDesc.art?.particleHierarchyJson),
      }));

    const publishedOverlay = getLocalPublishedCardsOverlay();
    const projectDescMap: Record<string, AuthoringCardDesc> = {};
    for (const [k, v] of Object.entries(state.cardsMap)) {
      projectDescMap[k] = v.cardDesc;
    }

    if (Boolean(input.catalogueKey) !== Boolean(input.formatName)) {
      throw new Error("Specify catalogueKey and formatName together.");
    }
    const catalogueMatches = input.catalogueKey && input.formatName
      ? await this.ctx.gqlClient.searchAuthoringCatalogue(input.catalogueKey, input.formatName, input.query ?? input.heroClass, input.catalogueLimit)
      : input.includeCatalogue
      ? queryCatalogueCards(
          { ...filter, limit: input.catalogueLimit },
          [
            { source: "project", cards: projectDescMap },
            { source: "published", cards: publishedOverlay },
          ]
        )
      : undefined;

    const analytics = input.includeAnalytics
      ? computeCcgDesignAnalytics(state.cardsMap, {
          themes: input.analyticsThemes,
          cycleCardKeys: input.cycleCardKeys,
          publishedOverlay,
        })
      : undefined;

    let history: Record<string, unknown> | undefined;
    if (input.includeHistory && typeof this.ctx.gqlClient.getProject === "function") {
      const proj = await this.ctx.gqlClient.getProject(this.ctx.projectId);
      const snapshots =
        typeof this.ctx.gqlClient.listSnapshots === "function"
          ? await this.ctx.gqlClient.listSnapshots(this.ctx.projectId)
          : [];
      const threads =
        typeof this.ctx.gqlClient.listChatThreads === "function"
          ? await this.ctx.gqlClient.listChatThreads(this.ctx.projectId)
          : proj?.threads ?? [];
      history = {
        revisions: (proj?.revisions ?? []).map((r) => ({
          id: r.id,
          revisionNumber: r.revisionNumber,
          source: r.source,
          summary: r.summary,
          createdAt: r.createdAt,
        })),
        snapshots: snapshots.map((s) => ({
          id: s.id,
          label: s.label,
          pinnedRevisionId: s.pinnedRevisionId,
          turnNumber: s.turnNumber,
        })),
        threads: threads.map((t) => ({
          id: t.id,
          title: t.title,
          activeRevisionId: t.activeRevisionId,
          updatedAt: t.updatedAt,
        })),
      };
    }

    const media: SpellsourceMediaAttachment[] = [];
    if (input.includeApprovedStatusReference) {
      const png = await effectAsset("approved-status-board.png");
      media.push({kind: "vfx_preview", label: "Approved AGY battlefield · Frozen and Divine Shield",
        mimeType: "image/png", base64Data: png.toString("base64"), width: png.readUInt32BE(16), height: png.readUInt32BE(20),
        metadata: {reference: "AGY combat 3v3", session: "e6be0db2-311d-4126-b0ca-34a1a95b08f5"}});
    }
    for (const key of input.renderCardKeys ?? []) {
      const entry = state.cardsMap[key];
      if (!entry) continue;
      const png = await renderCardFramePng(key, entry);
      media.push({
        kind: "card_render",
        label: `${entry.cardDesc.name || key} (${key})`,
        mimeType: "image/png",
        base64Data: png.base64Data,
        width: png.width,
        height: png.height,
        metadata: { cardKey: key },
      });
    }

    const mergedInspectionContext = await this.resolveMergedProjectGenerationContext(
      state.generationContext
    );
    const structured = {
      kind: "data-projectInspection" as const,
      projectId: this.ctx.projectId,
      headRevisionId: state.headRevisionId,
      totalProjectCards: Object.keys(state.cardsMap).length,
      matchingProjectCards,
      encounterSpec: state.encounterSpec ?? null,
      testKeys: Object.keys(state.testsMap ?? {}),
      availableArtBadges: Object.values(mergedInspectionContext.badges ?? {}).map((b) => ({
        badge: b.badge,
        cardKey: b.cardKey,
        sha256: b.sha256,
      })),
      ...(catalogueMatches ? { catalogueMatches } : {}),
      ...(analytics ? { analytics } : {}),
      ...(history ? { history } : {}),
    };

    return {
      summaryText: `Inspected project ${this.ctx.projectId}: ${matchingProjectCards.length}/${Object.keys(state.cardsMap).length} project cards matched${
        analytics
          ? ` (collectible: ${analytics.collectibleCards}, NWO common lint: ${analytics.nwoCommonComplexity.passed ? "PASSED" : "FLAGGED"})`
          : ""
      }.`,
      structured,
      ...(media.length > 0 ? { media } : {}),
    };
  }

  async upsertCards(
    rawInput: z.input<typeof upsertCardsInputSchema>
  ): Promise<SpellsourceToolOutput> {
    const { summary, cards, encounterSpec, testsMap } = upsertCardsInputSchema.parse(rawInput);
    const state = await this.ctx.getHeadState();
    const importedArtUrls = new Map<string, string>();
    const nextCardsMap: CardsMap = JSON.parse(JSON.stringify(state.cardsMap ?? {}));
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
        ...existing,
        cardKey: item.cardKey,
        cardDesc: check.normalizedCardDesc,
        dirtyDescriptionOnly: false,
      };

      const targetSlot = item.artSlot ?? "sprite";
      const normalizedFlip = item.flipOverride
        ? {
            ...item.flipOverride,
            overrideFlip:
              item.flipOverride.overrideFlip ??
              (typeof item.flipOverride.flipX === "boolean" || typeof item.flipOverride.flipY === "boolean"),
          }
        : undefined;
      if (item.assignBadgeOrArtHash) {
        if (parseWorkspaceArtPath(item.assignBadgeOrArtHash)) {
          const loaded = await readWorkspaceImagePngBytes(this.ctx, item.assignBadgeOrArtHash);
          if (!loaded) {
            throw new Error(`Workspace image not found: ${item.assignBadgeOrArtHash}`);
          }
          const stored = await storePrivateArt(this.ctx, loaded.pngBytes, `${item.cardKey}.png`);
          importedArtUrls.set(stored.sha256, stored.artUrl);
          updatedEntry = assignCardArt(updatedEntry, stored.sha256, targetSlot, normalizedFlip);
        } else {
          let badgeContext = state.generationContext;
          let badge = resolveSingleBadge(item.assignBadgeOrArtHash, badgeContext);
          if (!badge && !contentAddressedArtHash(item.assignBadgeOrArtHash)) {
            badgeContext = await this.resolveMergedProjectGenerationContext(
              state.generationContext
            );
            badge = resolveSingleBadge(item.assignBadgeOrArtHash, badgeContext);
          }
          const proposal =
            badge ??
            Object.values(badgeContext?.badges ?? {}).find(
              (b) => b.sha256 === item.assignBadgeOrArtHash
            );
          updatedEntry = assignCardArt(
            updatedEntry,
            proposal?.sha256 ?? item.assignBadgeOrArtHash,
            targetSlot,
            normalizedFlip
          );
        }
      } else if (normalizedFlip && targetSlot !== "statusIcon") {
        if (targetSlot === "battlefieldCardSprite") throw new Error("The pedestal layout does not support flipOverride.");
        const curArt = updatedEntry.cardDesc.art ?? {};
        updatedEntry = {
          ...updatedEntry,
          cardDesc: {
            ...updatedEntry.cardDesc,
            art: {
              ...curArt,
              [targetSlot]: {
                ...curArt[targetSlot],
                ...normalizedFlip,
              },
            },
          },
        };
      }
      if (updatedEntry.cardDesc.art) updatedEntry.cardDesc.art = playableCardArt(updatedEntry.cardDesc.art);
      if (typeof updatedEntry.cardDesc.art?.cardLayoutJson === "string" && updatedEntry.cardDesc.art.cardLayoutJson.trim()) {
        const compiledLayout = await compileCardLayoutJson(updatedEntry.cardDesc.art.cardLayoutJson);
        updatedEntry = {
          ...updatedEntry,
          cardDesc: {
            ...updatedEntry.cardDesc,
            art: {
              ...updatedEntry.cardDesc.art,
              cardLayoutJson: compiledLayout.compiledJson,
            },
          },
        };
      }
      nextCardsMap[item.cardKey] = updatedEntry;
      patches.push({
        op: existing ? "replace" : "add",
        path: `/cards_map/${escapeJsonPointerSegment(item.cardKey)}`,
        value: updatedEntry,
      });
    }

    const encounter = encounterSpec === undefined ? structuredClone(state.encounterSpec) : encounterSpec;
    assignClassIds(this.ctx.projectId, nextCardsMap, encounter, patches);
    const confirmation = await this.prepareArtChanges(state, nextCardsMap, importedArtUrls);
    if (confirmation) return confirmation;
    const result = await this.ctx.gqlClient.commitProjectPatch({
      projectId: this.ctx.projectId,
      expectedBaseRevisionId: state.headRevisionId,
      patches,
      proposedCardsMap: nextCardsMap,
      ...(encounterSpec !== undefined
        ? { encounterSpec: encounterSpec as RogueEncounterSpec | null }
        : {}),
      ...(testsMap !== undefined ? { testsMap: testsMap as TestsMap } : {}),
      source: "CHAT_TOOL",
      summary,
    });

    if (!result.ok) {
      const conflictPayload = {
        kind: "data-cardPatch" as const,
        status: "CONFLICT" as const,
        conflict: result.conflict,
        consistencyNotes,
      };
      return {
        summaryText: `Revision conflict while committing ${cards.length} card(s) on project ${this.ctx.projectId}.`,
        structured: conflictPayload,
      };
    }

    this.ctx.onRevisionProduced?.(result.revision.id);
    const committedMap = result.revision.cardsMap ?? nextCardsMap;
    const updatedCardKeys = cards.map((c) => c.cardKey);
    const { media, resources, webglCommands } = await this.buildCardArtifacts(
      committedMap,
      updatedCardKeys,
      result.revision.id
    );

    const structured = {
      kind: "data-cardPatch" as const,
      status: "COMMITTED" as const,
      revisionId: result.revision.id,
      revisionNumber: result.revision.revisionNumber,
      summary: result.revision.summary,
      updatedCardKeys,
      cardsMap: committedMap,
      consistencyNotes,
      webglCommands,
    };

    return {
      summaryText: `Committed revision #${result.revision.revisionNumber} (${result.revision.id}): ${summary} [${updatedCardKeys.join(", ")}].`,
      structured,
      media,
      resources,
      webglCommands,
    };
  }

  async patchProjectState(
    rawInput: z.input<typeof patchProjectStateInputSchema>
  ): Promise<SpellsourceToolOutput> {
    const input = patchProjectStateInputSchema.parse(rawInput);
    const state = await this.ctx.getHeadState();
    let workingState = {
      cardsMap: JSON.parse(JSON.stringify(state.cardsMap ?? {})) as CardsMap,
      encounterSpec: (state.encounterSpec
        ? JSON.parse(JSON.stringify(state.encounterSpec))
        : null) as RogueEncounterSpec | null,
      testsMap: JSON.parse(JSON.stringify(state.testsMap ?? {})) as TestsMap,
    };
    const affectedKeys = new Set<string>();
    const appliedPatches: Rfc6902PatchOp[] = [];

    if (input.replaceCardSlot) {
      const { oldCardKey, newCardKey, newCardDesc } = input.replaceCardSlot;
      if (workingState.cardsMap[oldCardKey] && oldCardKey !== newCardKey) {
        delete workingState.cardsMap[oldCardKey];
        appliedPatches.push({
          op: "remove",
          path: `/cards_map/${escapeJsonPointerSegment(oldCardKey)}`,
        });
      }
      const norm = validateAndNormalizeCardDesc(newCardKey, newCardDesc as AuthoringCardDesc);
      const newEntry: AuthoringCardEntry = {
        cardKey: newCardKey,
        cardDesc: norm.normalizedCardDesc,
        dirtyDescriptionOnly: false,
      };
      const hadNew = Boolean(workingState.cardsMap[newCardKey]);
      workingState.cardsMap[newCardKey] = newEntry;
      appliedPatches.push({
        op: hadNew ? "replace" : "add",
        path: `/cards_map/${escapeJsonPointerSegment(newCardKey)}`,
        value: newEntry,
      });
      affectedKeys.add(newCardKey);
    }

    if (input.patches && input.patches.length > 0) {
      workingState = applyProjectStatePatches(workingState, input.patches);
      for (const p of input.patches) {
        appliedPatches.push(p);
        const m = p.path.match(/^\/(?:cards_map|cardsMap)\/([^/]+)/);
        if (m) affectedKeys.add(m[1].replace(/~1/g, "/").replace(/~0/g, "~"));
      }
    }

    if (input.batchTransform) {
      const { filter, setFields, adjustManaCost, adjustAttack, adjustHp } = input.batchTransform;
      for (const [cardKey, entry] of Object.entries(workingState.cardsMap)) {
        if (filter && !matchesCardFilter(cardKey, entry.cardDesc, filter)) continue;
        const nextDesc: AuthoringCardDesc = {
          ...entry.cardDesc,
          ...setFields,
        };
        if (typeof adjustManaCost === "number" && typeof nextDesc.baseManaCost === "number") {
          nextDesc.baseManaCost = Math.max(0, nextDesc.baseManaCost + adjustManaCost);
        }
        if (typeof adjustAttack === "number" && typeof nextDesc.baseAttack === "number") {
          nextDesc.baseAttack = Math.max(0, nextDesc.baseAttack + adjustAttack);
        }
        if (typeof adjustHp === "number" && typeof nextDesc.baseHp === "number") {
          nextDesc.baseHp = Math.max(1, nextDesc.baseHp + adjustHp);
        }
        const norm = validateAndNormalizeCardDesc(cardKey, nextDesc);
        workingState.cardsMap[cardKey] = {
          ...entry,
          cardDesc: norm.normalizedCardDesc,
          dirtyDescriptionOnly: false,
        };
        appliedPatches.push({
          op: "replace",
          path: `/cards_map/${escapeJsonPointerSegment(cardKey)}`,
          value: workingState.cardsMap[cardKey],
        });
        affectedKeys.add(cardKey);
      }
    }

    // Re-normalize any cards touched via RFC 6902 patches
    const consistencyNotes: Record<string, { warnings: string[]; errors: string[] }> = {};
    for (const key of affectedKeys) {
      if (!workingState.cardsMap[key]) continue;
      const check = validateAndNormalizeCardDesc(key, workingState.cardsMap[key].cardDesc);
      let nextCardDesc = check.normalizedCardDesc;
      if (nextCardDesc.art) nextCardDesc.art = playableCardArt(nextCardDesc.art);
      if (typeof nextCardDesc.art?.cardLayoutJson === "string" && nextCardDesc.art.cardLayoutJson.trim()) {
        const compiledLayout = await compileCardLayoutJson(nextCardDesc.art.cardLayoutJson);
        nextCardDesc = {
          ...nextCardDesc,
          art: {
            ...nextCardDesc.art,
            cardLayoutJson: compiledLayout.compiledJson,
          },
        };
      }
      // GraphQL applies patches in preference to the preview map. Persist the
      // compiled layout and remove legacy pedestal aliases on the wire too.
      const rawArt = workingState.cardsMap[key].cardDesc.art;
      if (nextCardDesc.art && (nextCardDesc.art.cardLayoutJson !== rawArt?.cardLayoutJson || rawArt?.battlefieldCardSprite)) {
        appliedPatches.push({op: "add", path: `/cards_map/${escapeJsonPointerSegment(key)}/cardDesc/art`, value: nextCardDesc.art});
      }
      workingState.cardsMap[key] = {
        ...workingState.cardsMap[key],
        cardKey: key,
        cardDesc: nextCardDesc,
      };
      consistencyNotes[key] = { warnings: check.warnings, errors: check.errors };
    }

    assignClassIds(this.ctx.projectId, workingState.cardsMap, workingState.encounterSpec, appliedPatches);
    const confirmation = await this.prepareArtChanges(state, workingState.cardsMap);
    if (confirmation) return confirmation;
    const result = await this.ctx.gqlClient.commitProjectPatch({
      projectId: this.ctx.projectId,
      expectedBaseRevisionId: state.headRevisionId,
      patches: appliedPatches,
      proposedCardsMap: workingState.cardsMap,
      source: "CHAT_TOOL",
      summary: input.summary,
    });

    if (!result.ok) {
      return {
        summaryText: `Revision conflict while patching project ${this.ctx.projectId}.`,
        structured: {
          kind: "data-cardPatch" as const,
          status: "CONFLICT" as const,
          conflict: result.conflict,
          consistencyNotes,
        },
      };
    }

    this.ctx.onRevisionProduced?.(result.revision.id);
    const committedMap = result.revision.cardsMap ?? workingState.cardsMap;
    const renderKeys = Array.from(affectedKeys).filter((k) => Boolean(committedMap[k]));
    const { media, resources, webglCommands } = await this.buildCardArtifacts(
      committedMap,
      renderKeys,
      result.revision.id
    );

    const structured = {
      kind: "data-cardPatch" as const,
      status: "COMMITTED" as const,
      revisionId: result.revision.id,
      revisionNumber: result.revision.revisionNumber,
      summary: result.revision.summary,
      updatedCardKeys: Array.from(affectedKeys),
      cardsMap: committedMap,
      encounterSpec: result.revision.encounterSpec ?? workingState.encounterSpec,
      testsMap: result.revision.testsMap ?? workingState.testsMap,
      consistencyNotes,
      webglCommands,
    };

    return {
      summaryText: `Patched project state -> revision #${result.revision.revisionNumber}: ${input.summary}.`,
      structured,
      media,
      resources,
      webglCommands,
    };
  }

  async validateAndTestCards(
    rawInput: z.input<typeof validateAndTestCardsInputSchema>
  ): Promise<SpellsourceToolOutput> {
    const { fuzzGames, groovyOrJavaTest, customSpellExperiment } =
      validateAndTestCardsInputSchema.parse(rawInput);
    const state = await this.ctx.getHeadState();
    const testsMap: TestsMap = { ...state.testsMap };
    const resources: SpellsourceResourceAttachment[] = [];

    if (groovyOrJavaTest) {
      testsMap[groovyOrJavaTest.testKey] = {
        testKey: groovyOrJavaTest.testKey,
        language: groovyOrJavaTest.language,
        source: groovyOrJavaTest.source,
      };
      resources.push({
        uri: `spellsource://projects/${this.ctx.projectId}/tests/${encodeURIComponent(groovyOrJavaTest.testKey)}.${
          groovyOrJavaTest.language === "GROOVY" ? "groovy" : "java"
        }`,
        mimeType: groovyOrJavaTest.language === "GROOVY" ? "text/x-groovy" : "text/x-java",
        text: groovyOrJavaTest.source,
      });


    }

    const report = await this.ctx.sandboxClient.validateAndTestCards({
      cardsMap: state.cardsMap,
      testsMap,
      fuzzGames: fuzzGames ?? 5,
    });

    let spellExperimentReport;
    if (customSpellExperiment) {
      spellExperimentReport = await this.ctx.sandboxClient.compileCustomSpellExperiment({
        cardsMap: state.cardsMap,
        ...customSpellExperiment,
      });
      resources.push({
        uri: `spellsource://projects/${this.ctx.projectId}/experiments/${encodeURIComponent(
          customSpellExperiment.spellClassName
        )}.${customSpellExperiment.language === "GROOVY" ? "groovy" : "java"}`,
        mimeType: customSpellExperiment.language === "GROOVY" ? "text/x-groovy" : "text/x-java",
        text: customSpellExperiment.spellSource,
      });
    }

    if (typeof this.ctx.quotaManager?.recordUsage === "function") {
      await this.ctx.quotaManager.recordUsage(this.ctx.gqlClient, {
        userSub: this.ctx.userSub,
        projectId: this.ctx.projectId,
        kind: "SANDBOX_EXEC",
        modelOrQueue: report.sandboxBackend,
        sandboxMs: report.durationMs + (spellExperimentReport?.durationMs ?? 0),
      });
    }

    let testedRevisionId = state.headRevisionId;
    if (report.status === "PASSED" && groovyOrJavaTest?.commitToProject) {
      const committed = await this.ctx.gqlClient.commitProjectPatch({
        projectId: this.ctx.projectId, expectedBaseRevisionId: state.headRevisionId, patches: [],
        testsMap: { [groovyOrJavaTest.testKey]: testsMap[groovyOrJavaTest.testKey] },
        source: "CHAT_TOOL", summary: `Saved passing test ${groovyOrJavaTest.testKey}`,
      });
      if (!committed.ok) throw new Error("The tests passed, but the project could not save the regression test.");
      testedRevisionId = committed.revision.id;
      this.ctx.onRevisionProduced?.(testedRevisionId);
    }
    const structured = {
      kind: "data-testReport" as const,
      revisionId: testedRevisionId,
      report,
      ...(spellExperimentReport ? { customSpellExperiment: spellExperimentReport } : {}),
    };

    return {
      summaryText: `Sandbox verification ${report.status} (${report.testAssertions.filter((t) => t.passed).length}/${
        report.testAssertions.length
      } assertions passed${
        spellExperimentReport
          ? `, custom Spell ${spellExperimentReport.spellClassName}: ${spellExperimentReport.status}`
          : ""
      }).`,
      structured,
      ...(resources.length > 0 ? { resources } : {}),
    };
  }

  private async resolveConditioningReferences(
    input: Pick<
      z.infer<typeof artVariationsInputSchema>,
      | "brief"
      | "referenceBadge"
      | "referenceUrl"
      | "autoGroundReference"
      | "groundingQuery"
      | "groundingSource"
    >,
    generationContext: GenerationContextJson,
    view: "front-facing" | "2:1 dimetric"
  ): Promise<{
    referenceArtHash?: string;
    privateProp?: Buffer;
    privatePropIsSprite?: boolean;
    groundedReferences: GroundedReferenceItem[];
  }> {
    const mergedContext = await this.resolveMergedProjectGenerationContext(generationContext);
    const proposals = Object.values(mergedContext.badges ?? {});
    const referenceHash = (reference?: string) => {
      if (!reference?.trim()) return undefined;
      const value = reference.trim();
      if (/^[a-f0-9]{64}$/i.test(value)) return value.toLowerCase();
      const entry = mergedContext.badges?.[value.toUpperCase()];
      if (!entry) throw new Error(`Unknown art reference: ${value}`);
      return entry.sha256;
    };

    let referenceArtHash = referenceHash(input.referenceBadge);
    let privateProp = await privateArtBytes(
      this.ctx,
      proposals.find((p) => p.sha256 === referenceArtHash)?.artUrl
    );
    let privatePropIsSprite: boolean | undefined = privateProp ? true : undefined;

    if (!referenceArtHash && !privateProp && input.referenceUrl) {
      const hashFromUrl = contentAddressedArtHash(input.referenceUrl);
      if (hashFromUrl) {
        referenceArtHash = hashFromUrl;
      } else {
        privateProp = await privateArtBytes(this.ctx, input.referenceUrl);
        if (!privateProp) {
          throw new Error(`Reference image URL unavailable: ${input.referenceUrl}`);
        }
        const meta = await sharp(privateProp, { limitInputPixels: 16_777_216 }).metadata();
        privatePropIsSprite = Boolean(
          meta.width && meta.height && meta.width <= 192 && meta.height <= 192
        );
      }
    }

    const groundedReferences: GroundedReferenceItem[] = [];
    if (
      !referenceArtHash &&
      !privateProp &&
      (input.autoGroundReference === true || Boolean(input.groundingQuery?.trim()))
    ) {
      const grounded = await retrieveGroundedReferences(this.ctx, {
        query: input.groundingQuery?.trim() || input.brief,
        source: input.groundingSource ?? "auto",
        view,
        limit: 2,
      });
      for (const item of grounded) {
        const { bytes, ...publicMeta } = item;
        groundedReferences.push(publicMeta);
        if (!privateProp && !referenceArtHash && item.role === "prop") {
          if (item.source === "spellsource") {
            referenceArtHash = item.sha256;
          } else {
            privateProp = Buffer.from(bytes);
            privatePropIsSprite = item.isPixelSprite;
          }
        }
      }
      if (!privateProp && !referenceArtHash && grounded[0]) {
        const first = grounded[0];
        if (first.source === "spellsource") {
          referenceArtHash = first.sha256;
        } else {
          privateProp = Buffer.from(first.bytes);
          privatePropIsSprite = first.isPixelSprite;
        }
      }
    }

    return {
      referenceArtHash,
      privateProp,
      privatePropIsSprite,
      groundedReferences,
    };
  }

  private artWriteChain: Promise<unknown> = Promise.resolve();

  private serializeArtWrite<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.artWriteChain.then(fn, fn);
    this.artWriteChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  // Art edits preserve the rest of the card exactly, including its scripts,
  // rules, and visuals in other slots. Never create a placeholder card.
  private async commitCardArt(
    state: ProjectHeadState,
    edits: CardsMap,
    summary: string,
    urls?: Map<string, string>,
    destinations?: ArtworkDestination[],
    animations: Buffer[] = [],
  ) {
    const next = {...state.cardsMap, ...edits};
    const confirmation = await this.prepareArtChanges(state, edits, urls, destinations);
    if (confirmation) return {confirmation} as const;
    if (animations.length) {
      const {storeContentAddressedAseprite} = await import("../../../lib/s3-storage");
      for (const bytes of animations) await storeContentAddressedAseprite(bytes);
    }
    const result = await this.ctx.gqlClient.commitProjectPatch({
      projectId: this.ctx.projectId, expectedBaseRevisionId: state.headRevisionId,
      patches: Object.entries(edits).map(([key, value]) => ({
        op: "replace" as const, path: `/cards_map/${escapeJsonPointerSegment(key)}`, value,
      })),
      proposedCardsMap: next, source: "CHAT_TOOL", summary,
    });
    if (result.ok) this.ctx.onRevisionProduced?.(result.revision.id);
    return {result} as const;
  }

  // Keep image jobs parallel. Serialize only the read/check/write of the
  // project head so all the cards generated in one turn reach the next match.
  private async applyGeneratedSprites<T extends object>(
    output: SpellsourceToolOutput<T>,
    items: GeneratedSprite[],
    {artSlot = "sprite", previewOnly}: SpriteTarget,
  ): Promise<SpellsourceToolOutput<T & Partial<SpriteApplication>>> {
    const targets = items.flatMap(item => item.cardKey ? [{
      item, assignment: {cardKey: item.cardKey, source: item.badge || item.sha256, artSlot},
    }] : []);
    if (!targets.length) return output;
    const receipt: SpriteApplication = {applied: [], notApplied: []};
    const counts = new Map<string, number>();
    for (const {assignment: {cardKey}} of targets) counts.set(cardKey, (counts.get(cardKey) ?? 0) + 1);
    const candidates = targets.filter(({assignment}) => {
      if (!previewOnly && counts.get(assignment.cardKey) === 1) return true;
      receipt.notApplied.push({...assignment, reason: previewOnly ? "preview" : "alternatives"});
      return false;
    });
    if (candidates.length) await this.serializeArtWrite(async () => {
      const state = await this.ctx.getHeadState();
      const keys = candidates.map(c => c.assignment.cardKey).filter(key => Object.hasOwn(state.cardsMap, key));
      const destinations = await this.artworkDestinations(state, state.cardsMap, keys);
      const drafts = candidates.filter(({assignment}) => {
        const destination = destinations.find(d => d.cardKey === assignment.cardKey);
        if (destination?.publication === "unpublished") return true;
        receipt.notApplied.push({...assignment, reason: destination?.publication ?? "missing_card"});
        return false;
      });
      if (!drafts.length) return;
      const animations: Buffer[] = [];
      const edits: CardsMap = Object.create(null);
      for (const {item, assignment} of drafts) {
        const {cardKey} = assignment;
        const source = item.layered;
        if (source?.animated) {
          animations.push(source.bytes);
          assignment.source = `/art/${createHash("sha256").update(source.bytes).digest("hex")}.aseprite`;
        }
        const edited = assignCardArt(state.cardsMap[cardKey], source?.animated ? assignment.source : item.sha256, artSlot);
        if (artSlot === "sprite" && source) {
          edited.asepriteBase64 = source.bytes.toString("base64");
          edited.asepriteUri = null;
        }
        if (canonicalJsonStringify(edited) === canonicalJsonStringify(state.cardsMap[cardKey])) {
          receipt.applied.push(assignment);
          receipt.revisionId = state.headRevisionId;
        } else {
          edits[cardKey] = edited;
        }
      }
      const keysToWrite = Object.keys(edits);
      if (!keysToWrite.length) return;
      const {result} = await this.commitCardArt(state, edits,
        `Applied ${artSlot} artwork to ${keysToWrite.join(", ")}`,
        new Map(drafts.map(({item}) => [item.sha256, item.artUrl])), destinations, animations);
      if (result?.ok) {
        receipt.revisionId = result.revision.id;
        receipt.applied = drafts.map(d => d.assignment);
        output.webglCommands = (await this.buildCardArtifacts(edits, keysToWrite, result.revision.id)).webglCommands;
      } else {
        const reason = result ? "conflict" : "preview";
        receipt.notApplied.push(...drafts.filter(d => Object.hasOwn(edits, d.assignment.cardKey)).map(({assignment}) => ({...assignment, reason})));
      }
    });
    const applied = receipt.applied.map(a => a.cardKey).join(", ");
    const skipped = receipt.notApplied.map(a => `${a.source} → ${a.cardKey} (${a.reason})`).join(", ");
    return {
      ...output,
      summaryText: [output.summaryText, applied && `Applied ${artSlot} to ${applied} on revision ${receipt.revisionId}.`,
        skipped && `Left ${skipped} unassigned.`].filter(Boolean).join(" "),
      structured: {...output.structured, ...receipt},
    };
  }

  private async submitArtBatchInParallel(
    baseReq: Parameters<typeof submitArtPrompt>[0],
    count: number,
    baseSeed: number,
    setCard?: Parameters<typeof submitArtPrompt>[1],
    privateSink?: Parameters<typeof submitArtPrompt>[2],
    privateProp?: Buffer
  ) {
    if (count <= 1) {
      return submitArtPrompt(
        { ...baseReq, seed: String(baseSeed), batchSize: 1 },
        setCard,
        privateSink,
        privateProp
      );
    }
    const stageRank: Record<string, number> = {
      waiting: 0,
      loading: 1,
      drawing: 2,
      finishing: 3,
      saving: 4,
    };
    const slotProgress: Array<ArtProgress | undefined> = Array.from({ length: count }, () => undefined);
    let completedSlots = 0;
    const emitAggregated = () => {
      if (!baseReq.onProgress) return;
      const active = slotProgress.filter((p): p is ArtProgress => Boolean(p));
      if (!active.length) return;
      const best = active.reduce((acc, cur) =>
        (stageRank[cur.stage ?? "waiting"] ?? 0) >= (stageRank[acc.stage ?? "waiting"] ?? 0)
          ? cur
          : acc
      );
      const drawingSlots = active.filter((p) => typeof p.step === "number" && typeof p.steps === "number");
      const aggStep = drawingSlots.length
        ? drawingSlots.reduce((s, p) => s + (p.step ?? 0), 0)
        : best.step;
      const aggSteps = drawingSlots.length
        ? drawingSlots.reduce((s, p) => s + (p.steps ?? 0), 0)
        : best.steps;
      baseReq.onProgress({
        stage: best.stage,
        ...(typeof aggStep === "number" && typeof aggSteps === "number" && aggSteps > 0
          ? { step: aggStep, steps: aggSteps }
          : {}),
        done: Math.min(completedSlots, count - 1),
        total: count,
      });
    };

    const jobs = await Promise.all(
      Array.from({ length: count }, async (_, idx) => {
        const slotSeed = ((baseSeed + idx * 7919) % 900_000_000) + 10_000;
        const res = await submitArtPrompt(
          {
            ...baseReq,
            seed: String(slotSeed),
            batchSize: 1,
            onProgress: (p) => {
              slotProgress[idx] = p;
              emitAggregated();
            },
          },
          undefined,
          privateSink,
          privateProp
        );
        completedSlots += 1;
        emitAggregated();
        return { res, slotSeed };
      })
    );

    const failed = jobs.find(({ res }) => res.status === "FAILED");
    if (failed) {
      return failed.res;
    }
    return {
      jobId: jobs.map(({ res }) => res.jobId).join(","),
      status: "COMPLETED" as const,
      prompt: jobs[0]?.res.prompt,
      urls: jobs.flatMap(({ res }) => res.urls),
      items: jobs.flatMap(({ res, slotSeed }) =>
        (res.items ?? []).map((it) => ({ ...it, seed: it.seed ?? slotSeed }))
      ),
    };
  }

  private async runArtSeriesInternal(
    input: z.infer<typeof artVariationsInputSchema> & {batchSize: number},
    generationContext: GenerationContextJson,
    setCardKey?: string,
    reusePending = false,
    { abortSignal, onProgress }: ToolRunOptions = {}
  ) {
    const cardKey = setCardKey ?? input.cardKey;
    const view = this.ctx.dimetricView ? "2:1 dimetric" : input.view;
    const lease = await this.ctx.quotaManager.acquireLease(
      this.ctx.userSub,
      "ART_JOB",
      input.batchSize,
      true,
      abortSignal
    );
    try {
      const {
        referenceArtHash,
        privateProp,
        privatePropIsSprite,
        groundedReferences,
      } = await this.resolveConditioningReferences(input, generationContext, view);
      let paletteColors: string[] = [];
      if (input.paletteName) {
        const {structured} = await this.authorPalette({operation: "list"});
        const palette = structured.palettes.find(p => p.name === input.paletteName!.toLowerCase());
        if (!palette) throw new Error("Unknown palette: " + input.paletteName);
        paletteColors = palette.colors;
      }

      const rawBrief = input.brief.trim();
      const directPrompt =
        rawBrief.length >= 2 && rawBrief.startsWith("`") && rawBrief.endsWith("`") && !rawBrief.slice(1, -1).includes("`")
          ? rawBrief.slice(1, -1).trim()
          : rawBrief;
      const promptText = [
        directPrompt,
        paletteColors.length ? "Palette: " + paletteColors.join(", ") : undefined,
      ]
        .filter(Boolean)
        .join(" ");
      const baseSeed = Math.floor(Math.random() * 900_000_000) + 10_000;
      const modelUri = artModelUri;
      const projection = view === "2:1 dimetric" ? "iso_2to1" : "orthogonal";
      const job = await this.submitArtBatchInParallel(
        {
          positiveText: promptText,
          negativeText: "",
          seed: String(baseSeed),
          batchSize: 1,
          backgroundSource: input.backgroundSource,
          projection,
          referenceArtHash,
          privatePropIsSprite,
          modelUri,
          projectId: this.ctx.projectId,
          userSub: this.ctx.userSub,
          accessToken: this.ctx.accessToken,
          timeoutMs: WORKSHOP_ART_TIMEOUT_MS,
          abortSignal,
          onProgress,
        },
        input.batchSize,
        baseSeed,
        reusePending && cardKey ? { threadId: this.ctx.threadId, cardKey } : undefined,
        (bytes) => storePrivateArt(this.ctx, bytes),
        privateProp
      );
      if (job.status === "FAILED") throw new Error(job.error || "Art generation failed");
      const primaryJobId = job.jobId.split(",")[0] ?? job.jobId;
      const rawItems: Omit<ArtVariationBadgeEntry, "badge">[] = (job.items ?? []).map(
        (item, idx) => ({
          ...(cardKey ? { cardKey, renderJobId: primaryJobId } : {}),
          ...(setCardKey && !input.previewOnly ? {setPortrait:true} : {}),
          sha256: item.sha256,
          artUrl: item.url || `/art/${item.sha256}.png`,
          preview8xUrl: item.preview8xUrl,
          prompt: job.prompt ?? promptText,
          seed: item.seed ?? baseSeed + idx,
          modelUri,
          projection,
          backgroundSource: input.backgroundSource,
          rankScore: item.rankScore,
          width: item.width,
          height: item.height,
          scale: item.scale,
          createdAt: new Date().toISOString(),
        })
      );
      if (!rawItems.length) throw new Error("Art worker returned no image assets");

      const { nextContext, allocated, seriesPrefix } = await this.serializeArtWrite(() =>
        this.ctx.gqlClient.appendArtSeries(this.ctx.threadId, rawItems)
      );
      await this.ctx.onGenerationContextUpdated(nextContext);

      await this.ctx.quotaManager.recordUsage(this.ctx.gqlClient, {
        userSub: this.ctx.userSub,
        projectId: this.ctx.projectId,
        kind: "ART_GEN",
        modelOrQueue: modelUri,
        gpuImages: allocated.length,
        idempotencyKey: job.jobId,
      });

      const media: SpellsourceMediaAttachment[] = [];
      for (const item of allocated) {
        const pixels = uploadedFile(item.artUrl) ? "" : await generatedArtBytes(item.sha256);
        media.push({
          kind: "pixel_art",
          label: `Badge ${item.badge} (${item.sha256.slice(0, 8)})`,
          mimeType: "image/png",
          base64Data: pixels,
          url: item.artUrl,
          width: item.width,
          height: item.height,
          metadata: { badge: item.badge, sha256: item.sha256, cardKey: item.cardKey },
        });
      }

      return {
        structured: {
          kind: "data-artGrid" as const,
          seriesPrefix,
          prompt: job.prompt ?? promptText,
          modelUri,
          view,
          backgroundSource: input.backgroundSource,
          items: allocated,
          ...(groundedReferences.length > 0 ? { groundedReferences } : {}),
        },
        media,
      };
    } finally {
      await lease.release();
    }
  }

  async searchReferenceArt(
    raw: z.input<typeof searchReferenceArtInputSchema>
  ): Promise<SpellsourceToolOutput> {
    const input = searchReferenceArtInputSchema.parse(raw);
    const view = this.ctx.dimetricView ? "2:1 dimetric" : input.view;
    const grounded = await retrieveGroundedReferences(this.ctx, {
      query: input.query,
      source: input.source,
      view,
      limit: input.limit,
    });
    const items: GroundedReferenceItem[] = grounded.map(({ bytes: _bytes, ...meta }) => meta);
    const media: SpellsourceMediaAttachment[] =
      input.includeImages === false
        ? []
        : grounded.map((item) => ({
            kind: item.isPixelSprite ? "pixel_art" : "vfx_preview",
            label: `${item.title} (${item.source} ${item.role} reference)`,
            mimeType: "image/png",
            base64Data: item.bytes.toString("base64"),
            url: item.artUrl,
            width: item.width,
            height: item.height,
            metadata: {
              source: item.source,
              role: item.role,
              sha256: item.sha256,
              artUrl: item.artUrl,
            },
          }));
    return {
      summaryText: items.length
        ? `Retrieved ${items.length} visual reference(s) for "${input.query}": ${items
            .map((i) => `${i.title} [${i.source}/${i.role}]`)
            .join(", ")}.`
        : `No visual references matched "${input.query}".`,
      structured: {
        kind: "data-referenceArt" as const,
        query: input.query,
        source: input.source,
        items,
      },
      ...(media.length > 0 ? { media } : {}),
    };
  }

  async saveGeneratedArt(raw: z.input<typeof saveGeneratedArtInputSchema>): Promise<SpellsourceToolOutput> {
    const {source, filename} = saveGeneratedArtInputSchema.parse(raw);
    const confirmation = await this.confirmArtwork({operation:"save",source,filename});
    if (confirmation) return confirmation;
    const {generationContext} = await this.ctx.getHeadState();
    const mergedSaveContext = await this.resolveMergedProjectGenerationContext(generationContext);
    const proposal = mergedSaveContext.badges?.[source.toUpperCase()];
    let bytes = await privateArtBytes(this.ctx, proposal?.artUrl ?? source);
    if (!bytes && proposal) bytes = Buffer.from(await generatedArtBytes(proposal.sha256), "base64");
    if (!bytes?.length) throw new Error("Choose a generated image from this conversation.");
    const {width, height} = await sharp(bytes).metadata();
    const {artUrl, sha256} = await storePrivateArt(this.ctx, bytes, filename);
    const file = uploadedFile(artUrl)!;
    await this.ctx.gqlClient.registerArtAsset({
      projectId: this.ctx.projectId, privateUploadName: file.name,
      entry: {...proposal, sha256, artUrl, width, height, scale: proposal?.scale ?? 1,
        badge: proposal?.badge ?? "", modelUri: proposal?.modelUri ?? artModelUri,
        prompt: proposal?.prompt ?? "", seed: proposal?.seed ?? 0, createdAt: new Date().toISOString()},
    });
    return {summaryText: "Saved " + filename, structured: {kind: "data-savedArtwork", filename, url: artUrl}};
  }

  async inspectComfy(raw: z.input<typeof inspectComfyInputSchema>): Promise<SpellsourceToolOutput> {
    const catalogue = await comfyCatalogue({
      accessToken: this.ctx.accessToken,
      forceRefresh: Boolean(raw?.refresh),
    });
    return { summaryText: "Image service details.", structured: inspectComfy(catalogue, raw) };
  }

  async runComfyWorkflow(raw: z.input<typeof runComfyInputSchema>, options?: ToolRunOptions): Promise<SpellsourceToolOutput> {
    let catalogue = await comfyCatalogue({ accessToken: this.ctx.accessToken });
    const board = raw.preset === "krea2-battlefield" && raw.layoutPath ?
      await readBoardGuide(this.ctx, raw.layoutPath) : undefined;
    let prepared: ReturnType<typeof prepareComfyRun>;
    try {
      prepared = prepareComfyRun(raw, catalogue, board?.layout);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      const mayNeedFreshCatalogue =
        Boolean(board || raw.lora || raw.loraRun || raw.loraStep !== undefined || raw.workflow) &&
        /not installed|not one of.*\.safetensors/i.test(msg);
      if (!mayNeedFreshCatalogue) throw err;
      catalogue = await comfyCatalogue({
        accessToken: this.ctx.accessToken,
        forceRefresh: true,
      });
      prepared = prepareComfyRun(raw, catalogue, board?.layout);
    }
    const { graph, images = {}, outputs, brief, batchSize, cardKey, particleSize } = prepared;
    const mergedComfyContext = board ? undefined
      : await this.resolveMergedProjectGenerationContext((await this.ctx.getHeadState()).generationContext);
    const references = board ? {ref0:board.ref0} : Object.fromEntries(await Promise.all(Object.entries(images).map(async ([id, reference]) => {
      const encode = (bytes: Buffer, sprite = false) => particleSize
        ? particleGuide(bytes, particleSize, String(graph.native.inputs.background_hex))
        : comfyReference(bytes, sprite);
      if (reference === "attached") {
        if (!this.ctx.attachedImageReference) throw new Error("The designer has not attached a picture.");
        const ref = this.ctx.attachedImageReference;
        const bytes = ref.startsWith("data:") ? Buffer.from(ref.split(",")[1], "base64") : await privateArtBytes(this.ctx, ref);
        if (!bytes) throw new Error("The attached image is unavailable.");
        return [id, await encode(bytes)] as const;
      }
      const guide = particleSize ? await readWorkspaceArtBytes(this.ctx, reference) : undefined;
      if (guide) return [id, await encode(guide.bytes)] as const;
      const proposal = mergedComfyContext?.badges?.[reference.toUpperCase()];
      const bytes = await privateArtBytes(this.ctx, proposal?.artUrl ?? reference)
        ?? (proposal ? Buffer.from(await generatedArtBytes(proposal.sha256), "base64") : undefined);
      if (!bytes?.length) throw new Error(`Image ${id}: choose a variation badge or a picture from this chat.`);
      return [id, await encode(bytes, Boolean(proposal))] as const;
    })));

    const lease = await this.ctx.quotaManager.acquireLease(this.ctx.userSub, "ART_JOB", Math.max(outputs.length, batchSize ?? 1), true, options?.abortSignal);
    try {
      const run = await runComfyGraph(graph, references, outputs, {
        accessToken: this.ctx.accessToken, signal: options?.abortSignal, onProgress: options?.onProgress,
      });
      const models = Object.values(graph).flatMap(node => typeof node.inputs.unet_name === "string" ? [node.inputs.unet_name] : []);
      const adapter = pixelAdapter(graph);
      const seed = Object.values(graph).map(node => node.inputs.seed ?? node.inputs.noise_seed).find(value => typeof value === "number");
      const sprites: Omit<ArtVariationBadgeEntry, "badge">[] = [];
      const particles: ParticleCandidate[] = [];
      const urls: string[] = [];
      const warnings: string[] = [];
      if (board) {
        const [picture] = run.pictures;
        if (run.pictures.length !== 1 || typeof seed !== "number") throw new Error("Expected one seeded battlefield.");
        await this.ctx.quotaManager.recordUsage(this.ctx.gqlClient, {userSub:this.ctx.userSub, projectId:this.ctx.projectId,
          kind:"ART_GEN", modelOrQueue:models.join(", ").slice(0, 200), gpuImages:1, idempotencyKey:run.id});
        const lora = String(graph.adapter.inputs.lora_name);
        const saved = await saveBoard(this.ctx, board.layout, picture.bytes, {seed, lora, prompt:String(graph.positive.inputs.prompt)});
        return {
          summaryText: "Battlefield ready for inspection. Use its manifestPath and optional luauPath in manage_game_session start_match with a fitting scenario.",
          structured: {kind:"data-comfyArt", prompt:brief, ...saved, seed, lora, items:[], urls:[]},
          media: [{kind:"pixel_art", label:brief, mimeType:"image/png", width:saved.width, height:saved.height,
            base64Data:picture.bytes.toString("base64")}],
        };
      }
      for (const picture of run.pictures) {
        if (particleSize) {
          const particle = await finishParticle(picture.bytes, particleSize, (bytes, name) => storePrivateArt(this.ctx, bytes, name));
          particles.push(particle);
          if (particle.pngUrl) urls.push(particle.pngUrl);
          continue;
        }
        const { sha256, artUrl } = await storePrivateArt(this.ctx, picture.bytes, picture.kind === "pixel_art" ? "generated-art.png" : "concept-art.png");
        if (picture.kind === "concept_art") {
          urls.push(artUrl);
          continue;
        }
        if (picture.opaque) warnings.push("A sprite kept its background. Describe a flat background in a color the subject does not use.");
        sprites.push({ sha256, artUrl, ...(cardKey ? { cardKey } : {}), prompt: brief, seed: typeof seed === "number" ? seed : 0, renderJobId: run.id,
          modelUri: adapter?.modelUri ?? (models.some(model => model.startsWith("flux3")) ? artModelUri : models[0] ?? ""), scale: adapter?.scale ?? 8,
          width: picture.width, height: picture.height, rankScore: picture.rankScore, createdAt: new Date().toISOString() });
      }
      let items: ArtVariationBadgeEntry[] = [];
      if (sprites.length) {
        const series = await this.serializeArtWrite(() => this.ctx.gqlClient.appendArtSeries(this.ctx.threadId, sprites));
        await this.ctx.onGenerationContextUpdated(series.nextContext);
        items = series.allocated;
      }
      await this.ctx.quotaManager.recordUsage(this.ctx.gqlClient, { userSub: this.ctx.userSub, projectId: this.ctx.projectId,
        kind: "ART_GEN", modelOrQueue: models.join(", ").slice(0, 200), gpuImages: run.pictures.length, idempotencyKey: run.id });
      if (particleSize) {
        const {data, info} = await particleProof(run.pictures.map(p => p.bytes));
        return {
          summaryText: `${urls.length} of ${particles.length} particles fit within ${particleSize}×${particleSize}. Inspect the strip left to right. Use a fit pngUrl as a 1×1 clip or edit the workspace copy at 1×.`,
          structured: {kind: "data-comfyArt", prompt: brief, items, urls, particles, particleSize, seed, lora: graph.adapter.inputs.lora_name},
          media: [{kind: "pixel_art", label: "Krea particle candidates in batch order at 8×", mimeType: "image/png",
            width: info.width, height: info.height, base64Data: data.toString("base64")}],
        };
      }
      const activeLora =
        typeof graph.adapter?.inputs?.lora_name === "string"
          ? graph.adapter.inputs.lora_name
          : undefined;
      return await this.applyGeneratedSprites({
        summaryText: [items.length && `Made pixel art ${items.map(item => item.badge).join(", ")}.`,
          urls.length && `Made ${urls.length} concept ${urls.length === 1 ? "picture" : "pictures"}.`, ...new Set(warnings)].filter(Boolean).join(" "),
        structured: {
          kind: "data-comfyArt",
          prompt: brief,
          items,
          urls,
          ...(activeLora ? { lora: activeLora } : {}),
          ...(run.texts.length ? { texts: run.texts } : {}),
        },
      }, items, prepared);
    } finally {
      await lease.release();
    }
  }

  async generateCardArtVariations(
    rawInput: z.input<typeof artVariationsInputSchema>,
    options?: ToolRunOptions
  ): Promise<SpellsourceToolOutput> {
    const parsed = artVariationsInputSchema.parse(rawInput);
    const input = {...parsed, batchSize: parsed.batchSize ?? (parsed.cardKey ? 1 : 4)};
    const { cardsMap, generationContext } = await this.ctx.getHeadState();
    const isConceptReference =
      input.referenceOnly === true ||
      input.purpose === "effect_concept" ||
      input.purpose === "vfx_concept" ||
      input.purpose === "reference_only";
    if (isConceptReference) {
      if (input.cardKey && !cardsMap?.[input.cardKey]) throw new Error("Unknown project card: " + input.cardKey);
      const {userUploadStore} = await import("../user-files");
      const store = userUploadStore(this.ctx.userSub, this.ctx.accessToken ?? "");
      const lease = await this.ctx.quotaManager.acquireLease(this.ctx.userSub, "ART_JOB", input.batchSize, true, options?.abortSignal);
      try {
        const mergedConceptContext = await this.resolveMergedProjectGenerationContext(
          generationContext
        );
        if (
          input.referenceBadge &&
          !mergedConceptContext.badges?.[input.referenceBadge.toUpperCase()]
        ) {
          throw new Error("Unknown concept reference badge: " + input.referenceBadge);
        }
        const {
          referenceArtHash,
          privateProp,
          privatePropIsSprite,
          groundedReferences,
        } = await this.resolveConditioningReferences(
          input,
          generationContext,
          this.ctx.dimetricView ? "2:1 dimetric" : input.view
        );
        let brief = input.brief;
        if (input.conceptPhase) {
          const phaseLabel = input.conceptPhase.replace(/_/g, " ");
          if (!brief.toLowerCase().includes(phaseLabel)) {
            brief = `${phaseLabel} keyframe: ${brief}`;
          }
        }
        if (input.paletteName) {
          const {structured} = await this.authorPalette({operation: "list"});
          const palette = structured.palettes.find(p => p.name === input.paletteName!.toLowerCase());
          if (!palette) throw new Error("Unknown palette: " + input.paletteName);
          brief += " Palette: " + palette.colors.join(", ");
        }
        const conceptBaseSeed = Math.floor(Math.random() * 900_000_000) + 10_000;
        const result = await this.submitArtBatchInParallel({
          positiveText: brief, negativeText: "", seed: String(conceptBaseSeed), batchSize: 1,
          referenceArtHash,
          privatePropIsSprite,
          backgroundSource: input.backgroundSource, modelUri: artModelUri,
          projection: input.view === "2:1 dimetric" ? "iso_2to1" : "orthogonal",
          projectId: this.ctx.projectId, userSub: this.ctx.userSub, timeoutMs: WORKSHOP_ART_TIMEOUT_MS,
          accessToken: this.ctx.accessToken, abortSignal: options?.abortSignal, onProgress: options?.onProgress,
        }, input.batchSize, conceptBaseSeed, undefined, async bytes => {
          const {name} = await store.put("effect-concept.png", bytes);
          return {sha256: name.slice(0, 64), artUrl: uploadUrl(this.ctx.userSub, name)};
        }, privateProp);
        if (result.status !== "COMPLETED" || !result.urls.length) throw new Error(result.error || "Effect concept generation did not finish");
        await this.ctx.quotaManager.recordUsage(this.ctx.gqlClient, {userSub: this.ctx.userSub, projectId: this.ctx.projectId,
          kind: "ART_GEN", modelOrQueue: artModelUri, gpuImages: result.urls.length, idempotencyKey: result.jobId});
        const effectivePurpose = input.purpose && input.purpose !== "card_sprite" ? input.purpose : "reference_only";
        return {
          summaryText: "Generated private effect concept frames.",
          structured: {
            kind: "data-effectConcept",
            purpose: effectivePurpose,
            referenceOnly: true,
            ...(input.cardKey ? { cardKey: input.cardKey } : {}),
            ...(input.conceptPhase ? { conceptPhase: input.conceptPhase } : {}),
            ...(groundedReferences.length > 0 ? { groundedReferences } : {}),
            prompt: result.prompt ?? brief,
            urls: result.urls,
          },
          media: result.urls.map((url, i) => ({
            kind: "vfx_preview",
            label: (input.conceptPhase ? input.conceptPhase.replace(/_/g, " ") : "Effect concept") + " " + (i + 1),
            mimeType: "image/png",
            url,
            base64Data: "",
          })),
        };
      } finally {
        store.close();
        await lease.release();
      }
    }
    if (input.cardKey && !Object.hasOwn(cardsMap, input.cardKey)) throw new Error(`Unknown project card: ${input.cardKey}`);
    const { structured, media } = await this.runArtSeriesInternal(input, generationContext, undefined, false, options);
    return this.applyGeneratedSprites({
      summaryText: `Generated ${structured.items.length} pixel-art variation(s): ${structured.items
        .map((i) => i.badge)
        .join(", ")}.`,
      structured,
      media,
    }, structured.items, input);
  }

  async generateCardSetArt(
    rawInput: z.input<typeof cardSetArtInputSchema>,
    options?: ToolRunOptions
  ): Promise<SpellsourceToolOutput<{ items: ArtVariationBadgeEntry[]; remainingCardKeys: string[]; error?: string } & Partial<SpriteApplication>>> {
    const { cards, view, regenerate, previewOnly } = cardSetArtInputSchema.parse(rawInput);
    const { cardsMap, generationContext } = await this.ctx.getHeadState();
    const keys = new Set<string>();
    for (const { cardKey } of cards) {
      if (!Object.prototype.hasOwnProperty.call(cardsMap, cardKey)) {
        throw new Error(`Unknown project card: ${cardKey}`);
      }
      if (keys.has(cardKey)) {
        throw new Error(`Duplicate card: ${cardKey}`);
      }
      keys.add(cardKey);
    }

    const existing = latestCardArtProposals(Object.values(generationContext?.badges ?? {}).filter(b => b.setPortrait));
    const slotResults: Array<{
      items: ArtVariationBadgeEntry[];
      media: SpellsourceMediaAttachment[];
      failedKey?: string;
      error?: string;
    }> = Array.from({ length: cards.length }, () => ({ items: [], media: [] }));

    let completedCount = 0;
    options?.onProgress?.({ done: 0, total: cards.length });

    const PARALLEL_SET_ART_CONCURRENCY = 4;
    let nextCursor = 0;
    const runWorker = async () => {
      while (nextCursor < cards.length) {
        const index = nextCursor++;
        const { cardKey, brief } = cards[index]!;
        const prior = existing.get(cardKey);
        if (!regenerate && prior) {
          const pixels = uploadedFile(prior.artUrl) ? "" : await generatedArtBytes(prior.sha256);
          slotResults[index] = {
            items: [prior],
            media: [
              {
                kind: "pixel_art",
                label: `${cardKey} (${prior.badge})`,
                mimeType: "image/png",
                base64Data: pixels,
                url: prior.artUrl,
                width: prior.width,
                height: prior.height,
                metadata: { badge: prior.badge, cardKey },
              },
            ],
          };
          completedCount += 1;
          options?.onProgress?.({ done: Math.min(completedCount, cards.length - 1), total: cards.length });
          continue;
        }
        try {
          options?.abortSignal?.throwIfAborted();
          const res = await this.runArtSeriesInternal(
            {
              brief: brief ?? (cardsMap[cardKey].cardDesc.name || cardKey),
              batchSize: 1,
              view, previewOnly,
              backgroundSource: "border",
            },
            generationContext,
            cardKey,
            !regenerate,
            {
              abortSignal: options?.abortSignal,
              onProgress: (progress) =>
                options?.onProgress?.({
                  ...progress,
                  done: Math.min(completedCount, cards.length - 1),
                  total: cards.length,
                }),
            }
          );
          slotResults[index] = {
            items: res.structured.items,
            media: res.media,
          };
          completedCount += 1;
          options?.onProgress?.({ done: Math.min(completedCount, cards.length - 1), total: cards.length });
        } catch (error) {
          if (options?.abortSignal?.aborted) throw error;
          const errMsg = error instanceof Error ? error.message : String(error);
          slotResults[index] = {
            items: [],
            media: [],
            failedKey: cardKey,
            error: errMsg,
          };
        }
      }
    };

    const workerCount = Math.min(PARALLEL_SET_ART_CONCURRENCY, Math.max(1, cards.length));
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    const items = slotResults.flatMap((r) => r.items);
    const media = slotResults.flatMap((r) => r.media);
    const remainingCardKeys = slotResults
      .map((r) => r.failedKey)
      .filter((k): k is string => Boolean(k));
    const firstErr = slotResults.find((r) => r.error);

    return this.applyGeneratedSprites({
      summaryText: firstErr
        ? `Generated ${items.length} set sprite(s). ${remainingCardKeys.length} remaining (${firstErr.failedKey}: ${firstErr.error}).`
        : `Generated set pixel art for ${items.length} card(s).`,
      structured: { items, remainingCardKeys, ...(firstErr && {error: firstErr.error}) },
      media,
    }, items, {previewOnly});
  }

  private async resolveSourceArtworkBytesForAseprite(
    source: string | undefined,
    cardKey: string
  ): Promise<{ asepriteBytes?: Buffer; pngBytes?: Buffer; sourceLabel: string }> {
    const state = await this.ctx.getHeadState();
    const mergedContext = await this.resolveMergedProjectGenerationContext(state.generationContext);
    const badges = mergedContext.badges ?? {};

    if (source && source.trim().length > 0) {
      const trimmed = source.trim();
      const proposal = badges[trimmed.toUpperCase()];
      if (proposal) {
        const priv = await privateArtBytes(this.ctx, proposal.artUrl);
        if (priv?.length) return { pngBytes: priv, sourceLabel: proposal.badge };
        const s3B64 = await generatedArtBytes(proposal.sha256);
        if (!s3B64) throw new Error(`Artwork bytes for badge ${proposal.badge} are unavailable.`);
        return { pngBytes: Buffer.from(s3B64, "base64"), sourceLabel: proposal.badge };
      }
      const hash = contentAddressedArtHash(trimmed);
      if (hash) {
        const byHash = Object.values(badges).find((b) => b.sha256 === hash);
        const priv = await privateArtBytes(this.ctx, byHash?.artUrl);
        if (priv?.length) return { pngBytes: priv, sourceLabel: hash.slice(0, 12) };
        const s3B64 = await generatedArtBytes(hash);
        if (!s3B64) throw new Error(`Artwork bytes for ${hash.slice(0, 12)} are unavailable.`);
        return { pngBytes: Buffer.from(s3B64, "base64"), sourceLabel: hash.slice(0, 12) };
      }
      const priv = await privateArtBytes(this.ctx, trimmed);
      if (priv?.length) return { pngBytes: priv, sourceLabel: "uploaded-art" };
      if (parseWorkspaceArtPath(trimmed)) {
        if (/\.(?:aseprite|ase)$/i.test(trimmed)) {
          const loaded = await readWorkspaceArtBytes(this.ctx, trimmed);
          if (loaded?.bytes.length) {
            return {
              asepriteBytes: loaded.bytes,
              sourceLabel: path.posix.basename(loaded.relativePath),
            };
          }
        } else {
          const loaded = await readWorkspaceImagePngBytes(this.ctx, trimmed);
          if (loaded?.pngBytes.length) {
            return {
              pngBytes: loaded.pngBytes,
              sourceLabel: path.posix.basename(loaded.relativePath),
            };
          }
        }
      }
      const cardEntry = state.cardsMap?.[trimmed];
      if (cardEntry?.asepriteBase64) {
        return {
          asepriteBytes: Buffer.from(cardEntry.asepriteBase64, "base64"),
          sourceLabel: trimmed,
        };
      }
      const cardHash =
        cardEntry?.artHash || contentAddressedArtHash(cardEntry?.cardDesc?.art?.sprite?.named);
      if (cardHash) {
        const s3B64 = await generatedArtBytes(cardHash);
        if (!s3B64) throw new Error(`Artwork bytes for ${trimmed} are unavailable.`);
        return { pngBytes: Buffer.from(s3B64, "base64"), sourceLabel: trimmed };
      }
      throw new Error(`Could not resolve artwork source "${trimmed}" for Besprited import.`);
    }

    if (cardKey !== "active") {
      const entry = state.cardsMap?.[cardKey];
      if (entry?.asepriteBase64) {
        return {
          asepriteBytes: Buffer.from(entry.asepriteBase64, "base64"),
          sourceLabel: cardKey,
        };
      }
      const latestForCard = latestCardArtProposals(Object.values(badges)).get(cardKey);
      if (latestForCard) {
        const priv = await privateArtBytes(this.ctx, latestForCard.artUrl);
        if (priv?.length) return { pngBytes: priv, sourceLabel: latestForCard.badge };
        const s3B64 = await generatedArtBytes(latestForCard.sha256);
        if (!s3B64) throw new Error(`Artwork bytes for ${latestForCard.badge} are unavailable.`);
        return { pngBytes: Buffer.from(s3B64, "base64"), sourceLabel: latestForCard.badge };
      }
      const cardHash =
        entry?.artHash || contentAddressedArtHash(entry?.cardDesc?.art?.sprite?.named);
      if (cardHash) {
        const s3B64 = await generatedArtBytes(cardHash);
        if (!s3B64) throw new Error(`Artwork bytes for ${cardKey} are unavailable.`);
        return { pngBytes: Buffer.from(s3B64, "base64"), sourceLabel: cardKey };
      }
    }

    throw new Error(
      "Supply opArguments.source (e.g. variation badge 'A1' or artUrl) or an existing opArguments.filePath to open in Besprited."
    );
  }

  private async persistSandboxAsepriteArtifact(
    artifactName: string,
    asepriteBytes: Buffer
  ): Promise<string> {
    if (this.ctx.accessToken) {
      try {
        const { userUploadStore } = await import("../user-files");
        const store = userUploadStore(this.ctx.userSub, this.ctx.accessToken);
        try {
          const stored = await store.putNamedArtifact(
            artifactName,
            asepriteBytes,
            "application/octet-stream"
          );
          return stored.workspacePath;
        } finally {
          store.close();
        }
      } catch {
        // Offline / unit-test environments fall back to seedAsepriteBytes in sandbox RPC
      }
    }
    return `/workspace/artifacts/${artifactName}`;
  }

  private async executeSandboxBespritedAssetOp(
    cardKey: string,
    operation: BespritedSandboxMcpToolName,
    opArguments: Record<string, unknown>,
    target: SpriteTarget,
  ): Promise<SpellsourceToolOutput> {
    const sessionSlotKey = sandboxAsepriteSessionKey(this.ctx.userSub, this.ctx.projectId, cardKey);
    const activeSlotKey = sandboxAsepriteSessionKey(this.ctx.userSub, this.ctx.projectId, "active");

    if (operation === "besprited_connect_widget") {
      const readOnly = opArguments.readOnly === true;
      const { widget, relayedOtelSpanCount } = await connectAndSealSandboxBespritedWidget({
        userSub: this.ctx.userSub,
        projectId: this.ctx.projectId,
        cardKey,
        readOnly,
        sandboxClient: this.ctx.sandboxClient,
      });
      return {
        summaryText: `Connected live Besprited browser widget to sandbox document ${widget.name}${
          widget.readOnly ? " (read-only)" : ""
        }.`,
        structured: {
          kind: "data-bespritedWidget" as const,
          operation,
          cardKey,
          widgetSession: widget,
          relayedOtelSpanCount,
        },
      };
    }

    let seedAsepriteBytes: Buffer | undefined;
    let overwriteSeed = false;
    const rawFilePath =
      typeof opArguments.filePath === "string" && opArguments.filePath.trim().length > 0
        ? opArguments.filePath.trim()
        : undefined;
    const defaultName =
      rawFilePath ??
      activeSandboxAsepriteByCard.get(sessionSlotKey) ??
      (cardKey === "active" ? activeSandboxAsepriteByCard.get(activeSlotKey) : undefined) ??
      `${cardKey === "active" ? "sprite" : cardKey}.aseprite`;
    const { artifactName, workspacePath } = toSandboxWorkspaceAsepritePath(defaultName);

    const forwardArgs: Record<string, unknown> = { ...opArguments };
    delete forwardArgs.sandbox;
    if (operation !== "besprited_lua") {
      delete forwardArgs.source;
    }
    delete forwardArgs.layerPreset;
    delete forwardArgs.gridCols;
    delete forwardArgs.gridRows;
    delete forwardArgs.frameDurationMs;
    delete forwardArgs.tagName;
    delete forwardArgs.connectWidget;
    delete forwardArgs.widgetReadOnly;
    delete forwardArgs.exportPng;

    if (
      (operation === "besprited_audit_outlines" || operation === "besprited_inspect_fills") &&
      forwardArgs.targetLayer === undefined
    ) {
      const fallbackTarget = forwardArgs.layerPath ?? forwardArgs.layer;
      if (fallbackTarget !== undefined) {
        forwardArgs.targetLayer = fallbackTarget;
        delete forwardArgs.layerPath;
        delete forwardArgs.layer;
      }
    }
    if (
      (operation === "besprited_capture_region" ||
        operation === "besprited_audit_outlines" ||
        operation === "besprited_inspect_fills" ||
        operation === "besprited_preview_patch" ||
        operation === "besprited_compare") &&
      forwardArgs.zoom === undefined
    ) {
      forwardArgs.zoom = 8;
    }
    if (operation === "besprited_lua") {
      if (typeof forwardArgs.script === "string" && forwardArgs.source === undefined) {
        forwardArgs.source = forwardArgs.script;
        delete forwardArgs.script;
      } else if (typeof forwardArgs.code === "string" && forwardArgs.source === undefined) {
        forwardArgs.source = forwardArgs.code;
        delete forwardArgs.code;
      }
      delete forwardArgs.zoom;
    } else if (operation === "besprited_preview_patch" || operation === "besprited_paint") {
      normalizeBespritedPaintOrPreviewArgs(operation, forwardArgs);
    }

    let effectiveTool: BespritedSandboxMcpToolName = operation;

    if (operation === "besprited_structure") {
      const normalizedKind = String(forwardArgs.kind ?? "").trim().toLowerCase().replace(/_/g, "-");
      if (
        normalizedKind === "flip-horizontal" ||
        normalizedKind === "mirror-horizontal" ||
        normalizedKind === "flip-vertical" ||
        normalizedKind === "mirror-vertical"
      ) {
        const flipHorizontal = normalizedKind.includes("horizontal");
        const targetLayer =
          typeof forwardArgs.layerPath === "string"
            ? forwardArgs.layerPath
            : typeof forwardArgs.layer === "string"
            ? forwardArgs.layer
            : "";
        const targetFrame =
          typeof forwardArgs.frame === "number" ? Math.max(0, Math.trunc(forwardArgs.frame)) : 0;
        const expectedRevision =
          typeof forwardArgs.expectedRevision === "number" ? forwardArgs.expectedRevision : undefined;
        effectiveTool = "besprited_lua";
        for (const k of Object.keys(forwardArgs)) delete forwardArgs[k];
        forwardArgs.frame = targetFrame;
        if (expectedRevision !== undefined) forwardArgs.expectedRevision = expectedRevision;
        forwardArgs.params = {
          axis: flipHorizontal ? "horizontal" : "vertical",
          layerName: targetLayer,
        };
        forwardArgs.source = [
          "local s = app.activeSprite",
          "local p = app.params",
          "local frameIdx = (app.activeFrame and app.activeFrame.frameNumber) or 1",
          "local function walk(layers, out)",
          "  for _, l in ipairs(layers) do",
          "    if l.isGroup then walk(l.layers, out)",
          "    elseif (p.layerName ~= '' and l.name == p.layerName) or (p.layerName == '' and l.isVisible) then table.insert(out, l) end",
          "  end",
          "end",
          "local targets = {}",
          "walk(s.layers, targets)",
          "if #targets == 0 then error('No matching image layer found to flip: ' .. tostring(p.layerName)) end",
          "local flipped = 0",
          "for _, l in ipairs(targets) do",
          "  local cel = l:cel(frameIdx)",
          "  if cel and cel.image then",
          "    local src = cel.image",
          "    local w, h = src.width, src.height",
          "    local dst = Image(w, h, src.colorMode)",
          "    for y = 0, h - 1 do",
          "      for x = 0, w - 1 do",
          "        local dx = (p.axis == 'horizontal') and (w - 1 - x) or x",
          "        local dy = (p.axis == 'vertical') and (h - 1 - y) or y",
          "        dst:drawPixel(dx, dy, src:getPixel(x, y))",
          "      end",
          "    end",
          "    local pos = cel.position",
          "    local nx = (p.axis == 'horizontal') and (s.width - pos.x - w) or pos.x",
          "    local ny = (p.axis == 'vertical') and (s.height - pos.y - h) or pos.y",
          "    cel.image = dst",
          "    cel.position = Point(nx, ny)",
          "    flipped = flipped + 1",
          "  end",
          "end",
          "print('flipped ' .. flipped .. ' cel(s) ' .. p.axis)",
        ].join("\n");
      }
    }

    if (operation === "besprited_open") {
      const hasSource = typeof opArguments.source === "string" && opArguments.source.trim().length > 0;
      const isImageFilePath = Boolean(rawFilePath && /\.(?:png|webp|jpe?g|gif)$/i.test(rawFilePath));
      const isNonArtifactWorkspacePath = Boolean(
        rawFilePath &&
          rawFilePath.replace(/^sandbox:/i, "").startsWith("/workspace/") &&
          !parseWorkspaceArtPath(rawFilePath)
      );
      if (hasSource || !rawFilePath || isImageFilePath || isNonArtifactWorkspacePath) {
        const effectiveSource = hasSource
          ? (opArguments.source as string)
          : isImageFilePath && parseWorkspaceArtPath(rawFilePath)
          ? rawFilePath
          : undefined;
        const resolvedSource = await this.resolveSourceArtworkBytesForAseprite(
          effectiveSource,
          cardKey
        );
        if (resolvedSource.asepriteBytes) {
          seedAsepriteBytes = resolvedSource.asepriteBytes;
        } else if (resolvedSource.pngBytes) {
          const built = await buildAsepriteFromPngBytes(resolvedSource.pngBytes, {
            layerPreset:
              opArguments.layerPreset === "single" ? "single" : ("derek_yu" as BespritedLayerPreset),
            gridCols: typeof opArguments.gridCols === "number" ? opArguments.gridCols : undefined,
            gridRows: typeof opArguments.gridRows === "number" ? opArguments.gridRows : undefined,
            frameDurationMs:
              typeof opArguments.frameDurationMs === "number"
                ? opArguments.frameDurationMs
                : undefined,
            tagName: typeof opArguments.tagName === "string" ? opArguments.tagName : undefined,
          });
          seedAsepriteBytes = built.asepriteBytes;
        }
        if (seedAsepriteBytes) {
          overwriteSeed = true;
          await this.persistSandboxAsepriteArtifact(artifactName, seedAsepriteBytes);
        }
      }
      forwardArgs.filePath = workspacePath;
      activeSandboxAsepriteByCard.set(sessionSlotKey, workspacePath);
      activeSandboxAsepriteByCard.set(activeSlotKey, workspacePath);
    } else if (operation === "besprited_create") {
      const width = typeof opArguments.width === "number" ? opArguments.width : 64;
      const height = typeof opArguments.height === "number" ? opArguments.height : 64;
      const frames = typeof opArguments.frames === "number" ? opArguments.frames : 1;
      const preset: BespritedLayerPreset =
        opArguments.layerPreset === "single" ? "single" : "derek_yu";
      delete forwardArgs.frames;

      if (preset === "derek_yu" || frames > 1) {
        const built = buildBlankLayeredAsepriteBytes({
          width,
          height,
          frames,
          frameDurationMs:
            typeof opArguments.frameDurationMs === "number"
              ? opArguments.frameDurationMs
              : undefined,
          layerPreset: preset,
        });
        seedAsepriteBytes = built.asepriteBytes;
        overwriteSeed = true;
        await this.persistSandboxAsepriteArtifact(artifactName, seedAsepriteBytes);
        effectiveTool = "besprited_open";
        delete forwardArgs.width;
        delete forwardArgs.height;
        forwardArgs.filePath = workspacePath;
      } else {
        forwardArgs.filePath = workspacePath;
        forwardArgs.width = width;
        forwardArgs.height = height;
      }
      activeSandboxAsepriteByCard.set(sessionSlotKey, workspacePath);
      activeSandboxAsepriteByCard.set(activeSlotKey, workspacePath);
    }

    const headState = await this.ctx.getHeadState().catch(() => undefined);
    const cardDisplayName =
      cardKey !== "active" ? headState?.cardsMap?.[cardKey]?.cardDesc?.name?.trim() : undefined;
    const artifactTitle =
      cardDisplayName ||
      humanizeArtifactTitle(cardKey === "active" ? artifactName : cardKey);

    let preAseBytes: Buffer | undefined;
    let preDocDims: { width: number; height: number } | undefined;
    if (
      operation === "besprited_capture_region" ||
      operation === "besprited_preview_patch" ||
      operation === "besprited_paint" ||
      operation === "besprited_lua" ||
      operation === "besprited_import_layer"
    ) {
      preAseBytes = await readSandboxAsepriteBytes({
        userSub: this.ctx.userSub,
        accessToken: this.ctx.accessToken,
        projectId: this.ctx.projectId,
        sandboxClient: this.ctx.sandboxClient,
        workspaceFilePath: workspacePath,
      }).catch(() => undefined);
      if (preAseBytes) {
        try {
          const d = readAsepriteDocument(preAseBytes);
          preDocDims = { width: d.width, height: d.height };
        } catch {
          // Ignore malformed bytes
        }
      }
    }

    if (operation === "besprited_import_layer") {
      const sourceRef =
        typeof opArguments.source === "string" && opArguments.source.trim().length > 0
          ? opArguments.source.trim()
          : undefined;
      const resolved = await this.resolveSourceArtworkBytesForAseprite(sourceRef, cardKey);
      let importPngBytes = resolved.pngBytes;
      if (!importPngBytes && resolved.asepriteBytes) {
        const srcDoc = readAsepriteDocument(resolved.asepriteBytes);
        const srcFrame =
          typeof opArguments.sourceFrame === "number"
            ? Math.max(0, Math.min(srcDoc.frames.length - 1, Math.trunc(opArguments.sourceFrame)))
            : 0;
        const rgba = compositeFrameToRgba(srcDoc, srcFrame);
        importPngBytes = await sharp(rgba, {
          raw: { width: srcDoc.width, height: srcDoc.height, channels: 4 },
        })
          .png()
          .toBuffer();
      }
      if (!importPngBytes) {
        throw new Error(
          "Supply opArguments.source (e.g. badge 'E2', 'A1', uploaded artUrl, or cardKey) for besprited_import_layer."
        );
      }
      const layerName =
        typeof opArguments.layerName === "string" && opArguments.layerName.trim().length > 0
          ? opArguments.layerName.trim()
          : typeof opArguments.layerPath === "string" && opArguments.layerPath.trim().length > 0
          ? opArguments.layerPath.trim()
          : `Imported (${resolved.sourceLabel})`;
      const mode: "replace_layer" | "new_layer" | "overlay" =
        opArguments.mode === "new_layer" ||
        opArguments.mode === "overlay" ||
        opArguments.mode === "replace_layer"
          ? opArguments.mode
          : "replace_layer";
      const fit: "auto" | "native" | "contain" | "stretch" =
        opArguments.fit === "native" ||
        opArguments.fit === "contain" ||
        opArguments.fit === "stretch" ||
        opArguments.fit === "auto"
          ? opArguments.fit
          : "auto";
      const importOptions = {
        layerName,
        mode,
        x: typeof opArguments.x === "number" ? opArguments.x : 0,
        y: typeof opArguments.y === "number" ? opArguments.y : 0,
        targetWidth:
          typeof opArguments.width === "number" ? opArguments.width : preDocDims?.width ?? 64,
        targetHeight:
          typeof opArguments.height === "number" ? opArguments.height : preDocDims?.height ?? 64,
        fit,
        visible: opArguments.visible === false ? false : true,
        opacity: typeof opArguments.opacity === "number" ? opArguments.opacity : undefined,
      };
      const targetFrame =
        typeof opArguments.frame === "number" ? Math.max(0, Math.trunc(opArguments.frame)) : 0;
      const expectedRevision =
        typeof opArguments.expectedRevision === "number"
          ? opArguments.expectedRevision
          : undefined;
      const payload = await buildBespritedImportLayerLuaPayload(importPngBytes, importOptions);
      const luaParamBytes = JSON.stringify(payload.params).length;

      if (preAseBytes && luaParamBytes > BESPRITED_LUA_MAX_PARAM_BYTES) {
        // Large canvases/backgrounds exceed Besprited's Lua param limit ("Invalid Lua source or params").
        // Mutate the .aseprite document directly in-process and reload it cleanly in Besprited.
        const updated = await applyImportLayerToAsepriteDocument(preAseBytes, importPngBytes, {
          ...importOptions,
          frame: targetFrame,
        });
        seedAsepriteBytes = updated.asepriteBytes;
        overwriteSeed = true;
        await this.persistSandboxAsepriteArtifact(artifactName, seedAsepriteBytes);
        effectiveTool = "besprited_open";
        for (const k of Object.keys(forwardArgs)) delete forwardArgs[k];
        forwardArgs.filePath = workspacePath;
      } else {
        effectiveTool = "besprited_lua";
        for (const k of Object.keys(forwardArgs)) delete forwardArgs[k];
        forwardArgs.frame = targetFrame;
        if (expectedRevision !== undefined) forwardArgs.expectedRevision = expectedRevision;
        forwardArgs.params = payload.params;
        forwardArgs.source = payload.source;
      }
    }

    // At Spellsource sprite resolutions (<= 128x128 -> <= 1024x1024 at 8x), never chunk 8x sub-slices!
    if (
      operation === "besprited_capture_region" &&
      preDocDims &&
      preDocDims.width <= 128 &&
      preDocDims.height <= 128
    ) {
      forwardArgs.tileToFit = false;
      if (
        forwardArgs.x === undefined &&
        forwardArgs.y === undefined &&
        forwardArgs.width === undefined &&
        forwardArgs.height === undefined &&
        forwardArgs.rects === undefined
      ) {
        forwardArgs.x = 0;
        forwardArgs.y = 0;
        forwardArgs.width = preDocDims.width;
        forwardArgs.height = preDocDims.height;
      }
    }

    let mcpResult: Awaited<ReturnType<typeof callSandboxBespritedMcp>>["mcpResult"];
    let relayedOtelSpanCount = 0;
    try {
      const res = await callSandboxBespritedMcp({
        userSub: this.ctx.userSub,
        projectId: this.ctx.projectId,
        sandboxClient: this.ctx.sandboxClient,
        toolName: effectiveTool,
        toolArguments: forwardArgs,
        workspaceFilePath: workspacePath,
        seedAsepriteBytes,
        overwriteSeed,
      });
      mcpResult = res.mcpResult;
      relayedOtelSpanCount = res.relayedOtelSpanCount;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        operation === "besprited_review_notes" &&
        /Target layer or group not found/i.test(msg)
      ) {
        mcpResult = {
          isError: false,
          structuredContent: {
            ok: true,
            hasNotes: false,
            noteLayerFound: false,
            message: "No Notes layer exists in this document; no human annotations to review.",
          },
          content: [
            {
              type: "text",
              text: "No Notes layer exists in this document; no human annotations to review.",
            },
          ],
        };
      } else {
        throw err;
      }
    }
    if (
      operation === "besprited_review_notes" &&
      mcpResult.isError &&
      mcpResult.content?.some(
        (item) => item.type === "text" && /Target layer or group not found/i.test(item.text ?? "")
      )
    ) {
      mcpResult = {
        isError: false,
        structuredContent: {
          ok: true,
          hasNotes: false,
          noteLayerFound: false,
          message: "No Notes layer exists in this document; no human annotations to review.",
        },
        content: [
          {
            type: "text",
            text: "No Notes layer exists in this document; no human annotations to review.",
          },
        ],
      };
    }
    let reportedFilePath =
      typeof (mcpResult.structuredContent as { filePath?: unknown } | undefined)?.filePath ===
        "string" &&
      String((mcpResult.structuredContent as { filePath?: string }).filePath).trim().length > 0
        ? String((mcpResult.structuredContent as { filePath: string }).filePath).trim()
        : undefined;
    if (!reportedFilePath) {
      const firstText = mcpResult.content?.find((item) => item.type === "text" && item.text)?.text;
      if (firstText && firstText.trim().startsWith("{")) {
        try {
          const parsed = JSON.parse(firstText) as { filePath?: unknown };
          if (typeof parsed.filePath === "string" && parsed.filePath.trim().length > 0) {
            reportedFilePath = parsed.filePath.trim();
          }
        } catch {
          // Non-JSON text
        }
      }
    }
    if (reportedFilePath) {
      activeSandboxAsepriteByCard.set(sessionSlotKey, reportedFilePath);
      activeSandboxAsepriteByCard.set(activeSlotKey, reportedFilePath);
    }

    let widgetSession: Awaited<ReturnType<typeof connectAndSealSandboxBespritedWidget>>["widget"] | undefined;
    const explicitConnectWidget =
      (operation === "besprited_open" || operation === "besprited_create") &&
      opArguments.connectWidget === true;
    if (explicitConnectWidget) {
      const connected = await connectAndSealSandboxBespritedWidget({
        userSub: this.ctx.userSub,
        projectId: this.ctx.projectId,
        cardKey,
        readOnly: opArguments.widgetReadOnly === true,
        sandboxClient: this.ctx.sandboxClient,
      });
      widgetSession = connected.widget;
    } else if (opArguments.connectWidget !== false) {
      const connected = await connectAndSealSandboxBespritedWidget({
        userSub: this.ctx.userSub,
        projectId: this.ctx.projectId,
        cardKey,
        readOnly: opArguments.widgetReadOnly === true,
        sandboxClient: this.ctx.sandboxClient,
      }).catch(() => undefined);
      widgetSession = connected?.widget;
    }

    let thumbnailUrl: string | undefined;
    let strokeDiff: BespritedStrokeDiffVisuals | undefined;
    let previewFull8xMedia: SpellsourceMediaAttachment[] | undefined;
    if (operation === "besprited_preview_patch" && preAseBytes) {
      try {
        const preDoc = readAsepriteDocument(preAseBytes);
        const sim = simulatePreviewPatchCompositeRgba(preDoc, forwardArgs);
        if (sim.orderedPixels.length > 0) {
          strokeDiff = await buildStrokeDiffVisuals({
            ctx: this.ctx,
            beforeRgba: sim.beforeRgba,
            afterRgba: sim.afterRgba,
            width: preDoc.width,
            height: preDoc.height,
            orderedPixels: sim.orderedPixels,
            zoom: typeof opArguments.zoom === "number" ? opArguments.zoom : 8,
          }).catch(() => undefined);
        }
        if (preDoc.width <= 128 && preDoc.height <= 128) {
          const z = typeof opArguments.zoom === "number" ? opArguments.zoom : 8;
          const [after8x, diff8x] = await Promise.all([
            buildZoomedSpritePng({
              rgba1x: sim.afterRgba,
              width: preDoc.width,
              height: preDoc.height,
              zoom: z,
            }),
            buildZoomedMagentaDiffPng({
              beforeRgba: sim.beforeRgba,
              afterRgba: sim.afterRgba,
              width: preDoc.width,
              height: preDoc.height,
              zoom: z,
            }),
          ]);
          const [savedAfter, savedDiff] = await Promise.all([
            storePrivateArt(this.ctx, after8x.pngBytes, "besprited-preview-8x.png").catch(
              () => undefined
            ),
            storePrivateArt(this.ctx, diff8x.pngBytes, "besprited-preview-diff-8x.png").catch(
              () => undefined
            ),
          ]);
          previewFull8xMedia = [
            {
              kind: "editor_capture",
              label: artifactTitle,
              mimeType: "image/png",
              base64Data: after8x.pngBytes.toString("base64"),
              ...(savedAfter?.artUrl ? { url: savedAfter.artUrl } : {}),
              width: after8x.width,
              height: after8x.height,
              metadata: {
                cardKey,
                artifactTitle,
                operation,
                workspacePath,
                zoom: after8x.zoom,
              },
            },
            {
              kind: "editor_capture",
              label: `${artifactTitle} diff`,
              mimeType: "image/png",
              base64Data: diff8x.pngBytes.toString("base64"),
              ...(savedDiff?.artUrl ? { url: savedDiff.artUrl } : {}),
              width: diff8x.width,
              height: diff8x.height,
              metadata: {
                cardKey,
                artifactTitle,
                operation,
                workspacePath,
                zoom: diff8x.zoom,
              },
            },
          ];
        }
      } catch {
        // Fallback to MCP capture image if offline or non-standard color mode
      }
    } else if (
      operation === "besprited_paint" ||
      operation === "besprited_lua" ||
      operation === "besprited_import_layer"
    ) {
      try {
        await callSandboxBespritedMcp({
          userSub: this.ctx.userSub,
          projectId: this.ctx.projectId,
          sandboxClient: this.ctx.sandboxClient,
          toolName: "besprited_save",
          toolArguments: {},
          workspaceFilePath: workspacePath,
        }).catch(() => undefined);
        const postAseBytes = await readSandboxAsepriteBytes({
          userSub: this.ctx.userSub,
          accessToken: this.ctx.accessToken,
          projectId: this.ctx.projectId,
          sandboxClient: this.ctx.sandboxClient,
          workspaceFilePath: workspacePath,
        }).catch(() => undefined);
        if (postAseBytes) {
          const checkpoint = await recordBespritedArtifactVersion({
            userSub: this.ctx.userSub,
            accessToken: this.ctx.accessToken,
            projectId: this.ctx.projectId,
            artifactNameOrPath: workspacePath,
            title: artifactTitle,
            summary:
              operation === "besprited_import_layer"
                ? "Imported image into layer"
                : operation === "besprited_lua"
                ? "Lua drawing step"
                : "Painted stroke pass",
            asepriteBytes: postAseBytes,
          });
          thumbnailUrl = checkpoint?.thumbnailUrl;
          if (preAseBytes) {
            const preDoc = readAsepriteDocument(preAseBytes);
            const postDoc = readAsepriteDocument(postAseBytes);
            const targetFrame =
              typeof opArguments.frame === "number"
                ? Math.max(0, Math.min(postDoc.frames.length - 1, Math.trunc(opArguments.frame)))
                : 0;
            const preFrame = Math.min(targetFrame, Math.max(0, preDoc.frames.length - 1));
            if (preDoc.width === postDoc.width && preDoc.height === postDoc.height) {
              strokeDiff = await buildStrokeDiffVisuals({
                ctx: this.ctx,
                beforeRgba: compositeFrameToRgba(preDoc, preFrame),
                afterRgba: compositeFrameToRgba(postDoc, targetFrame),
                width: postDoc.width,
                height: postDoc.height,
                zoom: 8,
              });
            }
          }
        }
      } catch {
        // Ignore offline/unit-test storage absence
      }
    } else if (
      (operation === "besprited_open" && seedAsepriteBytes) ||
      (operation === "besprited_create" && seedAsepriteBytes) ||
      operation === "besprited_save"
    ) {
      const versionBytes =
        seedAsepriteBytes ??
        (await readSandboxAsepriteBytes({
          userSub: this.ctx.userSub,
          accessToken: this.ctx.accessToken,
          projectId: this.ctx.projectId,
          sandboxClient: this.ctx.sandboxClient,
          workspaceFilePath: workspacePath,
        }).catch(() => undefined));
      if (versionBytes) {
        const checkpoint = await recordBespritedArtifactVersion({
          userSub: this.ctx.userSub,
          accessToken: this.ctx.accessToken,
          projectId: this.ctx.projectId,
          artifactNameOrPath: workspacePath,
          title: artifactTitle,
          summary:
            operation === "besprited_save"
              ? "Saved checkpoint"
              : "Initialized layered sprite",
          asepriteBytes: versionBytes,
        }).catch(() => undefined);
        thumbnailUrl = checkpoint?.thumbnailUrl;
      }
    }

    let activeDocDims: { width: number; height: number } | undefined = preDocDims;
    const ensure8xBytes =
      seedAsepriteBytes ??
      (operation === "besprited_open" ||
      operation === "besprited_create" ||
      operation === "besprited_capture" ||
      operation === "besprited_paint" ||
      operation === "besprited_undo" ||
      operation === "besprited_redo" ||
      operation === "besprited_save"
        ? await readSandboxAsepriteBytes({
            userSub: this.ctx.userSub,
            accessToken: this.ctx.accessToken,
            projectId: this.ctx.projectId,
            sandboxClient: this.ctx.sandboxClient,
            workspaceFilePath: workspacePath,
          }).catch(() => undefined)
        : undefined);
    if (ensure8xBytes) {
      try {
        const docFor8x = readAsepriteDocument(ensure8xBytes);
        activeDocDims = { width: docFor8x.width, height: docFor8x.height };
      } catch {
        // Ignore malformed bytes
      }
    }

    const media: SpellsourceMediaAttachment[] = [];
    const textBlocks: string[] = [];
    for (const item of mcpResult.content ?? []) {
      if (item.type === "text" && typeof item.text === "string" && item.text.trim()) {
        textBlocks.push(item.text.trim());
      } else if (
        !previewFull8xMedia &&
        item.type === "image" &&
        typeof item.data === "string" &&
        item.data.length > 0
      ) {
        const imgBuf = Buffer.from(item.data, "base64");
        const [meta, savedCapture] = await Promise.all([
          sharp(imgBuf, { limitInputPixels: 16_777_216 }).metadata().catch(() => undefined),
          storePrivateArt(this.ctx, imgBuf, "besprited-capture.png").catch(() => undefined),
        ]);
        const inferredZoom =
          activeDocDims && meta?.width && activeDocDims.width > 0
            ? Math.max(1, Math.round(meta.width / activeDocDims.width))
            : 8;
        media.push({
          kind: "editor_capture",
          label: artifactTitle,
          mimeType: "image/png",
          base64Data: item.data,
          ...(savedCapture?.artUrl ? { url: savedCapture.artUrl } : {}),
          width: meta?.width,
          height: meta?.height,
          metadata: {
            cardKey,
            artifactTitle,
            operation,
            workspacePath,
            zoom: inferredZoom,
          },
        });
      }
    }

    if (previewFull8xMedia) {
      media.push(...previewFull8xMedia);
    }

    // If both a 1x thumbnail and the full 8x composite (<= 1024x1024) were returned by MCP,
    // keep only the 8x frames so the model and UI inspect 8x cleanly without duplicate 1x images.
    if (
      activeDocDims &&
      activeDocDims.width <= 128 &&
      activeDocDims.height <= 128 &&
      media.some((m) => Number((m.metadata as { zoom?: number } | undefined)?.zoom ?? 8) >= 4)
    ) {
      for (let i = media.length - 1; i >= 0; i--) {
        if (Number((media[i].metadata as { zoom?: number } | undefined)?.zoom ?? 8) <= 1) {
          media.splice(i, 1);
        }
      }
    }

    // Guarantee an 8x nearest-neighbor composite PNG is attached on every open/create/paint/undo/redo step
    // so both the UI and the vision model inspect 8x throughout all steps!
    const has8xCapture = media.some(
      (m) => Number((m.metadata as { zoom?: number } | undefined)?.zoom ?? 8) >= 4
    );
    if (!has8xCapture && ensure8xBytes) {
      try {
        const docFor8x = readAsepriteDocument(ensure8xBytes);
        const frameIdx =
          typeof opArguments.frame === "number"
            ? Math.max(0, Math.min(docFor8x.frames.length - 1, Math.trunc(opArguments.frame)))
            : 0;
        const built8x = await buildZoomedSpritePng({
          rgba1x: compositeFrameToRgba(docFor8x, frameIdx),
          width: docFor8x.width,
          height: docFor8x.height,
          zoom: 8,
        });
        const saved8x = await storePrivateArt(
          this.ctx,
          built8x.pngBytes,
          "besprited-8x-step.png"
        ).catch(() => undefined);
        media.unshift({
          kind: "editor_capture",
          label: artifactTitle,
          mimeType: "image/png",
          base64Data: built8x.pngBytes.toString("base64"),
          ...(saved8x?.artUrl ? { url: saved8x.artUrl } : {}),
          width: built8x.width,
          height: built8x.height,
          metadata: {
            cardKey,
            artifactTitle,
            operation,
            workspacePath,
            zoom: built8x.zoom,
          },
        });
      } catch {
        // Ignore offline fallback failure
      }
    }

    let exportedNativeArt:
      | { artHash: string; artUrl: string; width: number; height: number; animated: boolean }
      | undefined;
    if (
      ensure8xBytes &&
      (operation === "besprited_save" || opArguments.exportPng === true)
    ) {
      try {
        const docForExport = readAsepriteDocument(ensure8xBytes);
        const exportFrameIdx =
          typeof opArguments.frame === "number"
            ? Math.max(0, Math.min(docForExport.frames.length - 1, Math.trunc(opArguments.frame)))
            : 0;
        const nativeRgba = compositeFrameToRgba(docForExport, exportFrameIdx);
        const nativePng = await sharp(nativeRgba, {
          raw: { width: docForExport.width, height: docForExport.height, channels: 4 },
        })
          .png()
          .toBuffer();
        const exportStem =
          cardKey !== "active" ? cardKey : artifactName.replace(/\.aseprite$/i, "");
        const storedNative = await storePrivateArt(
          this.ctx,
          nativePng,
          `${exportStem}-1x.png`
        );
        exportedNativeArt = {
          animated: docForExport.frames.length > 1,
          artHash: storedNative.sha256,
          artUrl: storedNative.artUrl,
          width: docForExport.width,
          height: docForExport.height,
        };
      } catch {
        // Ignore offline/unit-test storage absence
      }
    }

    const baseSummaryText =
      textBlocks[0] ??
      `Executed ${operation} on ${workspacePath}${
        widgetSession ? " and connected the live Besprited browser widget" : ""
      }.`;
    const summaryText =
      operation === "besprited_open" && typeof opArguments.source === "string" && opArguments.source.trim()
        ? `${baseSummaryText} Imported pixels live on layer "Generated base": edit pixels directly on "Generated base" (using rgba [0,0,0,0] to erase unwanted edges) instead of redrawing from scratch, or use besprited_import_layer to copy another image into a layer of this same file.`
        : exportedNativeArt
        ? `${baseSummaryText} Exported native ${exportedNativeArt.width}×${exportedNativeArt.height} PNG (artHash: ${exportedNativeArt.artHash}).`
        : baseSummaryText;

    const output = {
      summaryText,
      structured: {
        kind: explicitConnectWidget ? ("data-bespritedWidget" as const) : ("data-bespritedMcp" as const),
        operation,
        cardKey,
        artifactTitle,
        workspacePath,
        ...(exportedNativeArt
          ? {
              artHash: exportedNativeArt.artHash,
              artUrl: exportedNativeArt.artUrl,
              nativeWidth: exportedNativeArt.width,
              nativeHeight: exportedNativeArt.height,
            }
          : {}),
        ...(thumbnailUrl ? { thumbnailUrl } : {}),
        ...(strokeDiff ? { strokeDiff } : {}),
        ...(mcpResult.structuredContent ? { result: mcpResult.structuredContent } : {}),
        ...(textBlocks.length > 1 ? { details: textBlocks.slice(1) } : {}),
        ...(widgetSession ? { widgetSession } : {}),
        ...(opArguments.multipleFrontends === true ? { multipleFrontends: true } : {}),
        relayedOtelSpanCount,
      },
      ...(media.length > 0 ? { media } : {}),
    };
    if (!exportedNativeArt || !ensure8xBytes || operation !== "besprited_save" || cardKey === "active" || opArguments.texture) return output;
    return this.applyGeneratedSprites(output, [{
      cardKey, sha256: exportedNativeArt.artHash, artUrl: exportedNativeArt.artUrl,
      layered: {bytes:ensure8xBytes, animated:exportedNativeArt.animated},
    }], target);
  }

  async editAsepriteAsset(
    rawInput: z.input<typeof editAsepriteInputSchema>
  ): Promise<SpellsourceToolOutput> {
    const { cardKey, operation, opArguments, referenceImage, artSlot, previewOnly } = editAsepriteInputSchema.parse(rawInput);
    const sessionSlotKey = sandboxAsepriteSessionKey(this.ctx.userSub, this.ctx.projectId, cardKey);
    const activeSlotKey = sandboxAsepriteSessionKey(this.ctx.userSub, this.ctx.projectId, "active");
    const hasActiveSandboxSession =
      activeSandboxAsepriteByCard.has(sessionSlotKey) ||
      (cardKey === "active" && activeSandboxAsepriteByCard.has(activeSlotKey));
    const isLegacySharedBespritedOp =
      operation === "besprited_paint" ||
      operation === "besprited_capture" ||
      operation === "besprited_undo" ||
      operation === "besprited_redo" ||
      operation === "besprited_save";

    const hasExplicitLegacyAsset =
      typeof opArguments.asset === "string" && /^[0-9a-f]{64}$/i.test(opArguments.asset.trim());
    const hasSandboxBespritedClient =
      typeof this.ctx.sandboxClient?.callInPodBespritedMcp === "function";

    if (isBespritedSandboxMcpTool(operation)) {
      if (
        !hasExplicitLegacyAsset &&
        (hasSandboxBespritedClient ||
          !isLegacySharedBespritedOp ||
          hasActiveSandboxSession ||
          opArguments.sandbox === true ||
          typeof opArguments.filePath === "string" ||
          typeof opArguments.previewId === "string" ||
          typeof opArguments.layerPath === "string" ||
          Array.isArray(opArguments.batches))
      ) {
        return this.executeSandboxBespritedAssetOp(cardKey, operation, opArguments, {artSlot, previewOnly});
      }
    }

    if (
      operation === "besprited_inspect" ||
      operation === "besprited_paint" ||
      operation === "besprited_capture" ||
      operation === "besprited_edit_batch" ||
      operation === "besprited_undo" ||
      operation === "besprited_redo" ||
      operation === "besprited_save"
    ) {
      if (!this.ctx.accessToken) throw new Error("Sign in to edit the project artwork.");
      const { asset, operationId, texture, convertedCopy, ...args } = opArguments;
      const parsedAsset = z.string().regex(/^[0-9a-f]{64}$/).optional().parse(asset);
      const parsedOpId = z.string().min(1).max(128).optional().parse(operationId);
      const parsedTexture = z.string().min(1).max(256).optional().parse(texture);
      const isConvertedCopy = convertedCopy === true;
      const action = parseEditorAction({
        ...args,
        action: operation.replace(/^besprited_/, ""),
      });
      const fallbackAsset =
        parsedAsset ??
        (cardKey !== "active"
          ? createHash("sha256").update(`card:${cardKey}`).digest("hex")
          : undefined);

      let localRevision = 1;
      let inMemoryLayeredBase64: string | undefined;
      const canAttemptHeadless = Boolean(parsedAsset || cardKey !== "active");

      const headlessStore = canAttemptHeadless
        ? {
            loadDocument: async () => {
              if (inMemoryLayeredBase64) {
                return {
                  bytes: Buffer.from(inMemoryLayeredBase64, "base64"),
                  revision: localRevision,
                };
              }
              const targetAsset = fallbackAsset!;
              if (typeof this.ctx.gqlClient?.executeGraphQL === "function") {
                try {
                  const { readLayeredArt } = await this.ctx.gqlClient.executeGraphQL<{
                    readLayeredArt: string | null;
                  }>(
                    `query ProjectArtwork($targetProject: UUID!, $assetKey: String!, $convertedCopy: Boolean!) {
                      readLayeredArt(targetProject: $targetProject, assetKey: $assetKey, convertedCopy: $convertedCopy)
                    }`,
                    {
                      targetProject: this.ctx.projectId,
                      assetKey: targetAsset,
                      convertedCopy: isConvertedCopy,
                    }
                  );
                  if (readLayeredArt) {
                    inMemoryLayeredBase64 = readLayeredArt;
                    return {
                      bytes: Buffer.from(readLayeredArt, "base64"),
                      revision: localRevision,
                    };
                  }
                } catch {
                  // Fall back to card-bound Aseprite bytes below
                }
              }
              if (cardKey !== "active") {
                const head = await this.ctx.getHeadState();
                const entry = head.cardsMap?.[cardKey];
                if (entry?.asepriteBase64) {
                  inMemoryLayeredBase64 = entry.asepriteBase64;
                  return {
                    bytes: Buffer.from(entry.asepriteBase64, "base64"),
                    revision: localRevision,
                  };
                }
              }
              return null;
            },
            saveDocument: async (bytes: Uint8Array, requestId: string) => {
              const fileBase64 = Buffer.from(bytes).toString("base64");
              inMemoryLayeredBase64 = fileBase64;
              const targetAsset = fallbackAsset!;
              if (typeof this.ctx.gqlClient?.executeGraphQL === "function") {
                try {
                  const { saveLayeredArt } = await this.ctx.gqlClient.executeGraphQL<{
                    saveLayeredArt: { json: { revision: number } };
                  }>(
                    `mutation SaveArtwork($input: SaveLayeredArtInput!) { saveLayeredArt(input: $input) { json } }`,
                    {
                      input: {
                        targetProject: this.ctx.projectId,
                        assetKey: targetAsset,
                        convertedCopy: isConvertedCopy,
                        requestId,
                        fileBase64,
                        targetCard: parsedTexture || cardKey === "active" ? null : cardKey,
                      },
                    }
                  );
                  if (typeof saveLayeredArt?.json?.revision === "number") {
                    localRevision = saveLayeredArt.json.revision;
                    return { revision: localRevision };
                  }
                } catch {
                  // Fall back to local revision increment when GraphQL storage is offline in tests
                }
              }
              localRevision += 1;
              if (
                cardKey !== "active" &&
                !parsedTexture &&
                typeof this.ctx.gqlClient?.commitProjectPatch === "function"
              ) {
                const head = await this.ctx.getHeadState();
                if (head.cardsMap?.[cardKey]) {
                  const nextMap: CardsMap = JSON.parse(JSON.stringify(head.cardsMap));
                  nextMap[cardKey] = { ...nextMap[cardKey], asepriteBase64: fileBase64 };
                  const committed = await this.ctx.gqlClient.commitProjectPatch({
                    projectId: this.ctx.projectId,
                    expectedBaseRevisionId: head.headRevisionId,
                    patches: [
                      {
                        op: "replace",
                        path: `/cards_map/${escapeJsonPointerSegment(cardKey)}`,
                        value: nextMap[cardKey],
                      },
                    ],
                    proposedCardsMap: nextMap,
                    source: "CHAT_TOOL",
                    summary: `Saved headless Besprited edit (${operation}) on ${cardKey}`,
                  });
                  if (committed.ok) this.ctx.onRevisionProduced?.(committed.revision.id);
                }
              }
              return { revision: localRevision };
            },
          }
        : undefined;

      const { runEditorOperation } = await import("../besprited-session");
      const frame = await runEditorOperation(
        this.ctx.userSub,
        this.ctx.projectId,
        cardKey,
        parsedAsset,
        action,
        {
          operationId: parsedOpId,
          headlessStore,
          fallbackAsset,
          texture: parsedTexture,
        }
      );
      const bytes = Buffer.from(frame.png, "base64");
      const image = await sharp(bytes, { limitInputPixels: 16777216 }).metadata();
      if (image.format !== "png" || !image.width || !image.height) {
        throw new Error("Invalid editor capture.");
      }
      const { userUploadStore } = await import("../user-files");
      const store = userUploadStore(this.ctx.userSub, this.ctx.accessToken);
      const summaryByAction: Record<typeof action.action, string> = {
        inspect: "Inspected the Besprited Aseprite document structure.",
        capture:
          frame.mode === "headless"
            ? "Rendered the saved Besprited document headlessly."
            : "Captured the open Besprited viewport.",
        paint: "Besprited saved the native pixel edit.",
        edit_batch: "Besprited applied the typed document edit batch and saved.",
        undo: "Besprited reverted the last pixel batch and saved.",
        redo: "Besprited reapplied the pixel batch and saved.",
        save: "Besprited saved the open document.",
      };
      try {
        const file = await store.putArtifact("besprited-" + frame.id + ".png", bytes, "image/png");
        return {
          summaryText: summaryByAction[action.action],
          structured: {
            kind: "data-bespritedCapture",
            operation,
            operationId: frame.operationId,
            mode: frame.mode,
            cardKey: frame.editor.card,
            asset: frame.editor.asset,
            revision: frame.revision,
            workspacePath: file.workspacePath,
            ...(frame.inspection ? { inspection: frame.inspection } : {}),
          },
          media: [
            {
              kind: "editor_capture",
              label: "Besprited viewport",
              mimeType: "image/png",
              base64Data: frame.png,
              width: image.width,
              height: image.height,
            },
          ],
        };
      } finally {
        store.close();
      }
    }
    if (referenceImage) {
      if (
        operation !== "art_pixel_snap_and_fix" &&
        operation !== "art_pixel_lint_rules" &&
        operation !== "art_pixel_palettize"
      ) {
        throw new Error("Choose a pixel operation for a reference image.");
      }
      const ref = uploadedFile(referenceImage);
      if (!ref || ref.owner !== this.ctx.userSub) throw new Error("Reference image unavailable.");
      const {userUploadStore} = await import("../user-files");
      const store = userUploadStore(this.ctx.userSub, this.ctx.accessToken ?? "");
      try {
        const {bytes} = await store.get(ref.name);
        const result = await this.ctx.sandboxClient.callInPodArtMcpTool<Record<string, unknown>>({
          toolName: operation, arguments: {...opArguments, base64_png: bytes.toString("base64")},
        });
        const {base64Png, ...diagnostics} = result;
        const preview = typeof base64Png === "string" && isRealPngBase64(base64Png)
          ? await store.put("effect-study.png", Buffer.from(base64Png, "base64")) : undefined;
        const urls = preview ? [uploadUrl(this.ctx.userSub, preview.name)] : [];
        return {
          summaryText: "Processed private reference image with " + operation + ".",
          structured: {kind: "data-effectStudy", operation, diagnostics, urls},
          media: urls.map(url => ({kind: "vfx_preview", label: "Corrected effect study", mimeType: "image/png", url, base64Data: ""})),
        };
      } finally { store.close(); }
    }
    const state = await this.ctx.getHeadState();
    const cardEntry = state.cardsMap?.[cardKey];
    const inlineAseBase64 =
      (typeof opArguments.aseprite_base64 === "string" ? opArguments.aseprite_base64 : undefined) ??
      cardEntry?.asepriteBase64 ??
      undefined;

    if (operation.startsWith("art_pixel_") && !opArguments.base64_png && !opArguments.path) {
      if (!inlineAseBase64) throw new Error("Choose a saved animation, private reference image, or PNG for pixel processing.");
      const doc = readAsepriteDocument(Buffer.from(inlineAseBase64, "base64"));
      const sheet = packFramesToSpriteSheetRgba(doc);
      const png = await sharp(Buffer.from(sheet.rgba), {
        raw: {width: sheet.sheetWidth, height: sheet.sheetHeight, channels: 4},
      }).png().toBuffer();
      opArguments.base64_png = png.toString("base64");
    }

    const isK8s =
      typeof this.ctx.sandboxClient.isKubernetesMode === "function" &&
      this.ctx.sandboxClient.isKubernetesMode();

    // Local binary-free TypeScript .aseprite handling when no K8s pod is present and no raw base64_png pixel op is requested
    if (!isK8s && !opArguments.base64_png && (inlineAseBase64 || opArguments.create_if_missing !== false) && !opArguments.path) {
      let doc = inlineAseBase64
        ? readAsepriteDocument(Buffer.from(inlineAseBase64, "base64"))
        : createBlankAsepriteDocument({
            width: typeof opArguments.width === "number" ? opArguments.width : 32,
            height: typeof opArguments.height === "number" ? opArguments.height : 32,
          });

      const targetFrames =
        typeof opArguments.frameCount === "number" ? Math.max(1, Math.min(32, opArguments.frameCount)) : doc.frames.length;
      while (doc.frames.length < targetFrames) {
        doc.frames.push({
          durationMs: celDurationMs(doc.frames.length),
          cels: [
            {
              layerIndex: 0,
              x: 0,
              y: 0,
              width: doc.width,
              height: doc.height,
              opacity: 255,
              rgba: new Uint8Array(doc.width * doc.height * 4),
            },
          ],
        });
      }

      if (operation === "art_ase_apply_ops") {
        if (typeof opArguments.pivotX === "number" && typeof opArguments.pivotY === "number") {
          doc = setDocumentFootPivot(doc, opArguments.pivotX, opArguments.pivotY);
        }
        // Paint localized pixels if provided: pixels: [{ frame?: 0, x, y, rgba: [r, g, b, a] }]
        if (Array.isArray(opArguments.pixels)) {
          for (const px of opArguments.pixels as Array<{
            frame?: number;
            x: number;
            y: number;
            rgba: [number, number, number, number];
          }>) {
            const fIdx = px.frame ?? 0;
            const frame = doc.frames[fIdx];
            const cel = frame?.cels[0];
            if (cel && px.x >= 0 && px.x < cel.width && px.y >= 0 && px.y < cel.height) {
              const off = (px.y * cel.width + px.x) * 4;
              cel.rgba[off] = px.rgba[0];
              cel.rgba[off + 1] = px.rgba[1];
              cel.rgba[off + 2] = px.rgba[2];
              cel.rgba[off + 3] = px.rgba[3];
            }
          }
        }
      }

      const encodedBytes = writeAsepriteDocument(doc);
      const updatedAseBase64 = Buffer.from(encodedBytes).toString("base64");
      const sheet = packFramesToSpriteSheetRgba(doc);
      const pngBuffer = await sharp(Buffer.from(sheet.rgba), {
        raw: { width: sheet.sheetWidth, height: sheet.sheetHeight, channels: 4 },
      })
        .png()
        .toBuffer();
      const sheetPngBase64 = pngBuffer.toString("base64");
      const unityMeta = buildUnityInlineSpriteSheetMetadata(doc, cardKey, sheetPngBase64);

      if (cardEntry && typeof this.ctx.gqlClient?.commitProjectPatch === "function" && operation !== "art_ase_inspect") {
        const nextMap: CardsMap = JSON.parse(JSON.stringify(state.cardsMap));
        nextMap[cardKey] = {
          ...nextMap[cardKey],
          asepriteBase64: updatedAseBase64,
        };
        const committed = await this.ctx.gqlClient.commitProjectPatch({
          projectId: this.ctx.projectId,
          expectedBaseRevisionId: state.headRevisionId,
          patches: [
            {
              op: "replace",
              path: `/cards_map/${escapeJsonPointerSegment(cardKey)}`,
              value: nextMap[cardKey],
            },
          ],
          proposedCardsMap: nextMap,
          source: "CHAT_TOOL",
          summary: `Edited .aseprite asset (${operation}) on ${cardKey}`,
        });
        if (committed.ok) {
          this.ctx.onRevisionProduced?.(committed.revision.id);
        }
      }

      const result = {
        width: doc.width,
        height: doc.height,
        frameCount: doc.frames.length,
        layerNames: doc.layers.map((l) => l.name),
        slices: doc.slices.map((s) => s.name),
        asepriteBase64: updatedAseBase64,
        spriteSheetSpec: unityMeta,
      };

      return {
        summaryText: `Executed ${operation} on ${cardKey} (${doc.width}x${doc.height}, ${doc.frames.length} frame(s)).`,
        structured: {
          kind: "data-asepriteOp" as const,
          cardKey,
          operation,
          result,
        },
        media: [
          {
            kind: "aseprite_sheet",
            label: `${cardKey} Sprite Sheet (${sheet.sheetWidth}x${sheet.sheetHeight})`,
            mimeType: "image/png",
            base64Data: sheetPngBase64,
            width: sheet.sheetWidth,
            height: sheet.sheetHeight,
            metadata: { cardKey, operation, frameCount: doc.frames.length },
          },
        ],
      };
    }

    if (
      operation !== "art_ase_inspect" &&
      operation !== "art_ase_apply_ops" &&
      operation !== "art_ase_export_unity_sheet" &&
      operation !== "art_pixel_snap_and_fix" &&
      operation !== "art_pixel_palettize" &&
      operation !== "art_pixel_lint_rules"
    ) {
      throw new Error(`Unsupported art sandbox operation: ${operation}`);
    }

    const artMcpArgs: Record<string, unknown> = {
      card_key: cardKey,
      ...opArguments,
    };
    if (
      operation === "art_ase_inspect" ||
      operation === "art_ase_apply_ops" ||
      operation === "art_ase_export_unity_sheet"
    ) {
      const explicitPath =
        typeof artMcpArgs.path === "string" && artMcpArgs.path.trim().length > 0
          ? artMcpArgs.path.trim()
          : typeof artMcpArgs.filePath === "string" && artMcpArgs.filePath.trim().length > 0
          ? artMcpArgs.filePath.trim()
          : typeof artMcpArgs.workspacePath === "string" &&
            artMcpArgs.workspacePath.trim().length > 0
          ? artMcpArgs.workspacePath.trim()
          : undefined;
      artMcpArgs.path =
        explicitPath ??
        activeSandboxAsepriteByCard.get(sessionSlotKey) ??
        activeSandboxAsepriteByCard.get(activeSlotKey) ??
        toSandboxWorkspaceAsepritePath(`${cardKey === "active" ? "sprite" : cardKey}.aseprite`)
          .workspacePath;
      if (
        typeof artMcpArgs.outputPngPath === "string" &&
        artMcpArgs.output_png_path === undefined
      ) {
        artMcpArgs.output_png_path = artMcpArgs.outputPngPath;
      }
      if (typeof artMcpArgs.gridCols === "number" && artMcpArgs.grid_cols === undefined) {
        artMcpArgs.grid_cols = artMcpArgs.gridCols;
      }
      if (
        typeof artMcpArgs.pixelsPerUnit === "number" &&
        artMcpArgs.pixels_per_unit === undefined
      ) {
        artMcpArgs.pixels_per_unit = artMcpArgs.pixelsPerUnit;
      } else if (typeof artMcpArgs.ppu === "number" && artMcpArgs.pixels_per_unit === undefined) {
        artMcpArgs.pixels_per_unit = artMcpArgs.ppu;
      }
    }
    if (
      typeof artMcpArgs.path === "string" &&
      artMcpArgs.path.startsWith("/workspace/") &&
      artMcpArgs.workspace_root === undefined
    ) {
      artMcpArgs.workspace_root = "/workspace";
    }

    const result = await this.ctx.sandboxClient.callInPodArtMcpTool<Record<string, unknown>>({
      toolName: operation,
      arguments: artMcpArgs,
    });

    const rawSheetBase64 =
      typeof result.base64Png === "string"
        ? result.base64Png
        : typeof (result.inlineSpriteSheetSpec as { base64Png?: unknown } | undefined)
            ?.base64Png === "string"
        ? (result.inlineSpriteSheetSpec as { base64Png: string }).base64Png
        : undefined;
    const sheetBase64 =
      rawSheetBase64 && isRealPngBase64(rawSheetBase64) ? rawSheetBase64 : undefined;
    const dimensions = sheetBase64 ? await sharp(Buffer.from(sheetBase64, "base64")).metadata() : undefined;

    return {
      summaryText: `Executed ${operation} on ${cardKey}.`,
      structured: {
        kind: "data-asepriteOp" as const,
        cardKey,
        operation,
        result,
      },
      media: sheetBase64 ? [{
        kind: "aseprite_sheet", label: cardKey + " (" + operation + ")", mimeType: "image/png",
        base64Data: sheetBase64, width: dimensions?.width, height: dimensions?.height,
        metadata: {cardKey, operation},
      }] : [],
    };
  }

  private async renderSpellVfxVisuals(params: {
    cardKey: string;
    effectCategory: string;
    durationSeconds: number;
    hierarchyJson: string;
    particleHierarchySpec: ParticleHierarchySpec;
    colorStopsHex: string[];
    caster?: string;
    target?: string;
  }): Promise<{
    durationSeconds?: number;
    scriptEvaluation?: string;
    filmstripBase64: string;
    filmstripWidth: number;
    filmstripHeight: number;
    filmstripUrl?: string;
    animatedUrl?: string;
    panelWidth?: number;
    panelHeight?: number;
    renderer: string;
    metrics?: import("../../native-hand-worker").UnityVfxMetrics;
    frames?: Array<Omit<import("../../native-hand-worker").UnityVfxFrameMetrics, "base64Png">>;
  }> {
    const vfxCacheKey = createHash("sha256")
      .update(
        JSON.stringify({
          userSub: this.ctx.userSub ?? "",
          cardKey: params.cardKey,
          hierarchyJson: params.hierarchyJson,
          effectCategory: params.effectCategory,
          durationSeconds: params.durationSeconds,
          caster: params.caster ?? null,
          target: params.target ?? null,
        })
      )
      .digest("hex");
    const cachedVisuals = recentVfxVisualsCache.get(vfxCacheKey);
    if (cachedVisuals) {
      return cachedVisuals;
    }

    let unityResult: import("../../native-hand-worker").UnityVfxFilmstripResponse | null = null;
    const isK8s =
      typeof this.ctx.sandboxClient?.isKubernetesMode === "function" &&
      this.ctx.sandboxClient.isKubernetesMode();

    const { requestVfxFilmstrip } = await import("../../native-hand-worker");
    const safeCat = params.effectCategory === "BUFF_AURA" ? "STATUS_AURA" : params.effectCategory;
    if (typeof requestVfxFilmstrip === "function") {
      unityResult = await requestVfxFilmstrip({
        spellCardId: params.cardKey,
        hierarchyJson: params.hierarchyJson,
        caster: params.caster,
        target: params.target,
        effectCategory: safeCat,
        durationSeconds: params.durationSeconds,
        frameCount: 8,
        fps: 60,
        includeFrames: true,
      }).catch(() => null);
    }

    if (!unityResult && isK8s && typeof this.ctx.sandboxClient.renderInPodVfxFilmstrip === "function") {
      unityResult = await this.ctx.sandboxClient
        .renderInPodVfxFilmstrip({
          name: params.cardKey,
          hierarchyJson: params.hierarchyJson,
          effectCategory: params.effectCategory,
          durationSeconds: params.durationSeconds,
          caster: params.caster,
          target: params.target,
          frameCount: 8,
          fps: 60,
        })
        .catch(() => null);
    }

    const script = params.particleHierarchySpec.luauScript;
    const expected = script?.apiVersion === 3 ? "plan" : "events";
    const scriptEvaluation = script?.source || script?.bytecodeB64
      ? unityResult?.metrics?.playback === expected ? expected : "not_evaluated"
      : undefined;
    if (unityResult?.filmstripBase64Png) {
      const filmstripBuf = Buffer.from(unityResult.filmstripBase64Png, "base64");
      let animatedBuf: Buffer | undefined = unityResult.animatedWebpBase64
        ? Buffer.from(unityResult.animatedWebpBase64, "base64")
        : undefined;

      // Assemble animated lossless WebP from Unity frames if the fallback HTTP renderer returned raw frames
      if (!animatedBuf && Array.isArray(unityResult.frames) && unityResult.frames.length > 0) {
        try {
          const frameImgs = await Promise.all(
            unityResult.frames
              .filter((f) => f.phase !== "removed" && f.phase !== "refresh")
              .filter((f) => typeof f.base64Png === "string" && f.base64Png.length > 0)
              .map(async (f) => ({
                ms: f.ms,
                raw: await sharp(Buffer.from(f.base64Png!, "base64"))
                  .ensureAlpha()
                  .raw()
                  .toBuffer({ resolveWithObject: true }),
              }))
          );
          if (frameImgs.length > 0) {
            const fw = frameImgs[0].raw.info.width;
            const fh = frameImgs[0].raw.info.height;
            const stacked = Buffer.concat(frameImgs.map((f) => f.raw.data));
            const delays = frameImgs.map((f, idx) =>
              idx + 1 < frameImgs.length
                ? Math.max(1, Math.min(600, frameImgs[idx + 1].ms - f.ms || 17))
                : Math.round((idx + 1) * 1000 / 60) - Math.round(idx * 1000 / 60)
            );
            animatedBuf = await sharp(stacked, {
              raw: { width: fw, height: fh * frameImgs.length, channels: 4, pageHeight: fh },
            })
              .webp({
                lossless: true,
                loop: 0,
                delay: delays,
              })
              .toBuffer();
          }
        } catch {
          animatedBuf = undefined;
        }
      }

      const [savedFilmstrip, savedAnimated] = await Promise.all([
        storePrivateArt(this.ctx, filmstripBuf, `${params.cardKey}-vfx-filmstrip.png`).catch(
          () => undefined
        ),
        animatedBuf
          ? storePrivateArt(this.ctx, animatedBuf, `${params.cardKey}-vfx-preview.webp`).catch(
              () => undefined
            )
          : Promise.resolve(undefined),
      ]);

      const builtVisuals = {
        durationSeconds: unityResult.durationSeconds,
        scriptEvaluation,
        filmstripBase64: unityResult.filmstripBase64Png,
        filmstripWidth: unityResult.width,
        filmstripHeight: unityResult.height,
        filmstripUrl: savedFilmstrip?.artUrl,
        animatedUrl: savedAnimated?.artUrl,
        panelWidth: unityResult.panelWidth,
        panelHeight: unityResult.panelHeight,
        renderer: unityResult.renderer || "unity-headless",
        metrics: unityResult.metrics,
        frames: unityResult.frames?.map(({ base64Png: _omit, ...rest }) => rest),
      };
      if (recentVfxVisualsCache.size >= 32) {
        const oldest = recentVfxVisualsCache.keys().next().value;
        if (oldest) recentVfxVisualsCache.delete(oldest);
      }
      recentVfxVisualsCache.set(vfxCacheKey, builtVisuals);
      return builtVisuals;
    }

    const fallback = await renderVfxPreviewPng(
      params.cardKey,
      params.particleHierarchySpec,
      params.colorStopsHex
    );
    return {
      scriptEvaluation,
      filmstripBase64: fallback.base64Data,
      filmstripWidth: fallback.width,
      filmstripHeight: fallback.height,
      renderer: "cel-strip-fallback",
    };
  }

  private formatVfxPreviewOutputs(
    cardKey: string,
    effectCategory: string,
    durationSeconds: number,
    visuals: Awaited<ReturnType<SpellsourceToolCore["renderSpellVfxVisuals"]>>
  ) {
    const vfxPreview = {
      renderer: visuals.renderer,
      scriptEvaluation: visuals.scriptEvaluation,
      durationSeconds: visuals.durationSeconds ?? durationSeconds,
      filmstripUrl: visuals.filmstripUrl,
      animatedUrl: visuals.animatedUrl,
      width: visuals.filmstripWidth,
      height: visuals.filmstripHeight,
      panelWidth: visuals.panelWidth,
      panelHeight: visuals.panelHeight,
      metrics: visuals.metrics,
      critique: vfxCritique(visuals.metrics?.warnings ?? []),
      frames: visuals.frames,
    };
    const previewMedia: SpellsourceMediaAttachment = {
      kind: "vfx_preview",
      label:
        visuals.renderer === "unity-headless"
          ? `Unity VFX filmstrip: ${cardKey} (${effectCategory})`
          : `Emitter storyboard: ${cardKey} (${effectCategory})`,
      mimeType: "image/png",
      base64Data: visuals.filmstripBase64,
      ...(visuals.filmstripUrl ? { url: visuals.filmstripUrl } : {}),
      width: visuals.filmstripWidth,
      height: visuals.filmstripHeight,
      metadata: {
        cardKey,
        effectCategory,
        durationSeconds: visuals.durationSeconds ?? durationSeconds,
        capture: visuals.renderer === "unity-headless" ? "unity-filmstrip" : "diagram",
        ...(visuals.metrics ? { metrics: visuals.metrics } : {}),
      },
    };
    return { vfxPreview, previewMedia };
  }

  private async applyEffect(
    cardKey: string,
    field: "particleHierarchyJson" | "statusVisualJson",
    value: string,
    original: AuthoringCardEntry,
    summary: string,
  ) {
    // Compiling an effect can take longer than generating the card's sprite.
    // Merge into the latest card while refusing to overwrite a concurrent edit
    // of the very same effect.
    return this.serializeArtWrite(async () => {
      const state = await this.ctx.getHeadState();
      const current = state.cardsMap[cardKey];
      if (!current || original.cardDesc.id !== current.cardDesc.id ||
          original.cardDesc.art?.[field] !== current.cardDesc.art?.[field]) {
        throw new Error(`The effect on ${cardKey} changed. Read the current revision before editing it.`);
      }
      const art = playableCardArt({...current.cardDesc.art, [field]: value});
      const edited = {...current, cardDesc: {...current.cardDesc, art}};
      const saved = await this.commitCardArt(state, {[cardKey]: edited}, summary);
      return {...saved, edited};
    });
  }

  async buildSpellVfx(
    rawInput: z.input<typeof buildSpellVfxInputSchema>
  ): Promise<SpellsourceToolOutput> {
    const {
      cardKey,
      animationCardKey,
      referenceSheet,
      clips,
      fitActor,
      caster,
      target,
      effectCategory,
      durationSeconds = effectCategory === "PROJECTILE" ? 1 : 0.8,
      colorStopsHex,
      hierarchySpecOverride,
      hierarchyPath,
      hierarchySha256,
      hierarchyPatches,
      luauScript,
      luauPreset,
      probeTargetCardId,
      validateOnly = false,
      statusCompanion,
      previewOnly = false,
      battlefieldStudy,
    } = buildSpellVfxInputSchema.parse(rawInput);

    const state = await this.ctx.getHeadState();
    const entry = state.cardsMap?.[cardKey];
    if (battlefieldStudy?.action === "attack" && !hierarchyPath) {
      if (!previewOnly || validateOnly || hierarchySha256 || hierarchySpecOverride || luauScript ||
          luauPreset || hierarchyPatches || statusCompanion || clips || animationCardKey || referenceSheet) {
        throw new Error("A physical attack uses previewOnly and a recorded turn, without a spell artifact.");
      }
      const position = await resolveBattlefieldStudy(battlefieldStudy, cardKey, state.cardsMap);
      return {
        summaryText: "Play the recorded attack with " + position.source.name + ". No match or card changed.",
        structured: {kind:"data-vfxPreview" as const, cardKey, previewOnly:true, battlefieldStudy:position},
      };
    }
    if (battlefieldStudy && (!previewOnly || !hierarchyPath || !hierarchySha256 || validateOnly ||
        luauScript || luauPreset || hierarchyPatches || statusCompanion || effectCategory === "BUFF_AURA")) {
      throw new Error("Use an unchanged, checked spell artifact with previewOnly, hierarchyPath and hierarchySha256 for a battlefield study.");
    }
    if (!entry && !battlefieldStudy && !(validateOnly && (hierarchyPath || hierarchySpecOverride)))
      throw new Error(`Unknown project card: ${cardKey}`);
    if (hierarchySha256 && !hierarchyPath) throw new Error("hierarchySha256 requires hierarchyPath.");
    if (statusCompanion) {
      if (luauScript || luauPreset || hierarchyPath || hierarchySpecOverride || hierarchyPatches || clips || animationCardKey || referenceSheet)
        throw new Error("Provide statusCompanion separately from a particle hierarchy.");
      const {compiled, validation} = await compileStatusCompanion(statusCompanion);
      if (validateOnly || previewOnly) return {
        summaryText: `Checked status drawing without saving. ${summarizeLuauValidation(validation)}.`,
        structured: {kind:"data-vfxValidation", cardKey, luauValidation: validation},
      };
      const existing = JSON.parse(entry.cardDesc.art?.statusVisualJson || "{}");
      if (!existing || typeof existing !== "object" || Array.isArray(existing)) throw new Error("Expected a status visual object.");
      const status = JSON.stringify({...existing, luauCompanion: compiled});
      const summary = `Applied status drawing to ${cardKey}`;
      const {confirmation, result, edited} = await this.applyEffect(cardKey, "statusVisualJson", status, entry, summary);
      if (confirmation) return confirmation;
      if (!result.ok) return {summaryText: `Revision conflict while applying a status to ${cardKey}.`,
        structured: {kind:"data-cardPatch", status:"CONFLICT", conflict:result.conflict}};
      return {summaryText: summary, structured: {kind:"data-cardPatch", status:"COMMITTED", revisionId:result.revision.id,
        updatedCardKeys:[cardKey], cardsMap:{[cardKey]:edited}, luauValidation:validation}};
    }
    if ([referenceSheet, animationCardKey, clips, hierarchySpecOverride, hierarchyPath].filter(Boolean).length > 1) {
      throw new Error("Choose one animation source, a list of clips, or a complete hierarchy.");
    }
    const sprites = [];
    let documents = 0;
    for (const clip of clips ?? (referenceSheet || animationCardKey ? [{ referenceSheet, animationCardKey }] : [])) {
      const role = "role" in clip ? clip.role : undefined;
      const pngUrl = "pngUrl" in clip ? clip.pngUrl : undefined;
      const directional = "directional" in clip && clip.directional;
      if (directional && role !== "head") throw new Error("Directional clips require the head role.");
      if (clip.referenceSheet === "combat_fragments" && (role !== "fragment" || !("tag" in clip && clip.tag))) {
        throw new Error("Choose a combat_fragments tag for the fragment role.");
      }
      if ([clip.referenceSheet, clip.animationCardKey, pngUrl].filter(Boolean).length !== 1) {
        throw new Error("Each clip needs one bundled sheet, project animation, or private PNG.");
      }
      if (pngUrl && "columns" in clip) {
        const ref = uploadedFile(pngUrl);
        if (!ref || ref.owner !== this.ctx.userSub) throw new Error("Reference image unavailable.");
        const { userUploadStore } = await import("../user-files");
        const store = userUploadStore(this.ctx.userSub, this.ctx.accessToken ?? "");
        try {
          const { bytes } = await store.get(ref.name);
          const png = sharp(bytes, { limitInputPixels: 4194304 });
          const meta = await png.metadata();
          if (meta.format !== "png" || !meta.hasAlpha || clip.tag) {
            throw new Error("Use an RGBA PNG with a transparent background. Tags require Aseprite.");
          }
          sprites.push({ role, name: role, ...(directional ? { directional } : {}), base64_png: (await png.png().toBuffer()).toString("base64"),
            grid_cols: clip.columns, grid_rows: clip.rows, frame_count: clip.frameCount ?? clip.columns * clip.rows });
        } finally {
          store.close();
        }
      } else {
        const name = clip.referenceSheet ?? clip.animationCardKey!;
        const source = clip.referenceSheet ? (await effectAsset(name + ".aseprite")).toString("base64")
          : state.cardsMap?.[name]?.asepriteBase64;
        if (!source) throw new Error(`No saved Aseprite animation on ${name}`);
        sprites.push({ name, aseprite_base64: source, ...(role ? { role } : {}), ...(directional ? { directional } : {}),
          ...("tag" in clip && clip.tag ? { tag: clip.tag } : {}) });
        documents++;
      }
    }

    let particleHierarchySpec: ParticleHierarchySpec;
    let artifact;
    if (hierarchyPath) {
      const file = await readWorkspaceArtBytes(this.ctx, hierarchyPath);
      if (!file) throw new Error("VFX artifact unavailable. Check the workspace path.");
      const digest = createHash("sha256").update(file.bytes).digest("hex");
      if (hierarchySha256 && digest !== hierarchySha256) {
        throw new Error("The VFX artifact changed. Rebuild and preview the updated effect before attaching it.");
      }
      artifact = { hierarchyPath, hierarchySha256: digest };
      const raw = JSON.parse(file.bytes.toString("utf8"));
      if (!raw?.actorEvents && (raw?.schemaVersion !== "1.0" || !raw.root?.name || !Array.isArray(raw.inlineTextures)
          || raw.effectCategory !== (effectCategory === "BUFF_AURA" ? "OngoingStatus" : "SpellVfx"))) {
        throw new Error("Expected a ParticleHierarchySpec 1.0 artifact matching effectCategory. Use BUFF_AURA for OngoingStatus.");
      }
      particleHierarchySpec = raw;
    } else if (hierarchySpecOverride) {
      particleHierarchySpec = JSON.parse(JSON.stringify(hierarchySpecOverride)) as unknown as ParticleHierarchySpec;
    } else {
      const vfxOut = await this.ctx.sandboxClient.callInPodArtMcpTool<{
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
          ...(fitActor ? {fit_actor: fitActor} : {}),
          ...(sprites.length ? { sprites } : {}),
        },
      });

      if (!vfxOut.particleHierarchySpec?.root || !vfxOut.particleHierarchyJson) {
        throw new Error("The art sandbox did not return a playable particle hierarchy.");
      }
      if (documents && vfxOut.embeddedAsepriteCount !== documents) {
        throw new Error("The art sandbox did not compile the selected animation.");
      }
      particleHierarchySpec = vfxOut.particleHierarchySpec;
      if ((effectCategory === "IMPACT" || effectCategory === "AOE_NOVA") && !particleHierarchySpec.root.particleSystem) {
        // Compatibility with older sandbox images which returned three stages for every category.
        const hitNode = particleHierarchySpec.root.children?.find(
          node => node && typeof node === "object" && "name" in node && node.name === "Hit"
        );
        const hit = z.object({
          name: z.string(),
          particleSystem: z.object({
            main: z.object({ startLifetime: z.record(z.string(), z.unknown()) }).passthrough(),
          }).passthrough(),
        }).passthrough().parse(hitNode);
        const main = hit.particleSystem.main;
        particleHierarchySpec = {
          ...particleHierarchySpec,
          root: {
            ...hit,
            name: cardKey,
            missileView: null,
            particleSystem: {
              ...hit.particleSystem,
              main: {
                ...main,
                duration: durationSeconds,
                loop: false,
                startLifetime: { ...main.startLifetime, constant: durationSeconds, constantMax: durationSeconds },
              },
            },
          },
        };
      }
    }

    if (hierarchyPatches && hierarchyPatches.length > 0) {
      particleHierarchySpec = applyRfc6902Patches(particleHierarchySpec, hierarchyPatches);
    }

    if (Object.keys(particleHierarchySpec).some(key => key.toLowerCase() === "actorevents" && key !== "actorEvents"))
      throw new Error("Use the exact field name actorEvents.");
    const actorEdit = Object.hasOwn(particleHierarchySpec, "actorEvents");
    if (battlefieldStudy?.action === "attack" && !actorEdit)
      throw new Error("A custom attack preview requires an actorEvents artifact.");
    const previousHierarchy = entry?.cardDesc.art?.particleHierarchyJson;
    if (luauPreset && luauScript) throw new Error("Choose luauPreset or provide your own luauScript.");
    const preset = luauPreset ? await readPlanPreset(luauPreset) : undefined;
    let luauValidation;
    let actorEventValidation;
    if (actorEdit) {
      if (luauScript || preset || (battlefieldStudy && battlefieldStudy.action !== "attack"))
        throw new Error("Place Luau inside each actorEvents hierarchy. Use an attack for a battlefield preview.");
      if (previewOnly && !battlefieldStudy && !validateOnly)
        throw new Error("Preview actorEvents on a battlefieldStudy attack that exercises the selected hook.");
      if (entry && entry.cardDesc.type !== "MINION")
        throw new Error("Select a minion for actorEvents.");
      const attacker = battlefieldStudy?.player0.boardMinions[battlefieldStudy.attackerIndex ?? -1]?.cardId;
      const position = battlefieldStudy && await resolveBattlefieldStudy(battlefieldStudy, attacker ?? "", state.cardsMap);
      const actors = position?.players.flatMap(player => player.units).filter(unit => unit.cardId === cardKey);
      if (position && !actors?.length && !(entry && particleHierarchySpec.actorEvents?.summon))
        throw new Error("Place the minion named by cardKey on the recorded board, or use a project minion summoned by its triggers.");
      const merged = mergeActorEvents(previousHierarchy ?? actors?.[0]?.particleHierarchyJson, particleHierarchySpec);
      const checked = await validateVfxJson(JSON.stringify(merged), cardKey, probeTargetCardId);
      particleHierarchySpec = JSON.parse(checked.hierarchyJson);
      actorEventValidation = checked.actorEventValidation;
      luauValidation = checked.validation;
      const details = {cardKey, ...artifact, actorEventValidation, luauValidation};
      if (validateOnly) {
        const coverage = Object.entries(actorEventValidation ?? {}).map(([name, report]) =>
          name + " " + summarizeLuauValidation(report)).join(" · ");
        return {summaryText: `Checked actor events on ${cardKey} without saving. ${coverage}`.trim(),
          structured: {kind:"data-vfxValidation", ...details}};
      }
      if (position && actors) {
        for (const actor of actors) actor.particleHierarchyJson = checked.hierarchyJson;
        if (!actors.length) {
          const art = entry.cardDesc.art;
          position.summonedActor = {cardId:cardKey, particleHierarchyJson:checked.hierarchyJson,
            sprite:art?.battlefieldSprite?.named ?? art?.sprite?.named};
        }
        return {summaryText: `Play the recorded attack with custom animations on ${cardKey}. No card or match changed.`,
          structured: {kind:"data-vfxPreview", ...details, previewOnly:true, battlefieldStudy:position}};
      }
    } else {
      const prepared = await prepareVfxHierarchy(particleHierarchySpec, luauScript ?? preset, probeTargetCardId, cardKey);
      particleHierarchySpec = prepared.spec;
      luauValidation = prepared.validation;
      if (!previewOnly && !validateOnly && previousHierarchy?.includes('"actorEvents"')) {
        const existing = JSON.parse(previousHierarchy);
        if (existing?.actorEvents) particleHierarchySpec = {...particleHierarchySpec, actorEvents: existing.actorEvents};
      }
    }
    if (validateOnly) {
      if (!luauValidation) throw new Error("Supply luauScript to check a VFX program.");
      return {
        summaryText: `Validated Luau without rendering or saving. ${summarizeLuauValidation(luauValidation)}.`,
        structured: { kind: "data-vfxValidation", cardKey, luauValidation, ...artifact, ...(preset ? { luauScript: preset } : {}) },
      };
    }

    if (battlefieldStudy) {
      if (!luauValidation || !particleHierarchySpec.luauScript) throw new Error("A battlefield study needs a validated Luau spell.");
      const position = await resolveBattlefieldStudy(battlefieldStudy, cardKey, state.cardsMap);
      return {
        summaryText: `Play ${cardKey} on the recorded Unity battlefield (turn ${position.turn}). No card or match state changed.`,
        structured: {
          kind: "data-vfxPreview" as const,
          previewOnly: true,
          ...artifact, battlefieldStudy: position, cardKey, effectCategory, particleHierarchySpec, luauValidation,
          ...(entry?.cardDesc ? {cardDesc: {name: entry.cardDesc.name, description: entry.cardDesc.description,
            baseManaCost: entry.cardDesc.baseManaCost}} : {}),
        },
      };
    }

    const hierarchyJson = JSON.stringify(particleHierarchySpec);
    if (previewOnly) {
      const visuals = await this.renderSpellVfxVisuals({
        caster, target,
        cardKey,
        effectCategory,
        durationSeconds,
        hierarchyJson,
        particleHierarchySpec,
        colorStopsHex,
      });
      const { vfxPreview, previewMedia } = this.formatVfxPreviewOutputs(
        cardKey,
        effectCategory,
        durationSeconds,
        visuals
      );
      const warnings = [...(visuals.metrics?.warnings ?? [])];
      if (visuals.scriptEvaluation === "not_evaluated") warnings.push("Luau was not evaluated by this preview");
      const warnSuffix = warnings.length ? ` Warnings: ${warnings.join(", ")}.` : "";
      const effectSource =
        "particle effect " + createHash("sha256").update(hierarchyJson).digest("hex").slice(0, 12);
      return {
        summaryText: `Rendered ${visuals.renderer} VFX filmstrip preview for ${cardKey} (${effectCategory}, ${Number((visuals.durationSeconds ?? durationSeconds).toFixed(3))}s) without committing.${warnSuffix} Inspect the filmstrip and metrics, iterate with hierarchyPatches if needed, then call build_spell_vfx with previewOnly: false to attach.`,
        structured: {
          kind: "data-vfxPreview" as const,
          previewOnly: true,
          ...artifact,
          cardKey,
          cardDesc: {...entry.cardDesc, art: {...entry.cardDesc.art, particleHierarchyJson: hierarchyJson}},
          effectCategory,
          effectSource,
          durationSeconds,
          particleHierarchySpec,
          vfxPreview: { ...vfxPreview, luauValidation },
        },
        media: [previewMedia],
      };
    }

    const {confirmation, result: commitRes, edited} = await this.applyEffect(
      cardKey, "particleHierarchyJson", hierarchyJson, entry,
      actorEdit ? `Attached actor animations to ${cardKey}` : `Attached ${effectCategory} ParticleHierarchySpec VFX to ${cardKey}`,
    );
    if (confirmation) {
      const visuals = actorEdit ? undefined : await this.renderSpellVfxVisuals({
        caster, target,
        cardKey,
        effectCategory,
        durationSeconds,
        hierarchyJson,
        particleHierarchySpec,
        colorStopsHex,
      }).catch(() => undefined);
      const formatted = visuals
        ? this.formatVfxPreviewOutputs(cardKey, effectCategory, durationSeconds, visuals)
        : undefined;
      const effectSource =
        "particle effect " + createHash("sha256").update(hierarchyJson).digest("hex").slice(0, 12);
      return {
        summaryText: confirmation.summaryText + (artifact
          ? " After confirmation reuse the same inputs including hierarchyPath and hierarchySha256."
          : actorEdit ? " After confirmation reuse the same actorEvents override."
          : " To apply the preview after confirmation, pass this exact particleHierarchySpec as hierarchySpecOverride."),
        structured: {
          ...confirmation.structured,
          kind: "data-effectProposal",
          ...artifact,
          cardKey,
          effectSource,
          previousHierarchy,
          ...(actorEdit ? {actorEventValidation} : {particleHierarchySpec}),
          cardDesc: edited.cardDesc,
          ...(formatted ? { vfxPreview: { ...formatted.vfxPreview, luauValidation } } : { luauValidation }),
        },
        ...(formatted ? { media: [formatted.previewMedia] } : {}),
      };
    }

    if (!commitRes.ok) {
      return {
        summaryText: `Revision conflict while attaching VFX to ${cardKey}.`,
        structured: {
          kind: "data-cardPatch" as const,
          status: "CONFLICT" as const,
          conflict: commitRes.conflict,
        },
      };
    }

    if (actorEdit) return {
      summaryText: `Saved actor animations on ${cardKey}.`,
      structured: {kind:"data-cardPatch", status:"COMMITTED", cardKey, ...artifact, actorEventValidation,
        revisionId:commitRes.revision.id, updatedCardKeys:[cardKey], cardsMap:{[cardKey]: edited}},
    };

    const [visuals, nativeFace] = await Promise.all([
      this.renderSpellVfxVisuals({
        caster, target,
        cardKey,
        effectCategory,
        durationSeconds,
        hierarchyJson,
        particleHierarchySpec,
        colorStopsHex,
      }),
      renderCardFramePng(cardKey, edited).catch(() => undefined),
    ]);
    const { vfxPreview, previewMedia } = this.formatVfxPreviewOutputs(
      cardKey,
      effectCategory,
      durationSeconds,
      visuals
    );
    const webglCommands: UnityBridgeCommandPayload[] = [
      {
        action: "set_authoring_mode",
        mode: "vfx_preview",
        selectedCardId: cardKey,
        caster, target, spellCardId: cardKey,
        hierarchyJson,
      },
      { action: "control_particles", playbackAction: "restart" },
    ];

    const structured = {
      kind: "data-webglCommand" as const,
      status: "COMMITTED",
      ...artifact,
      cardKey,
      cardDesc: edited.cardDesc,
      revisionId: commitRes.revision.id,
      webglCommand: {
        action: "set_authoring_mode",
        mode: "vfx_preview",
        hierarchyJson,
        particleHierarchyJson: hierarchyJson,
        caster, target, spellCardId: cardKey,
      },
      webglCommands,
      particleHierarchySpec,
      previousHierarchy,
      vfxPreview: { ...vfxPreview, luauValidation },
    };

    return {
      summaryText: `Built 12 FPS cel / 60 FPS motion ${effectCategory} ParticleHierarchySpec VFX on ${cardKey} (${visuals.renderer}) and emitted Unity WebGL preview commands.${
        visuals.metrics?.warnings?.length ? ` Warnings: ${visuals.metrics.warnings.join(", ")}.` : ""
      }`,
      structured,
      media: [
        previewMedia,
        ...(nativeFace ? [{
          kind: "card_render" as const, label: "Native hand preview · " + cardKey, mimeType: nativeFace.mimeType,
          base64Data: nativeFace.base64Data, width: nativeFace.width, height: nativeFace.height,
          metadata: {cardKey, revisionId: commitRes.revision.id, capture: "native-hand"},
        }] : []),
      ],
      resources: [
        {
          uri: `spellsource://projects/${this.ctx.projectId}/vfx/${encodeURIComponent(cardKey)}.json`,
          mimeType: "application/json",
          text: canonicalJsonStringify(particleHierarchySpec, 2),
        },
      ],
      webglCommands,
    };
  }

  async manageGameSession(
    rawInput: z.input<typeof manageGameSessionInputSchema>
  ): Promise<SpellsourceToolOutput> {
    const args = manageGameSessionInputSchema.parse(rawInput);
    const state = await this.ctx.getHeadState();

    if (args.operation === "share_snapshot" || args.operation === "revoke_snapshot_link") {
      let snapshotId = args.fromSnapshotId;
      const share = args.operation === "share_snapshot";
      if (share && !snapshotId && args.sessionId) {
        const snapshot = await this.ctx.gqlClient.saveAuthoringSnapshot({
          projectId: this.ctx.projectId, pinnedRevisionId: state.headRevisionId, sessionId: args.sessionId,
          label: args.snapshotLabel || "Shared playtest", cardsManifestJson: state.cardsMap,
        });
        snapshotId = snapshot.id;
      }
      if (!snapshotId) throw new Error("Supply the saved snapshot ID or a live session to share.");
      const data = await this.ctx.gqlClient.executeGraphQL<{setSnapshotPlayLink:{json:{token: string | null}}}>(
        "mutation ShareSnapshot($input: SetSnapshotPlayLinkInput!) {setSnapshotPlayLink(input:$input){json}}",
        {input:{snapshot:snapshotId, enabled:share}}
      );
      const token = data.setSnapshotPlayLink.json.token;
      return {
        summaryText: share ? "Guests can play their own copy from this position." : "Snapshot link revoked.",
        structured: {snapshotId, playUrl: token ? "/playtest/" + encodeURIComponent(token) : null},
      };
    }

    if (args.operation === "start_match") {
      const customBoard = args.battlefield && await prepareBattlefield(this.ctx, args.battlefield);
      const session = await this.ctx.gqlClient.startAuthoringMatch({
        projectId: this.ctx.projectId,
        revisionId: state.headRevisionId,
        mode: args.mode!,
        scenario: args.scenario,
        fromSnapshotId: args.fromSnapshotId,
        compatibilityMode: args.compatibilityMode,
      });

      const matchState =
        typeof this.ctx.gqlClient.getAuthoringMatchState === "function"
          ? await this.ctx.gqlClient.getAuthoringMatchState({ sessionId: session.id })
          : null;

      const webglCommands: UnityBridgeCommandPayload[] = [
        {
          action: "set_authoring_mode",
          mode: "live_match",
        },
        {
          action: "connect_authoring_match",
          playerKey: session.playerKey,
          playerSecret: session.playerSecret,
          mode: session.mode,
          ...(customBoard && {battlefieldJson: JSON.stringify(customBoard.battlefield)}),
        },
      ];

      const media: SpellsourceMediaAttachment[] = [];
      if (args.includeBoardDiagram) {
        const diagram = await renderBoardDiagramPng({
          ...matchState,
          label: `Live Match (${session.mode}${session.compatibilityMode ? ` / ${session.compatibilityMode}` : ""})`,
        });
        media.push({
          kind: "board_diagram",
          label: `Match ${session.id} Board`,
          mimeType: "image/png",
          base64Data: diagram.base64Data,
          width: diagram.width,
          height: diagram.height,
          metadata: { sessionId: session.id, mode: session.mode, uiOnly: true },
        });
      }

      return {
        summaryText: `Started ${session.mode} authoring match session ${session.id}${
          session.compatibilityMode ? ` (tier: ${session.compatibilityMode})` : ""
        }.`,
        structured: {
          kind: "data-liveSession" as const,
          operation: "start_match" as const,
          session,
          matchState,
          webglCommand: {
            action: "connect_authoring_match",
            playerKey: session.playerKey,
            playerSecret: session.playerSecret,
            mode: session.mode,
            ...(customBoard && {battlefieldJson: JSON.stringify(customBoard.battlefield)}),
          },
          webglCommands,
        },
        ...(media.length > 0 ? { media } : {}),
        webglCommands,
      };
    }

    if (args.operation === "inspect_state") {
      const matchState = await this.ctx.gqlClient.getAuthoringMatchState({
        sessionId: args.sessionId,
        gameId: args.gameId,
      });
      const media: SpellsourceMediaAttachment[] = [];
      if (args.includeBoardDiagram && matchState) {
        const diagram = await renderBoardDiagramPng(matchState);
        media.push({
          kind: "board_diagram",
          label: `Match State Turn ${matchState.turnNumber}`,
          mimeType: "image/png",
          base64Data: diagram.base64Data,
          width: diagram.width,
          height: diagram.height,
        });
      }
      const webglCommands: UnityBridgeCommandPayload[] = matchState
        ? [
            {
              action: "load_visual_snapshot",
              gameStateJson: JSON.stringify(matchState.gameState ?? {}),
            },
          ]
        : [];
      return {
        summaryText: matchState
          ? `Match ${matchState.sessionId} at Turn ${matchState.turnNumber}: ${
              matchState.actions?.all.length ?? 0
            } legal action(s).`
          : "No active authoring match state found.",
        structured: {
          kind: "data-liveSession" as const,
          operation: "inspect_state" as const,
          matchState,
          webglCommands,
        },
        ...(media.length > 0 ? { media } : {}),
        webglCommands,
      };
    }

    if (args.operation === "play_action") {
      if (!args.sessionId) throw new Error("sessionId is required for play_action");
      const nextState = await this.ctx.gqlClient.playAuthoringMatchAction({
        sessionId: args.sessionId,
        playerSecret: args.playerSecret ?? "",
        actionIndex: args.actionIndex ?? 0,
      });
      const media: SpellsourceMediaAttachment[] = [];
      if (args.includeBoardDiagram) {
        const diagram = await renderBoardDiagramPng(nextState);
        media.push({
          kind: "board_diagram",
          label: `After Action #${args.actionIndex ?? 0} (Turn ${nextState.turnNumber})`,
          mimeType: "image/png",
          base64Data: diagram.base64Data,
          width: diagram.width,
          height: diagram.height,
        });
      }
      return {
        summaryText: `${nextState.summary ?? `Played action #${args.actionIndex ?? 0}`} (${
          nextState.actions?.all.length ?? 0
        } next legal actions).`,
        structured: {
          kind: "data-liveSession" as const,
          operation: "play_action" as const,
          matchState: nextState,
        },
        ...(media.length > 0 ? { media } : {}),
      };
    }

    if (args.operation === "steer_match") {
      const outcome = await this.ctx.gqlClient.steerAuthoringMatch({
        sessionId: args.sessionId,
        gameId: args.gameId,
        action: args.steerAction ?? "DRAW_OR_INJECT_CARD",
        payload: args.steerPayload ?? {},
      });
      const media: SpellsourceMediaAttachment[] = [];
      if (args.includeBoardDiagram && outcome.state) {
        const diagram = await renderBoardDiagramPng(outcome.state);
        media.push({
          kind: "board_diagram",
          label: `Steered Board (${args.steerAction ?? "DRAW_OR_INJECT_CARD"})`,
          mimeType: "image/png",
          base64Data: diagram.base64Data,
          width: diagram.width,
          height: diagram.height,
        });
      }
      const webglCommands = outcome.state
        ? [
            {
              action: "load_visual_snapshot",
              serverGameMessage: {
                localPlayerId: 0,
                gameState: outcome.state.gameState,
              },
            },
            {
              action: "get_game_state",
            },
          ]
        : [{ action: "get_game_state" }];
      return {
        summaryText: outcome.summary,
        structured: {
          kind: "data-liveSession" as const,
          operation: "steer_match" as const,
          outcome,
          webglCommands,
        },
        ...(media.length > 0 ? { media } : {}),
        webglCommands,
      };
    }

    if (args.operation === "touch_live_game") {
      const touchOutcome = await this.ctx.gqlClient.touchLiveMatchViaToken({
        touchOperation: args.touchOperation ?? "is_in_match",
        entityId: args.entityId,
        actionIndex: args.actionIndex,
        repliesTo: args.repliesTo,
        discardedCardIndices: args.discardedCardIndices,
        emote: args.emote,
      });
      return {
        summaryText: touchOutcome.summary,
        structured: {
          kind: "data-liveSession" as const,
          operation: "touch_live_game" as const,
          touchOutcome,
          webglCommands: [{ action: "get_game_state" }],
        },
        webglCommands: [{ action: "get_game_state" }],
      };
    }

    if (args.operation === "list_snapshots") {
      const snapshots = await this.ctx.gqlClient.listSnapshots(this.ctx.projectId);
      return {
        summaryText: `Found ${snapshots.length} saved game snapshot(s) for project ${this.ctx.projectId}.`,
        structured: {
          kind: "data-snapshotsList" as const,
          operation: "list_snapshots" as const,
          snapshots,
        },
      };
    }

    if (args.operation === "start_constructed_bot_match") {
      if (!args.deckId) throw new Error("deckId is required for start_constructed_bot_match");
      const launched = await this.ctx.gqlClient.startConstructedBotMatch({
        deckId: args.deckId,
        queueId: args.queueId,
        botDeckId: args.botDeckId,
      });
      const webglCommands: UnityBridgeCommandPayload[] = launched.session
        ? [
            { action: "set_authoring_mode", mode: "live_match" },
            {
              action: "connect_authoring_match",
              playerKey: launched.session.playerKey,
              playerSecret: launched.session.playerSecret,
              mode: "BOT",
            },
          ]
        : [{ action: "set_authoring_mode", mode: "live_match" }];
      return {
        summaryText: `Enqueued constructed deck ${args.deckId} into AI bot queue ${launched.queueId}.`,
        structured: {
          kind: "data-liveSession" as const,
          operation: "start_constructed_bot_match" as const,
          ...launched,
          webglCommands,
        },
        webglCommands,
      };
    }

    if (args.operation === "submit_rogue_treasure") {
      if (!args.cardKey) throw new Error("cardKey is required for submit_rogue_treasure");
      const submission = await this.ctx.gqlClient.submitRogueTreasure(
        state.headRevisionId,
        args.cardKey
      );
      return {
        summaryText: `Submitted Rogue passive treasure '${args.cardKey}' (${submission.reviewStatus}).`,
        structured: {
          kind: "data-rogueSubmission" as const,
          operation: "submit_rogue_treasure" as const,
          cardKey: args.cardKey,
          revisionId: state.headRevisionId,
          submission,
        },
      };
    }

    if (args.operation === "start_shared_match") {
      if (!args.cardKey) throw new Error("cardKey is required for start_shared_match");
      const match = await this.ctx.gqlClient.startSharedAuthoringMatch({
        projectId: this.ctx.projectId,
        cardKey: args.cardKey,
      });
      const webglCommands: UnityBridgeCommandPayload[] = [
        { action: "set_authoring_mode", mode: "live_match" },
        {
          action: "connect_authoring_match",
          playerKey: match.playerKey,
          playerSecret: match.playerSecret,
          mode: "BOT",
        },
      ];
      return {
        summaryText: `Started shared instant-play match ${match.sessionId} for ${args.cardKey}.`,
        structured: {
          kind: "data-liveSession" as const,
          operation: "start_shared_match" as const,
          matchState: match,
          webglCommands,
        },
        webglCommands,
      };
    }

    // save_snapshot
    const snapshot = await this.ctx.gqlClient.saveAuthoringSnapshot({
      projectId: this.ctx.projectId,
      pinnedRevisionId: state.headRevisionId,
      sessionId: args.sessionId,
      label: args.snapshotLabel ?? `Snapshot @ Rev ${state.headRevisionId.slice(0, 8)}`,
      cardsManifestJson: state.cardsMap,
    });
    const webglCommands: UnityBridgeCommandPayload[] = [
      {
        action: "load_visual_snapshot",
        gameStateJson: JSON.stringify(snapshot.gameStateJson ?? {}),
      },
    ];
    return {
      summaryText: `Saved durable snapshot '${snapshot.label}' (${snapshot.id}).`,
      structured: {
        kind: "data-snapshotSaved" as const,
        operation: "save_snapshot" as const,
        snapshot,
        webglCommands,
      },
      webglCommands,
    };
  }

  async manageCollectionDecksAndInvites(
    rawInput: z.input<typeof manageCollectionDecksInvitesInputSchema>
  ): Promise<SpellsourceToolOutput> {
    const args = manageCollectionDecksInvitesInputSchema.parse(rawInput);

    switch (args.operation) {
      case "list_saved_content": {
        const content = await this.ctx.gqlClient.listSavedContent();
        return {
          summaryText: `Loaded saved content: ${content.projects.length} project(s), ${content.publishedCards.length} published card(s), ${content.decks.length} deck(s).`,
          structured: {
            kind: "data-collectionContent" as const,
            operation: args.operation,
            ...content,
          },
        };
      }

      case "create_project": {
        const title = (args.projectTitle ?? args.deckName ?? "New Spellsource Project").trim();
        const scope: ProjectScope = args.projectScope ?? "SINGLE_CARD";
        const project = await this.ctx.gqlClient.createProject({
          title,
          scope,
        });
        return {
          summaryText: `Created persistent authoring project '${project.title}' (${project.id}, scope=${project.scope}, headRevisionId=${project.headRevisionId ?? "init"}).`,
          structured: {
            kind: "data-projectCreated" as const,
            operation: args.operation,
            project,
          },
        };
      }

      case "update_project_metadata": {
        const project = await this.ctx.gqlClient.setProjectStyleConfig({
          projectId: this.ctx.projectId,
          ...(args.projectTitle !== undefined ? { title: args.projectTitle } : {}),
          ...(args.isArchived !== undefined ? { isArchived: args.isArchived } : {}),
          ...(args.defaultStyleSheetArtHash !== undefined
            ? { defaultStyleSheetArtHash: args.defaultStyleSheetArtHash }
            : {}),
          ...(args.defaultPaletteHexes !== undefined
            ? { defaultPaletteHexes: args.defaultPaletteHexes }
            : {}),
        });
        return {
          summaryText: `Updated persistent project metadata for '${project.title}' (${project.id}).`,
          structured: {
            kind: "data-projectMetadata" as const,
            operation: args.operation,
            project,
          },
        };
      }

      case "revert_to_revision": {
        if (!args.targetRevisionId) {
          throw new Error("targetRevisionId is required for revert_to_revision");
        }
        const project = await this.ctx.gqlClient.getProject(this.ctx.projectId);
        const revisions = project?.revisions ?? [];
        const targetRevision = revisions.find(
          (r) =>
            r.id === args.targetRevisionId ||
            String(r.revisionNumber) === String(args.targetRevisionId)
        );
        if (!targetRevision) {
          throw new Error(
            `Target revision '${args.targetRevisionId}' was not found on project ${this.ctx.projectId}.`
          );
        }
        const head = await this.ctx.getHeadState();
        const summary = args.message?.trim() ||
          `Revert to revision #${targetRevision.revisionNumber} (${targetRevision.summary})`;
        const commitRes = await this.ctx.gqlClient.restoreRevision(
          this.ctx.projectId, head.headRevisionId, targetRevision, summary
        );
        if (!commitRes.ok) {
          return {
            summaryText: `Conflict while reverting project ${this.ctx.projectId} to revision #${targetRevision.revisionNumber}.`,
            structured: {
              kind: "data-projectReverted" as const,
              operation: args.operation,
              status: "CONFLICT" as const,
              conflict: commitRes.conflict,
            },
          };
        }
        this.ctx.onRevisionProduced?.(commitRes.revision.id);
        const cardKeys = Object.keys(commitRes.revision.cardsMap ?? {});
        const { media, resources, webglCommands } = await this.buildCardArtifacts(
          commitRes.revision.cardsMap ?? {},
          cardKeys.slice(0, 4),
          commitRes.revision.id
        );
        return {
          summaryText: `Reverted project to revision #${targetRevision.revisionNumber} -> committed revision #${commitRes.revision.revisionNumber} (${commitRes.revision.id}).`,
          structured: {
            kind: "data-projectReverted" as const,
            operation: args.operation,
            status: "COMMITTED" as const,
            restoredFromRevisionId: targetRevision.id,
            restoredFromRevisionNumber: targetRevision.revisionNumber,
            revisionId: commitRes.revision.id,
            revisionNumber: commitRes.revision.revisionNumber,
            cardsMap: commitRes.revision.cardsMap,
            webglCommands,
          },
          media,
          resources,
          webglCommands,
        };
      }

      case "publish_project_cards": {
        const res = await this.ctx.gqlClient.publishProjectCards({
          projectId: this.ctx.projectId,
          cardKeys: args.cardKeys,
          revisionId: args.targetRevisionId,
        });
        return {
          summaryText: `Published ${res.publishedCards.length} project card(s) to collection (${
            Object.keys(res.errors).length
          } error(s)).`,
          structured: {
            kind: "data-publishedCards" as const,
            operation: args.operation,
            ...res,
          },
        };
      }

      case "create_deck": {
        const deck = await this.ctx.gqlClient.createConstructedDeck({
          name: args.deckName,
          heroClass: args.heroClass,
          format: args.format,
          cardIds: args.cardIds,
          deckList: args.deckList,
        });
        return {
          summaryText: `Created constructed deck '${deck.name}' (${deck.id}, ${deck.cardIds.length} cards, valid=${deck.validationReport.valid}).`,
          structured: {
            kind: "data-constructedDeck" as const,
            operation: args.operation,
            deck,
          },
        };
      }

      case "update_deck": {
        if (!args.deckId) throw new Error("deckId is required for update_deck");
        const deck = await this.ctx.gqlClient.updateConstructedDeck({
          deckId: args.deckId,
          pushCardIds: args.pushCardIds,
          pullAllCardIds: args.pullAllCardIds,
          setName: args.deckName,
          setHeroClass: args.heroClass,
        });
        return {
          summaryText: `Updated constructed deck '${deck.name}' (${deck.cardIds.length} cards, valid=${deck.validationReport.valid}).`,
          structured: {
            kind: "data-constructedDeck" as const,
            operation: args.operation,
            deck,
          },
        };
      }

      case "duplicate_deck": {
        if (!args.deckId) throw new Error("deckId is required for duplicate_deck");
        const deck = await this.ctx.gqlClient.duplicateConstructedDeck(args.deckId);
        return {
          summaryText: `Duplicated deck -> '${deck.name}' (${deck.id}).`,
          structured: {
            kind: "data-constructedDeck" as const,
            operation: args.operation,
            deck,
          },
        };
      }

      case "delete_deck": {
        if (!args.deckId) throw new Error("deckId is required for delete_deck");
        const deleted = await this.ctx.gqlClient.deleteConstructedDeck(args.deckId);
        return {
          summaryText: `Deleted deck ${args.deckId} (${deleted}).`,
          structured: {
            kind: "data-constructedDeckDeleted" as const,
            operation: args.operation,
            deckId: args.deckId,
            deleted,
          },
        };
      }

      case "create_match_invite_qr": {
        if (args.inviteTarget === "shared_card") {
          const state = await this.ctx.getHeadState();
          const cardKey = args.sharedCardKey ?? Object.keys(state.cardsMap)[0];
          if (!cardKey) throw new Error("No project card available to share");
          await this.ctx.gqlClient.setProjectSharing({
            projectId: this.ctx.projectId,
            isShared: true,
            sharedCardKey: cardKey,
          });
          const joinUrl = `https://spellsource.com/try/${encodeURIComponent(cardKey)}?projectId=${encodeURIComponent(
            this.ctx.projectId
          )}`;
          const qr = await renderQrCodePng(joinUrl, {
            caption: `TRY CARD: ${cardKey.slice(0, 22)}`,
          });
          return {
            summaryText: `Generated instant-play shared card link & QR code: ${joinUrl}`,
            structured: {
              kind: "data-matchInviteQr" as const,
              operation: args.operation,
              inviteTarget: "shared_card" as const,
              projectId: this.ctx.projectId,
              cardKey,
              joinUrl,
            },
            media: [
              {
                kind: "qr_code",
                label: `Instant Play QR (${cardKey})`,
                mimeType: "image/png",
                base64Data: qr.base64Data,
                width: qr.width,
                height: qr.height,
                metadata: { joinUrl, cardKey, qrVersion: qr.version, uiOnly: true },
              },
            ],
          };
        }

        const invite = await this.ctx.gqlClient.sendMatchInvite({
          deckId: args.deckId,
          friend: args.friend ?? false,
          toUserId: args.toUserId,
          message: args.message,
        });
        const qr = await renderQrCodePng(invite.joinUrl, {
          caption: `SPELLSOURCE ROOM ${invite.id.slice(0, 8).toUpperCase()}`,
        });
        return {
          summaryText: `Created PvP match invite ${invite.id} -> ${invite.joinUrl}`,
          structured: {
            kind: "data-matchInviteQr" as const,
            operation: args.operation,
            inviteTarget: "pvp_deck" as const,
            inviteId: invite.id,
            queueId: invite.queueId,
            joinUrl: invite.joinUrl,
            expiresAt: invite.expiresAt,
            status: invite.status,
            invite,
          },
          media: [
            {
              kind: "qr_code",
              label: `PvP Match Invite QR (${invite.id})`,
              mimeType: "image/png",
              base64Data: qr.base64Data,
              width: qr.width,
              height: qr.height,
              metadata: {
                inviteId: invite.id,
                joinUrl: invite.joinUrl,
                matrixSize: qr.matrixSize,
                uiOnly: true,
                qrVersion: qr.version,
              },
            },
          ],
        };
      }

      case "inspect_invite": {
        if (!args.inviteId) throw new Error("inviteId is required for inspect_invite");
        const invite = await this.ctx.gqlClient.inspectMatchInvite(args.inviteId);
        return {
          summaryText: invite
            ? `Invite ${invite.id}: status=${invite.status}, queue=${invite.queueId ?? "friend"}`
            : `Invite ${args.inviteId} not found`,
          structured: {
            kind: "data-matchInvite" as const,
            operation: args.operation,
            invite,
          },
        };
      }

      case "accept_invite": {
        if (!args.inviteId) throw new Error("inviteId is required for accept_invite");
        const invite = await this.ctx.gqlClient.acceptMatchInvite({
          inviteId: args.inviteId,
          deckId: args.deckId,
        });
        return {
          summaryText: `Accepted invite ${invite.id} -> paired in private queue ${invite.queueId ?? "friend"}.`,
          structured: {
            kind: "data-matchInvite" as const,
            operation: args.operation,
            invite,
          },
        };
      }

      case "set_project_sharing": {
        const project = await this.ctx.gqlClient.setProjectSharing({
          projectId: this.ctx.projectId,
          isShared: args.isShared ?? true,
          sharedCardKey: args.sharedCardKey ?? null,
        });
        return {
          summaryText: `Updated project sharing: isShared=${Boolean(project.isShared)}, sharedCardKey=${
            project.sharedCardKey ?? "default"
          }.`,
          structured: {
            kind: "data-projectSharing" as const,
            operation: args.operation,
            project,
          },
        };
      }

      case "fork_shared_project": {
        if (!args.sourceProjectId) throw new Error("sourceProjectId is required for fork_shared_project");
        const forked = await this.ctx.gqlClient.forkSharedProject({
          sourceProjectId: args.sourceProjectId,
          cardKey: args.sharedCardKey ?? null,
          newTitle: args.deckName ?? null,
        });
        return {
          summaryText: `Forked shared project ${args.sourceProjectId} -> ${forked.id} ('${forked.title}').`,
          structured: {
            kind: "data-projectForked" as const,
            operation: args.operation,
            project: forked,
          },
        };
      }

      case "query_graphql": {
        const q = (args.graphqlQuery ?? "").trim();
        if (!q) throw new Error("graphqlQuery is required for query_graphql");
        if (/__schema|__type/i.test(q)) {
          throw new Error("GraphQL schema introspection queries are disallowed in tool queries.");
        }
        const { parse } = await import("graphql");
        let parsedDoc: import("graphql").DocumentNode;
        try {
          parsedDoc = parse(q);
        } catch (err) {
          throw new Error(
            `Invalid GraphQL query syntax: ${err instanceof Error ? err.message : String(err)}`
          );
        }
        for (const def of parsedDoc.definitions) {
          if (def.kind === "OperationDefinition" && def.operation !== "query") {
            throw new Error(
              `FORBIDDEN: query_graphql only permits read-only 'query' operations (got '${def.operation}'). Use dedicated typed authoring tools for mutations.`
            );
          }
        }
        const data = await this.ctx.gqlClient.executeGraphQL<Record<string, unknown>>(
          q,
          args.graphqlVariables ?? {}
        );
        return {
          summaryText: `Executed authenticated GraphQL operation (${Object.keys(data).join(", ")}).`,
          structured: {
            kind: "data-graphqlResult" as const,
            operation: args.operation,
            data,
          },
        };
      }
    }
  }

  async authorPalette(raw: z.input<typeof authorPaletteInputSchema>) {
    const input = authorPaletteInputSchema.parse(raw);
    type Palette = { name: string; preferred: boolean; colors: string[]; revision: number };
    if (input.operation === "list") {
      const data = await this.ctx.gqlClient.executeGraphQL<{myAuthorPalettes: Palette[]}>("query { myAuthorPalettes }");
      return { summaryText: "Your palettes", structured: { palettes: data.myAuthorPalettes } };
    }
    if (!input.name || !input.colors) throw new Error("Saving a palette requires its name and colors.");
    const data = await this.ctx.gqlClient.executeGraphQL<{saveAuthorPalette:{json: Palette}}>(
      "mutation SavePalette($input: SaveAuthorPaletteInput!) { saveAuthorPalette(input: $input) { json } }",
      {input: {paletteName: input.name, hexColors: input.colors, isPreferred: input.preferred}}
    );
    return { summaryText: "Saved palette " + input.name, structured: {palettes: [data.saveAuthorPalette.json]} };
  }

  async runWorkspaceGradle(input: z.input<typeof workspaceGradleInput>) {
    const result = await this.ctx.sandboxClient.runWorkspaceGradle(input);
    const summaryText =
      result.available === false
        ? "Offline Java workspace is not mounted in this sandbox; use compile_card_script or validate_and_test_cards."
        : result.exitCode === 0
        ? "Gradle build completed."
        : "Gradle build failed.";
    return { summaryText, structured: { ...result } };
  }

  async runWorkspacePython(input: z.input<typeof workspacePythonInput>) {
    const request = workspacePythonInput.parse(input);
    if (request.runtime && request.vfxStudy) throw new Error("Use the default Python environment for vfxStudy.");
    const {inspectPng} = request;
    const result = await this.ctx.sandboxClient.runWorkspacePython({code: workspacePythonCode(request), ...(request.runtime && {runtime: request.runtime})});
    const media: SpellsourceMediaAttachment[] = [];
    const warnings: string[] = [];
    if (result.exitCode === 0 && !result.timedOut) {
      for (const filename of inspectPng ?? []) {
        try {
          // Only resolve the signed-in user's artifact keys, never paths on the API host.
          const file = await readWorkspaceArtBytes(this.ctx, filename);
          if (!file || file.bytes.length > 32 * 1024 * 1024) throw new Error();
          const source = sharp(file.bytes, {limitInputPixels: 8192 * 8192});
          const meta = await source.metadata();
          if (meta.format !== "png" || meta.width > 8192 || meta.height > 8192) throw new Error();
          let {width, height} = meta;
          let preview = file.bytes;
          // Only shrink the observation. Play reads the original artifact.
          for (const edge of [1536, 1024, 640]) {
            if (preview.length <= 2 * 1024 * 1024 && width <= 2048 && height <= 2048) break;
            const result = await source.clone().resize(edge, edge, {
              kernel:"nearest", fit:"inside", withoutEnlargement:true,
            }).png().toBuffer({resolveWithObject:true});
            preview = result.data;
            ({width, height} = result.info);
          }
          if (width !== meta.width || height !== meta.height)
            warnings.push(`Showing ${filename} at ${width}×${height}. Original is ${meta.width}×${meta.height}. Inspect a 1:1 crop for pixel details.`);
          media.push({kind: "pixel_art", label: filename, mimeType: "image/png",
            base64Data: preview.toString("base64"), width, height});
        } catch {
          warnings.push(`Could not inspect ${filename}. Check the path and PNG size, then retry with code set to 'pass'.`);
        }
      }
    }
    return {
      summaryText: result.exitCode === 0 ? "Workspace code completed." : "Workspace code failed.",
      structured: {...result, ...(media.length ? {inspected: media.map(m => m.label)} : {}), ...(warnings.length ? {warnings} : {})},
      ...(media.length ? {media} : {}),
    };
  }

  async searchWorkshop(raw: z.input<typeof searchWorkshopArtifactsInputSchema>) {
    const result = await searchWorkshopArtifacts(this.ctx.gqlClient, this.ctx.userSub, this.ctx.projectId, raw);
    return { summaryText: `Found ${result.items.length} matching Workshop artifacts on this page.`, structured: result };
  }

  async readWorkshop(raw: z.input<typeof readWorkshopArtifactInputSchema>) {
    const result = await readWorkshopArtifact(this.ctx.gqlClient, this.ctx.userSub, raw);
    if (result && raw.materialize) {
      if (!this.ctx.accessToken) throw new Error("Sign in to open the artifact in your workspace.");
      Object.assign(result.detail, await materializeWorkshopArtifact(this.ctx.gqlClient,this.ctx.userSub,this.ctx.accessToken,result));
    }
    return { summaryText: result ? result.artifact.title : "Artifact unavailable.", structured: { result, ...(raw.includeImage && result ? { includeImage: true } : {}) } };
  }

  async searchSource(raw: z.input<typeof searchSourceInputSchema>, options?: ToolRunOptions) {
    const input = searchSourceInputSchema.parse(raw);
    return queryEngineSource("search", {q: input.query}, input.revision === "develop" ? "develop" : undefined, options?.abortSignal);
  }

  async readSource(raw: z.input<typeof readSourceInputSchema>, options?: ToolRunOptions) {
    const input = readSourceInputSchema.parse(raw);
    return queryEngineSource("read", {path: input.path, start: String(input.start)}, input.commit, options?.abortSignal);
  }

  async compileCardScript(
    rawInput: z.input<typeof compileCardScriptInputSchema>
  ): Promise<SpellsourceToolOutput> {
    const input = compileCardScriptInputSchema.parse(rawInput);
    const compiled = await this.ctx.sandboxClient.compileCardScript({
      moduleId: input.moduleId,
      language: input.language,
      source: input.source,
    });

    const scriptMime: SpellsourceResourceAttachment["mimeType"] =
      input.language === "assemblyscript"
        ? "text/typescript"
        : input.language === "java"
        ? "text/x-java"
        : "text/x-groovy";
    const ext =
      input.language === "assemblyscript"
        ? "ts"
        : input.language === "java"
        ? "java"
        : "groovy";
    const scriptResource: SpellsourceResourceAttachment = {
      uri: `spellsource://projects/${this.ctx.projectId}/scripts/${input.moduleId}.${ext}`,
      mimeType: scriptMime,
      text: input.source,
    };

    const chosenEntryPoint = input.entryPoint?.trim() || compiled.exportedEntryPoints[0];
    const diagnostics = [...compiled.diagnostics];
    const hasEntryPoint = compiled.exportedEntryPoints.includes(chosenEntryPoint);
    if (compiled.ok && !hasEntryPoint) {
      diagnostics.push(chosenEntryPoint
        ? `The module does not export the requested entry point '${chosenEntryPoint}'.`
        : "The module has no exported card handlers.");
    }
    if (!compiled.ok || !hasEntryPoint || !compiled.artifactKind || !compiled.base64Payload || !compiled.sha256) {
      return {
        summaryText: `Card script '${input.moduleId}' (${input.language}) failed verification/compilation: ${
          diagnostics.join("; ") || "Unknown compiler error"
        }`,
        structured: {
          kind: "data-compiledCardScript" as const,
          ok: false,
          status: "COMPILATION_ERROR" as const,
          moduleId: input.moduleId,
          language: input.language,
          diagnostics,
          compileTimeMs: compiled.compileTimeMs,
          sandboxBackend: compiled.sandboxBackend,
        },
        resources: [scriptResource],
      };
    }

    const scriptUri = `${input.moduleId}/${chosenEntryPoint}`;
    const scriptModule: AuthoringCardScriptModule = {
      moduleId: input.moduleId,
      language: input.language,
      source: input.source,
      artifactKind: compiled.artifactKind,
      primaryClassName: compiled.primaryClassName ?? null,
      sha256: compiled.sha256,
      payloadBytesLength: compiled.payloadBytesLength ?? 0,
      base64Payload: compiled.base64Payload,
      auxiliaryClassesBase64: compiled.auxiliaryClassesBase64 ?? {},
      exportedEntryPoints: compiled.exportedEntryPoints,
      ...(compiled.lifecycleHooks && compiled.lifecycleHooks.length > 0
        ? { lifecycleHooks: compiled.lifecycleHooks }
        : {}),
      updatedAt: new Date().toISOString(),
    };

    if (!input.persistToProject || !input.cardKey) {
      return {
        summaryText: `Compiled & verified ${input.language} card script '${input.moduleId}' -> ${
          scriptModule.artifactKind
        } (${scriptModule.payloadBytesLength} bytes, sha256=${scriptModule.sha256.slice(
          0,
          12
        )}, entryPoints=[${scriptModule.exportedEntryPoints.join(", ")}]) in ${
          compiled.compileTimeMs
        } ms.`,
        structured: {
          kind: "data-compiledCardScript" as const,
          ok: true,
          status: "COMPILED" as const,
          persisted: false,
          moduleId: input.moduleId,
          language: input.language,
          scriptUri,
          scriptModule,
          compileTimeMs: compiled.compileTimeMs,
          diagnostics: compiled.diagnostics,
          sandboxBackend: compiled.sandboxBackend,
        },
        resources: [scriptResource],
      };
    }

    const state = await this.ctx.getHeadState();
    const nextCardsMap: CardsMap = JSON.parse(JSON.stringify(state.cardsMap ?? {}));
    const existingEntry = nextCardsMap[input.cardKey];
    const baseDesc: AuthoringCardDesc = existingEntry
      ? { ...existingEntry.cardDesc }
      : {
          name: input.cardKey
            .replace(/^(?:spell|minion|weapon|hero_power)_/i, "")
            .replace(/_/g, " ")
            .replace(/\b\w/g, (ch) => ch.toUpperCase()),
          type: input.cardKey.startsWith("minion_") ? "MINION" : "SPELL",
          heroClass: "ANY",
          rarity: "EPIC",
          baseManaCost: 3,
          ...(input.cardKey.startsWith("minion_") ? { baseAttack: 3, baseHp: 3 } : {}),
          description: `Scripted effect (${scriptUri}).`,
          collectible: true,
          fileFormatVersion: 1,
        };

    const cardType = (baseDesc.type || "SPELL").toUpperCase();
    const effectiveSlot =
      input.bindSlot === "auto"
        ? cardType === "MINION" || cardType === "WEAPON"
          ? "battlecry"
          : cardType === "SPELL" || cardType === "HERO_POWER"
          ? "spell"
          : "none"
        : input.bindSlot;

    const scriptSpellDesc: Record<string, unknown> = {
      class: "ScriptSpell",
      description: scriptUri,
      ...(input.spellValue !== undefined ? { value: input.spellValue } : {}),
    };

    if (effectiveSlot === "spell") {
      baseDesc.spell = scriptSpellDesc;
      baseDesc.targetSelection = input.targetSelection ?? baseDesc.targetSelection ?? "NONE";
    } else if (effectiveSlot === "battlecry") {
      const prevTargetSelection =
        typeof baseDesc.battlecry?.targetSelection === "string"
          ? baseDesc.battlecry.targetSelection
          : "NONE";
      baseDesc.battlecry = {
        targetSelection: input.targetSelection ?? prevTargetSelection,
        spell: scriptSpellDesc,
      };
      baseDesc.attributes = { ...baseDesc.attributes, BATTLECRY: true };
    } else if (effectiveSlot === "deathrattle") {
      baseDesc.deathrattle = scriptSpellDesc;
      baseDesc.attributes = { ...baseDesc.attributes, DEATHRATTLES: true };
    }

    const norm = validateAndNormalizeCardDesc(input.cardKey, baseDesc);
    const updatedEntry: AuthoringCardEntry = {
      ...(existingEntry ?? { cardKey: input.cardKey }),
      cardKey: input.cardKey,
      cardDesc: norm.normalizedCardDesc,
      scriptModule,
      dirtyDescriptionOnly: false,
    };
    nextCardsMap[input.cardKey] = updatedEntry;

    const patches: Rfc6902PatchOp[] = [
      {
        op: existingEntry ? "replace" : "add",
        path: `/cards_map/${escapeJsonPointerSegment(input.cardKey)}`,
        value: updatedEntry,
      },
    ];
    const commitSummary =
      input.summary?.trim() ||
      `Compile & bind ${input.language} script ${scriptUri} onto ${input.cardKey}`;
    const commitRes = await this.ctx.gqlClient.commitProjectPatch({
      projectId: this.ctx.projectId,
      expectedBaseRevisionId: state.headRevisionId,
      patches,
      proposedCardsMap: nextCardsMap,
      source: "CHAT_TOOL",
      summary: commitSummary,
    });

    if (!commitRes.ok) {
      return {
        summaryText: `Compiled '${input.moduleId}' cleanly, but encountered a revision conflict while persisting onto '${input.cardKey}'.`,
        structured: {
          kind: "data-compiledCardScript" as const,
          ok: false,
          status: "CONFLICT" as const,
          moduleId: input.moduleId,
          language: input.language,
          scriptUri,
          scriptModule,
          conflict: commitRes.conflict,
        },
        resources: [scriptResource],
      };
    }

    this.ctx.onRevisionProduced?.(commitRes.revision.id);
    const committedMap = commitRes.revision.cardsMap ?? nextCardsMap;
    const { media, resources, webglCommands } = await this.buildCardArtifacts(
      committedMap,
      [input.cardKey],
      commitRes.revision.id
    );

    return {
      summaryText: `Compiled ${input.language} script '${scriptUri}' (${scriptModule.artifactKind}, ${
        scriptModule.payloadBytesLength
      } bytes, sha256=${scriptModule.sha256.slice(0, 12)}) and persisted onto '${
        input.cardKey
      }' in revision #${commitRes.revision.revisionNumber}.`,
      structured: {
        kind: "data-compiledCardScript" as const,
        ok: true,
        status: "COMPILED" as const,
        persisted: true,
        cardKey: input.cardKey,
        boundSlot: effectiveSlot,
        revisionId: commitRes.revision.id,
        revisionNumber: commitRes.revision.revisionNumber,
        moduleId: input.moduleId,
        language: input.language,
        scriptUri,
        scriptModule,
        cardsMap: committedMap,
        compileTimeMs: compiled.compileTimeMs,
        diagnostics: compiled.diagnostics,
        sandboxBackend: compiled.sandboxBackend,
        webglCommands,
      },
      media,
      resources: [scriptResource, ...resources],
      webglCommands,
    };
  }

  async authorArtAndVfx(
    rawInput: z.input<typeof authorArtAndVfxInputSchema>
  ): Promise<SpellsourceToolOutput> {
    const input = authorArtAndVfxInputSchema.parse(rawInput);
    if (input.mode === "aseprite_edit") {
      return this.editAsepriteAsset({
        cardKey: input.cardKey,
        operation: input.asepriteOperation ?? "art_ase_apply_ops",
        opArguments: input.opArguments ?? {},
      });
    }
    if (input.mode === "vfx_hierarchy") {
      return this.buildSpellVfx({
        cardKey: input.cardKey,
        animationCardKey: input.animationCardKey,
        effectCategory: input.effectCategory ?? "PROJECTILE",
        durationSeconds: input.durationSeconds ?? 0.8,
        colorStopsHex: input.paletteHexes ?? ["#fff3b0", "#e09f3e", "#9e2a2b"],
        hierarchySpecOverride: input.hierarchySpecOverride,
        hierarchyPatches: input.hierarchyPatches,
      });
    }
    const png = await renderProceduralSpritePng(
      input.seed ?? 1960,
      input.paletteHexes ?? ["#1a1c2c", "#5d275d", "#b13e53", "#ef7d57", "#ffcd75", "#38b764"],
      64
    );
    return {
      summaryText: `Rendered procedural pixel sprite preview for ${input.cardKey} (64x64).`,
      structured: {
        kind: "data-proceduralSprite" as const,
        cardKey: input.cardKey,
        width: png.width,
        height: png.height,
      },
      media: [
        {
          kind: "pixel_art",
          label: `Procedural Sprite (${input.cardKey})`,
          mimeType: "image/png",
          base64Data: png.base64Data,
          width: png.width,
          height: png.height,
          metadata: { cardKey: input.cardKey, seed: input.seed ?? 1960 },
        },
      ],
    };
  }

  /**
   * Returns all tools in canonical alphabetical key order with deterministic JSON Schemas
   * so OpenAI / vLLM prefix caches achieve 100% byte-identical tool prefixes across turns.
   */
  getCanonicalToolDescriptors(): SpellsourceToolDescriptor<unknown, Record<string, unknown>>[] {
    const list: SpellsourceToolDescriptor<unknown, Record<string, unknown>>[] = [
      defineToolDescriptor({
        name: "author_art_and_vfx",
        description:
          "Composable pixel-art sprite preview, binary-free .aseprite layer/pivot editor, and 50 PPU 12 FPS cel / 60 FPS motion ParticleHierarchySpec VFX builder returning real PNG media and Unity WebGL preview commands.",
        zodSchema: authorArtAndVfxInputSchema,
        jsonSchema: buildJsonSchema(authorArtAndVfxInputSchema),
        execute: (input) => this.authorArtAndVfx(input),
      }),
      defineToolDescriptor({
        name: "build_spell_vfx",
        description: buildSpellVfxDescription,
        zodSchema: buildSpellVfxInputSchema,
        jsonSchema: buildJsonSchema(buildSpellVfxInputSchema),
        execute: (input) => this.buildSpellVfx(input),
      }),
      defineToolDescriptor({
        name: "author_palette",
        description: "Save a named palette, change its colors or preferred status, or list the signed-in designer’s palettes. Read the palette first to keep existing swatches across edits. Return palettes as a swatch widget.",
        zodSchema: authorPaletteInputSchema,
        jsonSchema: buildJsonSchema(authorPaletteInputSchema),
        execute: (input) => this.authorPalette(input),
      }),
      defineToolDescriptor({
        name: "inspect_comfy", description: inspectComfyDescription,
        zodSchema: inspectComfyInputSchema, jsonSchema: buildJsonSchema(inspectComfyInputSchema),
        execute: input => this.inspectComfy(input),
      }),
      defineToolDescriptor({
        name: "run_comfy_workflow", description: runComfyDescription,
        zodSchema: runComfyInputSchema, jsonSchema: buildJsonSchema(runComfyInputSchema),
        execute: (input, opts) => this.runComfyWorkflow(input, opts),
      }),
      defineToolDescriptor({
        name: "run_workspace_gradle", description: workspaceGradleDescription,
        zodSchema: workspaceGradleInput, jsonSchema: buildJsonSchema(workspaceGradleInput),
        execute: input => this.runWorkspaceGradle(input),
      }),
      defineToolDescriptor({
        name: "run_workspace_python", description: workspacePythonDescription,
        zodSchema: workspacePythonInput, jsonSchema: buildJsonSchema(workspacePythonInput),
        execute: input => this.runWorkspacePython(input),
      }),
      defineToolDescriptor({
        name: "search_workshop_artifacts", description: searchArtifactDescription,
        zodSchema: searchWorkshopArtifactsInputSchema, jsonSchema: buildJsonSchema(searchWorkshopArtifactsInputSchema),
        execute: input => this.searchWorkshop(input),
      }),
      defineToolDescriptor({
        name: "read_workshop_artifact", description: readArtifactDescription,
        zodSchema: readWorkshopArtifactInputSchema, jsonSchema: buildJsonSchema(readWorkshopArtifactInputSchema),
        execute: input => this.readWorkshop(input),
      }),
      defineToolDescriptor({
        name: "search_spellsource",
        description: "Search the pinned game engine, card catalogue, tests and documentation by symbol or mechanic. Returns excerpts and line numbers.",
        zodSchema: searchSourceInputSchema,
        jsonSchema: buildJsonSchema(searchSourceInputSchema),
        execute: (input, options) => this.searchSource(input, options),
      }),
      defineToolDescriptor({
        name: "read_spellsource_source",
        description: "Read up to 80 lines from an indexed source path at the pinned game revision.",
        zodSchema: readSourceInputSchema,
        jsonSchema: buildJsonSchema(readSourceInputSchema),
        execute: (input, options) => this.readSource(input, options),
      }),
      defineToolDescriptor({
        name: "compile_card_script",
        description:
          "Compile, closed-world verify, Soroban fuel-instrument, and durably persist a custom card script written in Groovy, Java, or AssemblyScript against the SpellHost API, optionally binding ScriptSpell onto a project card and rendering a card frame PNG.",
        zodSchema: compileCardScriptInputSchema,
        jsonSchema: buildJsonSchema(compileCardScriptInputSchema),
        execute: (input) => this.compileCardScript(input),
      }),
      defineToolDescriptor({
        name: "edit_aseprite_asset",
        description:
          "Import generated or blank art into a sandbox .aseprite file with zero token burn (besprited_open / besprited_create), connect the live browser Besprited widget to the sandbox backend (besprited_connect_widget), inspect sprites at 8x nearest-neighbor zoom (besprited_capture_region, besprited_list_layers, besprited_audit_outlines, besprited_inspect_fills, besprited_probe_pixels), preview 8x BEFORE|AFTER|DIFF pixel patches (besprited_preview_patch), and apply Derek Yu pixel/layer/frame edits (besprited_paint, besprited_structure, besprited_undo, besprited_redo, besprited_save).",
        zodSchema: editAsepriteInputSchema,
        jsonSchema: buildJsonSchema(editAsepriteInputSchema),
        execute: (input) => this.editAsepriteAsset(input),
      }),
      defineToolDescriptor({
        name: "execute_sandbox_check",
        description:
          "Execute isolated sandbox verification: CardValidation + DescBytecodeCompiler JIT, custom Groovy/Java TestBase.runGym test scripts (with optional commitToProject), and custom Spell class compilation experiments.",
        zodSchema: validateAndTestCardsInputSchema,
        jsonSchema: buildJsonSchema(validateAndTestCardsInputSchema),
        execute: (input) => this.validateAndTestCards(input),
      }),
      defineToolDescriptor({
        name: "save_generated_art",
        description: "Save a selected generated image as a named file in the designer’s private workspace. Only call when the user explicitly requests saving. Accept a variation badge or a private generated image URL.",
        zodSchema: saveGeneratedArtInputSchema,
        jsonSchema: buildJsonSchema(saveGeneratedArtInputSchema),
        execute: input => this.saveGeneratedArt(input),
      }),
      defineToolDescriptor({
        name: "search_reference_art",
        description: searchReferenceArtDescription,
        zodSchema: searchReferenceArtInputSchema,
        jsonSchema: buildJsonSchema(searchReferenceArtInputSchema),
        execute: (input) => this.searchReferenceArt(input),
      }),
      defineToolDescriptor({
        name: "generate_card_art_variations",
        description:
          "Generate pixel-art variations or edit an existing sprite by supplying its reference badge, a search_reference_art referenceUrl, or autoGroundReference: true for automatic visual reference retrieval and conditioning. Returns badged cells (A1..An, B1..Bn) and preview PNG media.",
        zodSchema: artVariationsInputSchema,
        jsonSchema: buildJsonSchema(artVariationsInputSchema),
        execute: (input, opts) => this.generateCardArtVariations(input, opts),
      }),
      defineToolDescriptor({
        name: "generate_card_set_art",
        description:
          "Generate and apply one sprite per draft card. Return protected cards in notApplied. Reuse finished set images on retry unless regenerate is true.",
        zodSchema: cardSetArtInputSchema,
        jsonSchema: buildJsonSchema(cardSetArtInputSchema),
        execute: (input, opts) => this.generateCardSetArt(input, opts),
      }),
      defineToolDescriptor({
        name: "inspect_project_and_catalogue",
        description:
          "Search and filter project cards, encounter specs, tests, history, and Spellsource catalogue cards, and compute MTG Nuts & Bolts Design Skeleton, ASFAN density, NWO Common complexity lint, and Team 5 balance/Discover audits.",
        zodSchema: inspectProjectInputSchema,
        jsonSchema: buildJsonSchema(inspectProjectInputSchema),
        execute: (input) => this.inspectProjectAndCatalogue(input),
      }),
      defineToolDescriptor({
        name: "manage_collection_decks_and_invites",
        description:
          "List saved projects/cards/decks, create or update authoring projects, revert to prior revisions, publish custom cards to collection, create/import/edit 30-card constructed decks, generate scannable PvP match invite QR code PNGs, inspect/accept invites, share/fork projects, or run authenticated GraphQL queries.",
        zodSchema: manageCollectionDecksInvitesInputSchema,
        jsonSchema: buildJsonSchema(manageCollectionDecksInvitesInputSchema),
        execute: (input) => this.manageCollectionDecksAndInvites(input),
      }),
      defineToolDescriptor({
        name: "manage_game_session",
        description: gameSessionDescription,
        zodSchema: manageGameSessionInputSchema,
        jsonSchema: buildJsonSchema(manageGameSessionInputSchema),
        execute: (input) => this.manageGameSession(input),
      }),
      defineToolDescriptor({
        name: "patch_project_state",
        description:
          "Apply full RFC 6902 JSON Patches (add, replace, remove, copy, move), batch predicate transforms, or in-slot playtest card replacements across cardsMap, encounterSpec, and testsMap, rendering updated card frame PNGs.",
        zodSchema: patchProjectStateInputSchema,
        jsonSchema: buildJsonSchema(patchProjectStateInputSchema),
        execute: (input) => this.patchProjectState(input),
      }),
      defineToolDescriptor({
        name: "upsert_cards",
        description:
          "Create or update one or more Spellsource cards (or assign an A1..An art badge / SHA256 hash) with automatic keyword-attribute consistency validation and rendered card frame PNG previews.",
        zodSchema: upsertCardsInputSchema,
        jsonSchema: buildJsonSchema(upsertCardsInputSchema),
        execute: (input) => this.upsertCards(input),
      }),
      defineToolDescriptor({
        name: "validate_and_test_cards",
        description:
          "Run CardValidation, DescBytecodeCompiler JIT, GameStateValueBehaviour fuzz smoke games, Java/Groovy JUnit 6 TestBase.runGym scripts, and optional custom Spell class compilation experiments in the isolated project sandbox.",
        zodSchema: validateAndTestCardsInputSchema,
        jsonSchema: buildJsonSchema(validateAndTestCardsInputSchema),
        execute: (input) => this.validateAndTestCards(input),
      }),
    ];

    return list.sort((a, b) => a.name.localeCompare(b.name));
  }
}
