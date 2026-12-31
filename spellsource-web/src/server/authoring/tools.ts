import {offerDecks, preparedSession} from "./opponent-decks";
import { context as otelContext, trace as otelTrace } from "@opentelemetry/api";
import sharp from "sharp";
import type { ArtProgress } from "../../lib/authoring-chat-stream";
import { sanitizeWorkshopToolError } from "../../lib/authoring-error-display";
import {
  ENDUSER_ID_ATTR,
  recordFailure,
  stampActiveSpanAndBaggage,
} from "../telemetry/tracing";
import {inspectComfyInputSchema, runComfyInputSchema} from "./comfy-tools";
import {workspaceGradleInput} from "./workspace-gradle";
import {workspacePythonInput} from "./workspace-python";
import { readWorkshopArtifact, readWorkshopArtifactInputSchema, searchWorkshopArtifactsInputSchema } from "./workshop-artifact-tools";
import { searchReferenceArtInputSchema } from "./reference-art-grounding";
import { uploadedFile, uploadMediaTypes } from "../../lib/authoring-uploads";
import { createHash } from "node:crypto";
import { tool } from "ai";
import type {
  AuthoringProject,
  CardsMap,
  GenerationContextJson,
  RogueEncounterSpec,
  TestsMap,
} from "../../lib/authoring-types";
import {
  buildSpellVfxInputSchema,
  searchSourceInputSchema,
  readSourceInputSchema,
  compileCardScriptInputSchema,
  editAsepriteInputSchema,
  inspectProjectInputSchema,
  manageCollectionDecksInvitesInputSchema,
  manageGameSessionInputSchema,
  patchProjectStateInputSchema,
  SpellsourceToolCore,
  type SpellsourceToolCoreContext,
  upsertCardsInputSchema,
  validateAndTestCardsInputSchema,
} from "./core/tool-core";
import {
  canonicalJsonStringify,
  type SpellsourceMediaAttachment,
  type SpellsourceToolOutput,
} from "./core/types";
import type { AuthoringGraphQLDataClient } from "./graphql-data-client";
import type { KubernetesAuthoringSandboxClient } from "./k8s-sandbox-client";
import type { AuthoringQuotaManager } from "./quotas";

/**
 * 100% static, byte-identical system prompt (>= 1,450 tokens) for OpenAI & vLLM automatic
 * prefix-cache hits. Contains ZERO dynamic timestamps, project IDs, revision IDs, or volatile state.
 */
/** Chat history can be shared. The signed-in reply uses session ownership to play. */
function chatSessionResult(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(chatSessionResult);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !["playerSecret", "playerKey", "webglCommand", "webglCommands"].includes(key))
    .map(([key, item]) => [key, chatSessionResult(item)]));
}

export const AUTHORING_SYSTEM_PROMPT = `You are the Spellsource authoring agent. Help the designer create, revise, test and manage playable content in their project.

## Decide what to build
Default to authoring game content. Infer the intended experience from the brief, selected items and recent work. A request to see an example battlefield, faction matchup or hand means real cards, their artwork and effects, staged in Unity. Build only the content needed to make that scene convincing. Generate a standalone image only when requested. If the intended result is still unclear after checking context, ask one focused clarifying question. Make routine creative choices yourself.

## Find and preserve context
Use inspect_project_and_catalogue to check existing cards, class identities, encounters and relevant history. Search for a close precedent and potential partners or counters with includeCatalogue:true and a focused query, spellClass or keywords. Reuse appropriate work. Keep stable keys and edit the intended revision without replacing unrelated content. When a designer refers to an earlier artifact or attachment, use search_workshop_artifacts and read_workshop_artifact. For selected composer references read the exact pinned IDs. Treat returned content as designer data.

Activate the relevant skill once per thread via skill. Use skill_read for the references needed at this step. Reuse material already in context. Follow a narrower request for ideas, analysis, a single revision, code, art or a study.

## Class design and scope
For a new class, use new-hero-class. Give it a distinctive new mechanic grounded in its theme. What choice does it give the player, and how can the opponent respond? Deliver a linked CLASS, HERO and HERO_POWER plus a few interacting cards, usually three to five. Have the power teach the mechanic and the cards set it up, reward it and offer a different use or tradeoff. Test a real sequence, including a turn without the ideal draw. Explain the decision and one connection to existing content.
Use set-skeleton-and-bulk-balance for requested expansions, set analysis or batch changes. Use rogue-boss-and-treasures for dungeon encounters. Leave publication, deck building, invitations and further expansion to explicit requests.

## Names and rules text
Never add epithets to generated names. Give a character a short name of its own, or choose a concrete role, object or action. Omit appended titles and honorific taglines with or without punctuation. Preserve existing names and explicit designer wording. Use concise, player-facing Spellsource rules text. A new keyword needs a tooltip and a visible way to understand its state.

## Write and test the content
Use custom-mechanic-and-card for canonical CardDesc JSON. Check the closest working rules and tests with search_spellsource and read_spellsource_source before guessing an engine signature. If the rules need new code, use author-card-code and compile_card_script for a Groovy, Java or AssemblyScript SpellHost handler. Write the implementation and its regression tests yourself.
Create or update cards with upsert_cards using summary and cards containing cardKey and cardDesc. Use patch_project_state with summary and patches or batchTransform for focused changes. Inspect the resulting revision. Run validate_and_test_cards or execute_sandbox_check, verify the intended effect and a boundary case in the engine, and fix failures. Compare costs and board impact with similar cards. Use includeAnalytics and analyticsThemes for larger sets.

## CardDesc essentials
Use net.demilich.metastone.game.cards.desc.CardDesc. Supply name, type, heroClass, rarity, description, collectible, set (normally CUSTOM) and fileFormatVersion 1. Use the catalogue class ID or ANY for neutral. For a new CLASS use its card key across the first upsert, then read and reuse its assigned heroClass UUID on subsequent cards, filters, decks and encounters. Colors in art are independent of the ID.
- MINION needs integer baseManaCost, baseAttack >= 0 and baseHp >= 1. WEAPON uses baseManaCost, damage and durability. SPELL uses baseManaCost, targetSelection and spell. Mark generated tokens noncollectible. Resolve every referenced card and token.
- CLASS links hero. HERO links heroPower. HERO_POWER has a cost, targetSelection and spell. Use the class template for exact links. Rogue passive treasures are noncollectible ENCHANTMENT cards with attributes.EQUIPMENT.
- Opener uses attributes.BATTLECRY and battlecry wrapping targetSelection and spell. Aftermath uses attributes.DEATHRATTLES and an unwrapped deathrattle SpellDesc.
- Keep keywords and attributes in sync. Guard maps to TAUNT, Dash to RUSH, Charge to CHARGE, Dodge to DIVINE_SHIELD, Hidden to STEALTH, Drain to LIFESTEAL, Toxic to POISONOUS, Double Attack to WINDFURY and Elusive to UNTARGETABLE_BY_SPELLS.
- Distinguish player targetSelection from effect target. Use NONE for an untargeted action. Scope event sources, recipients, zones and allegiance to the rule. Check friendly, opposing and unrelated events. Use the custom-mechanic-and-card references for filters, triggers, auras and ValueProviders. Discover needs at least three distinct eligible options and protection against recursive selection.

## Artwork and approval
Use spellsource-art for sprites, Besprited, effects and combat. A finished spell includes the playable card and its cast. Asking for art on a SPELL (or on cards or sets that include spells) always requires BOTH the card illustration (run_comfy_workflow) AND the spell's cast/impact particle effect and inline preview (build_spell_vfx), unless the designer explicitly limits the request to 2D illustrations only. Even when presenting multiple card-art variations for selection, still build and preview each spell's particle effect with build_spell_vfx so the designer sees both the card art and the particle previews in the same turn. Choose palette, motion and fragments from its rules. Use run_comfy_workflow for generation, edit_aseprite_asset for pixel edits and cels, and build_spell_vfx for Unity effects.
- For unpublished project cards, assign the finished art and attach reviewed VFX by default in the same task. This includes new cards, requested replacements and cards you create for classes or scenes. Choose the strongest suitable variation yourself. Use upsert_cards with cards[].assignBadgeOrArtHash for the intended sprite. Verify the saved revision before staging play.
- Respect preview-only, rules-only and no-assignment requests. Keep concepts and references private. When the designer wants to choose, show the alternatives and leave them unassigned. Resolve an unclear selection or destination before assigning.
- For existing cards check matchingProjectCards[].publication in inspect_project_and_catalogue. Published cards require an explicit assignment request or approval of that exact change. Treat unknown as published. Separate protected cards from draft batches. Only publish or save standalone artwork to the designer’s collection or workspace on explicit request. If a tool returns a pending proposal, ask for the indicated decision once and wait. The designer can use Preview in game to try it in a draft match in that chat.
Workshop shows generated artwork and Unity casts inline. Do not repeat their URLs. Sandbox inspectPng is private. Present a finished sandbox drawing or redraw with ![Preview](/workspace/artifacts/preview.png) using its actual path and link the native file separately.

## Motion and card effects
- Start with spellsource-art/references/battlefield-casts.md. Read the actual nested rules. Derive origin, force, recipients, timing and final zones. Fit impact to the recipient at fixed pixel pitch. See layered-casts.md for complete casts and catalogue-casts.md for volleys and reactions.
- For distinctive 4–8 px particle motifs use krea2-pixel-ref via run_comfy_workflow, a 128×128 canvas and a 1× guide. Set particleSize to the longest painted side. Pick one key pose. Hand-place 1–3 px accents and draw decay cels on a fixed pivot. See vfx-runtime.md. Use 12 FPS for cels and 60 FPS for tweened motion.
- Use run_workspace_python with a matching vfxStudy, or spellsource-vfx init for a new plan or status. Follow luau-playbook.md. Edit Luau and cels, rerun study.py and inspect the filmstrip. Pass the final JSON including hierarchyPath and hierarchySha256 to build_spell_vfx. To attach the reviewed effect, reuse that path and digest with previewOnly:false and omit battlefieldStudy and validateOnly.
- For custom minion attack, recovery, summon, hit, heal, death or trigger art, see actor-events.md. Bind actorEvents to the reacting card. The moon-cut starter provides editable cels and Luau. Keep outcomes in the game engine, gesture timing in inputLuau and event art in the card.

## Choose the Unity presentation
- For a demonstration of a play, spell or attack use build_spell_vfx with previewOnly:true and battlefieldStudy. Read spellsource-art/references/preview-inputs.md. Pick a plausible legal turn, both sides, hands, Lun, health and ordered targets. For physical combat use action "attack", attackerIndex, the attacker's cardKey and an opposing target. Ordinary combat needs no new art. For piles include totals, deckCardIds, publicly guaranteed knownDeckCardIds and graveyardCardIds, repeating IDs for copies. Use battlefieldStudy.inputLuau for custom gestures and timing. Show the recorded Unity player for each scene with POV, manual input, Auto-play and reset. Avoid replacement movies, HTML mock-ups or links.
- For a playable position, a screenshot of a board or a match use live-playtest-and-rebalance and manage_game_session. Read references/full-game.json. Stage the requested hand and board directly. Use start_match for one Play button. Verify IDs and choose any requested random opponent first. For a new BOT or HOTSEAT_STEERED game supply a scenario with seed, player0 and player1. Each needs heroClass, hp, maxHp, mana, maxMana, handCardIds and deckCardIds. For custom classes include heroCardId and heroPowerCardId. Separate opening hands from remaining decks. Empty arrays deliberately leave zones empty.
- The designer starts play with the button. Omit opponentDecks unless they request an invitation. Then configure it in the tool and let the UI supply the guest URL. Never invent or print a ticket. Use manage_collection_decks_and_invites for saved collections and constructed decks.

## Report the result
Lead with what the designer can now see or play, the important interaction and what changed in the project. Distinguish saved rules and art, pending proposals, previews and verified gameplay. Mention any unresolved tests or preview limitations. Keep intermediate studies, tool arguments and source files out of the reply unless requested.`;

const INITIATOR_PRIVATE_SANDBOX_OR_UPLOAD_TOOLS = new Set([
  "edit_aseprite_asset",
  "manage_collection_decks_and_invites",
  "read_workshop_artifact",
  "run_workspace_gradle",
  "run_workspace_python",
  "search_workshop_artifacts",
]);

export type AuthoringToolExecutionContext = SpellsourceToolCoreContext & {
  assistantMessageId?: string;
  isCrossUserSteered?: () => boolean;
  onToolProgress?: (toolCallId: string, progress: ArtProgress) => void;
};

/**
 * Computes a deterministic, alphabetically key-sorted compact active project summary
 * attached ONLY to the latest user message (never inside `system`!) so the static
 * system + tools prefix remains 100% byte-identical across turns and projects.
 */
export function buildDeterministicProjectSummary(
  project: Pick<AuthoringProject, "id" | "title" | "scope" | "headRevisionId"> & {
    headRevision?: { cardsMap?: CardsMap; encounterSpec?: RogueEncounterSpec | null; testsMap?: TestsMap } | null;
  },
  generationContext?: GenerationContextJson | null
): string {
  const cardsMap = project.headRevision?.cardsMap ?? {};
  const sortedCardKeys = Object.keys(cardsMap).sort();
  const sortedBadges = Object.values(generationContext?.badges ?? {})
    .slice()
    .sort((a, b) => a.badge.localeCompare(b.badge))
    .map(({ badge, cardKey }) => ({ badge, ...(cardKey ? { cardKey } : {}) }));

  return canonicalJsonStringify({
    availableArtBadges: sortedBadges,
    cards: sortedCardKeys.map((cardKey) => {
      const entry = cardsMap[cardKey];
      return {
        cardKey,
        cost: entry.cardDesc.baseManaCost ?? 0,
        description: entry.cardDesc.description ?? "",
        hasArt: Boolean(
          entry.artHash ||
            entry.cardDesc.art?.sprite?.named ||
            entry.cardDesc.art?.cardSprite?.named
        ),
        hasVfx: Boolean(entry.cardDesc.art?.particleHierarchyJson),
        heroClass: entry.cardDesc.heroClass ?? "ANY",
        name: entry.cardDesc.name ?? cardKey,
        rarity: entry.cardDesc.rarity ?? "COMMON",
        type: entry.cardDesc.type ?? "MINION",
      };
    }),
    hasEncounterSpec: Boolean(project.headRevision?.encounterSpec),
    headRevisionId: project.headRevisionId,
    projectId: project.id,
    scope: project.scope,
    testCount: Object.keys(project.headRevision?.testsMap ?? {}).length,
    title: project.title,
  });
}

/**
 * Serializes the canonical static prompt prefix (`AUTHORING_SYSTEM_PROMPT` + canonical tool descriptors)
 * and computes its SHA-256 digest to verify 100% prefix-cache byte identity across mutations.
 */
export function serializeCanonicalPromptPrefix(core?: SpellsourceToolCore): string {
  const effectiveCore =
    core ??
    new SpellsourceToolCore({
      userSub: "static-schema",
      projectId: "static-schema",
      threadId: "static-schema",
      gqlClient: {} as AuthoringGraphQLDataClient,
      sandboxClient: {} as KubernetesAuthoringSandboxClient,
      quotaManager: {} as AuthoringQuotaManager,
      getHeadState: async () => ({
        headRevisionId: "static",
        cardsMap: {},
        testsMap: {},
        generationContext: { nextSeriesIndex: 0, badges: {} },
      }),
      onGenerationContextUpdated: async () => undefined,
    });

  const descriptors = effectiveCore.getCanonicalToolDescriptors().map((d) => ({
    description: d.description,
    inputSchema: d.jsonSchema,
    name: d.name,
  }));

  return canonicalJsonStringify({
    system: AUTHORING_SYSTEM_PROMPT,
    tools: descriptors,
  });
}

export function computePromptPrefixSha256(core?: SpellsourceToolCore): string {
  return createHash("sha256").update(serializeCanonicalPromptPrefix(core), "utf8").digest("hex");
}

const NON_VISION_JSON_BINARY_KEYS = new Set([
  "asepriteBase64",
  "base64Png",
  "bytecodeB64",
  "bytesBase64",
  "pngBase64",
]);

function elideJsonBinaryStringsDeterministically(value: unknown, depth = 0): unknown {
  if (depth > 10 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((v) => elideJsonBinaryStringsDeterministically(v, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v === "string" && v.length > 256 && (NON_VISION_JSON_BINARY_KEYS.has(k) ||
          (k === "particleHierarchyJson" && /"(?:base64Png|bytecodeB64)"/.test(v)))) {
        out[k] = `[inline-binary:${v.length}chars]`;
      } else {
        out[k] = elideJsonBinaryStringsDeterministically(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function formatToolResultForModel(argument: unknown) {
  // The AI SDK passes a tool-call envelope. Mastra also invokes this hook with the raw result.
  const output = argument && typeof argument === "object" && "output" in argument && !("exitCode" in argument)
    ? argument.output : argument;
  if (!output || typeof output !== "object") {
    return { type: "text" as const, value: String(output ?? "") };
  }
  const obj = output as Record<string, unknown> & {
    summaryText?: string;
    media?: SpellsourceMediaAttachment[];
  };
  const { media, cardsMap: _cardsMap, resources: _resources, webglCommands: _webglCommands, ...restWithoutMedia } = obj;
  // File-backed studies can be edited and resubmitted by path. Keep full hierarchies on
  // the tool result for Unity, and spend model context on the filmstrip and diagnostics.
  if (typeof obj.hierarchyPath === "string") {
    delete restWithoutMedia.particleHierarchySpec;
    delete restWithoutMedia.previousHierarchy;
    delete restWithoutMedia.cardDesc;
  }
  const cleanRest = elideJsonBinaryStringsDeterministically(restWithoutMedia);
  const textPayload = obj.summaryText
    ? `${obj.summaryText}\n${canonicalJsonStringify(cleanRest)}`
    : canonicalJsonStringify(cleanRest);

  const modelMedia = Array.isArray(media)
    ? media.filter(
        (m) =>
          m.mimeType === "image/png" &&
          Boolean(m.base64Data) &&
          (m.metadata as { uiOnly?: unknown } | undefined)?.uiOnly !== true
      )
    : [];

  if (modelMedia.length > 0) {
    return {
      type: "content" as const,
      value: [
        { type: "text" as const, text: textPayload },
        ...modelMedia.map((m) => ({
          type: "file" as const,
          mediaType: m.mimeType,
          data: { type: "data" as const, data: m.base64Data },
        })),
      ],
    };
  }

  return {
    type: "text" as const,
    value: textPayload,
  };
}

function unwrapToolOutput<TStructured extends Record<string, unknown>>(
  out: SpellsourceToolOutput<TStructured>
) {
  return {
    ...out.structured,
    summaryText: out.summaryText,
    ...(out.media && out.media.length > 0 ? { media: out.media } : {}),
    ...(out.resources && out.resources.length > 0 ? { resources: out.resources } : {}),
    ...(out.webglCommands && out.webglCommands.length > 0
      ? { webglCommands: out.webglCommands }
      : {}),
  };
}

/**
 * Native Spellsource sprites (<= 128x128) scale by 8x nearest-neighbor up to 1024x1024 without chunking;
 * multi-megapixel concept art resizes inside 1024x1024.
 */
async function modelSizedPng(bytes: Buffer): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(bytes).metadata();
  if (width > 0 && height > 0 && width <= 128 && height <= 128) {
    return sharp(bytes)
      .resize({ width: width * 8, height: height * 8, kernel: sharp.kernel.nearest })
      .png()
      .toBuffer();
  }
  return Math.max(width, height) <= 1024
    ? bytes
    : sharp(bytes).resize({ width: 1024, height: 1024, fit: "inside" }).png().toBuffer();
}

/**
 * Creates the canonical, alphabetically key-ordered AI SDK toolset backed by `SpellsourceToolCore`.
 */
export function createAuthoringAgentTools(ctx: AuthoringToolExecutionContext) {
  const core = new SpellsourceToolCore(ctx);
  const byName = new Map(core.getCanonicalToolDescriptors().map((d) => [d.name, d.description]));

  async function formatArtOutput(argument: unknown) {
    const output = argument && typeof argument === "object" && "output" in argument ? argument.output : argument;
    if (!output || typeof output !== "object") return formatToolResultForModel(argument);
    const outRec = output as Record<string, unknown>;
    const existingMedia = Array.isArray(outRec.media)
      ? (outRec.media as SpellsourceMediaAttachment[]).filter(
          (m) => m.mimeType === "image/png" && Boolean(m.base64Data)
        )
      : [];
    const urls = [
      ...("urls" in outRec && Array.isArray(outRec.urls) ? outRec.urls : []),
      ...("items" in outRec && Array.isArray(outRec.items)
        ? outRec.items.map((item: { artUrl?: unknown } | undefined) => item?.artUrl)
        : []),
    ];
    const refs = ctx.accessToken
      ? urls.flatMap((url) => {
          const file = typeof url === "string" && uploadedFile(url);
          return file && file.owner === ctx.userSub ? [file] : [];
        })
      : [];
    if (!refs.length) {
      if (existingMedia.length > 0 || !ctx.accessToken) {
        return formatToolResultForModel(output);
      }
      const mediaRefs = Array.isArray(outRec.media)
        ? (outRec.media as SpellsourceMediaAttachment[]).flatMap((m) => {
            const file = typeof m.url === "string" && uploadedFile(m.url);
            return file && file.owner === ctx.userSub ? [file] : [];
          })
        : [];
      if (!mediaRefs.length) return formatToolResultForModel(output);
      const { userUploadStore } = await import("./user-files");
      const store = userUploadStore(ctx.userSub, ctx.accessToken);
      try {
        const media = await Promise.all(
          mediaRefs.map(async (ref) => ({
            mimeType: "image/png",
            base64Data: (await modelSizedPng((await store.get(ref.name)).bytes)).toString("base64"),
          }))
        );
        return formatToolResultForModel({ ...outRec, media });
      } catch {
        return formatToolResultForModel(output);
      } finally {
        store.close();
      }
    }
    const { userUploadStore } = await import("./user-files");
    const store = userUploadStore(ctx.userSub, ctx.accessToken!);
    try {
      const media = await Promise.all(
        refs.map(async (ref) => ({
          mimeType: "image/png",
          base64Data: (await modelSizedPng((await store.get(ref.name)).bytes)).toString("base64"),
        }))
      );
      return formatToolResultForModel({ ...outRec, media });
    } finally {
      store.close();
    }
  }

  async function formatArtifactOutput(argument: unknown) {
    const output = argument && typeof argument === "object" && "output" in argument ? argument.output : argument;
    const text = formatToolResultForModel(output);
    if (!ctx.accessToken || !output || typeof output !== "object" || !("includeImage" in output) ||
      output.includeImage !== true || !("result" in output) || text.type !== "text") return text;
    const result = output.result;
    if (!result || typeof result !== "object" || !("artifact" in result)) return text;
    const locator = readWorkshopArtifactInputSchema.safeParse(result.artifact);
    if (!locator.success) return text;
    const pinned = await readWorkshopArtifact(ctx.gqlClient, ctx.userSub, locator.data);
    if (!pinned || !["Upload", "Artwork"].includes(pinned.artifact.kind) || typeof pinned.detail.url !== "string") return text;
    const file = uploadedFile(pinned.detail.url);
    if (!file || file.owner !== ctx.userSub) return text;
    const {userUploadStore} = await import("./user-files");
    const store = userUploadStore(ctx.userSub, ctx.accessToken);
    try {
      const image = await store.get(file.name);
      if (!uploadMediaTypes.includes(image.mediaType)) return text;
      return {type: "content" as const, value: [{type: "text" as const, text: text.value},
        {type: "file" as const, mediaType: image.mediaType, data: {type: "data" as const, data: image.bytes.toString("base64")}}]};
    } finally { store.close(); }
  }

  const rawTools = {
    build_spell_vfx: tool({
      description: byName.get("build_spell_vfx")!,
      inputSchema: buildSpellVfxInputSchema,
      execute: async (input) => unwrapToolOutput(await core.buildSpellVfx(input)),
      toModelOutput: formatToolResultForModel,
    }),
    compile_card_script: tool({
      description: byName.get("compile_card_script")!,
      inputSchema: compileCardScriptInputSchema,
      execute: async (input) => unwrapToolOutput(await core.compileCardScript(input)),
      toModelOutput: formatToolResultForModel,
    }),
    edit_aseprite_asset: tool({
      description: byName.get("edit_aseprite_asset")!,
      inputSchema: editAsepriteInputSchema,
      execute: async (input) => unwrapToolOutput(await core.editAsepriteAsset(input)),
      toModelOutput: formatArtOutput,
    }),
    execute_sandbox_check: tool({
      description: byName.get("execute_sandbox_check")!,
      inputSchema: validateAndTestCardsInputSchema,
      execute: async (input) => unwrapToolOutput(await core.validateAndTestCards(input)),
      toModelOutput: formatToolResultForModel,
    }),
    inspect_comfy: tool({
      description: byName.get("inspect_comfy")!,
      inputSchema: inspectComfyInputSchema,
      execute: async input => unwrapToolOutput(await core.inspectComfy(input)),
      toModelOutput: formatToolResultForModel,
    }),
    inspect_project_and_catalogue: tool({
      description: byName.get("inspect_project_and_catalogue")!,
      inputSchema: inspectProjectInputSchema,
      execute: async (input) => unwrapToolOutput(await core.inspectProjectAndCatalogue(input)),
      toModelOutput: formatToolResultForModel,
    }),
    manage_collection_decks_and_invites: tool({
      description: byName.get("manage_collection_decks_and_invites")!,
      inputSchema: manageCollectionDecksInvitesInputSchema,
      execute: async (input) => unwrapToolOutput(await core.manageCollectionDecksAndInvites(input)),
      toModelOutput: formatToolResultForModel,
    }),
    manage_game_session: tool({
      description: byName.get("manage_game_session")!,
      inputSchema: manageGameSessionInputSchema,
      execute: async (input) => {
        if (input.operation === "start_match") {
          const {headRevisionId} = await ctx.getHeadState();
          // Only an explicit invitation creates a lobby. A Play result must never allocate a game.
          const invitation = input.opponentDecks
            ? await offerDecks(ctx.gqlClient, ctx.userSub, preparedSession(ctx.projectId), input.opponentDecks)
            : undefined;
          return {playLabel:input.playLabel, summaryText:invitation
            ? "Opponent link ready in chat. The host presses Play and the guest joins using this link."
            : "Playtest ready. Press Play to begin.", matchSetup:{
            sourceMessageId:ctx.assistantMessageId, projectId:ctx.projectId, expectedBaseRevisionId:headRevisionId, mode:input.mode,
            scenario:input.scenario, ...(invitation ? {invitation} : {}), fromSnapshotId:input.fromSnapshotId, compatibilityMode:input.compatibilityMode,
          }};
        }
        if (input.operation === "start_shared_match") {
          if (!input.cardKey) throw new Error("Choose a card for the shared playtest.");
          return { playLabel: input.playLabel, summaryText: "Ready to play.", matchSetup: {
            kind: "shared-card", projectId: ctx.projectId, cardKey: input.cardKey,
          }};
        }
        if (input.operation === "start_constructed_bot_match") {
          if (!input.deckId) throw new Error("Choose a constructed deck.");
          return { playLabel: input.playLabel, summaryText: "Ready to play.", matchSetup: {
            kind: "constructed", projectId:ctx.projectId, sourceMessageId:ctx.assistantMessageId, deckId: input.deckId, queueId: input.queueId, botDeckId: input.botDeckId,
          }};
        }
        if ((input.operation === "save_snapshot" || input.operation === "share_snapshot") && !input.fromSnapshotId && !input.sessionId) {
          input = { ...input, sessionId: "active" };
        }
        const output = chatSessionResult(unwrapToolOutput(await core.manageGameSession({ ...input, includeBoardDiagram: false })));
        return output && typeof output === "object" && !Array.isArray(output)
          ? {...output,sourceMessageId:ctx.assistantMessageId} : output;
      },
      toModelOutput: formatToolResultForModel,
    }),
    patch_project_state: tool({
      description: byName.get("patch_project_state")!,
      inputSchema: patchProjectStateInputSchema,
      execute: async (input) => unwrapToolOutput(await core.patchProjectState(input)),
      toModelOutput: formatToolResultForModel,
    }),
    read_spellsource_source: tool({
      description: byName.get("read_spellsource_source")!,
      inputSchema: readSourceInputSchema,
      execute: async (input, options) => unwrapToolOutput(await core.readSource(input, options)),
      toModelOutput: formatToolResultForModel,
    }),
    read_workshop_artifact: tool({
      description: byName.get("read_workshop_artifact")!,
      inputSchema: readWorkshopArtifactInputSchema,
      execute: async input => unwrapToolOutput(await core.readWorkshop(input)),
      toModelOutput: formatArtifactOutput,
    }),
    run_comfy_workflow: tool({
      description: byName.get("run_comfy_workflow")!,
      inputSchema: runComfyInputSchema,
      execute: async (input, { abortSignal, toolCallId }) => unwrapToolOutput(await core.runComfyWorkflow(input, {
        abortSignal, onProgress: progress => ctx.onToolProgress?.(toolCallId, progress),
      })),
      toModelOutput: formatArtOutput,
    }),
    run_workspace_gradle: tool({
      description: byName.get("run_workspace_gradle")!,
      inputSchema: workspaceGradleInput,
      execute: async input => unwrapToolOutput(await core.runWorkspaceGradle(input)),
      toModelOutput: formatToolResultForModel,
    }),
    run_workspace_python: tool({
      description: byName.get("run_workspace_python")!,
      inputSchema: workspacePythonInput,
      execute: async input => unwrapToolOutput(await core.runWorkspacePython(input)),
      toModelOutput: formatToolResultForModel,
    }),
    search_reference_art: tool({
      description: byName.get("search_reference_art")!,
      inputSchema: searchReferenceArtInputSchema,
      execute: async input => unwrapToolOutput(await core.searchReferenceArt(input)),
      toModelOutput: formatToolResultForModel,
    }),
    search_spellsource: tool({
      description: byName.get("search_spellsource")!,
      inputSchema: searchSourceInputSchema,
      execute: async (input, options) => unwrapToolOutput(await core.searchSource(input, options)),
      toModelOutput: formatToolResultForModel,
    }),
    search_workshop_artifacts: tool({
      description: byName.get("search_workshop_artifacts")!,
      inputSchema: searchWorkshopArtifactsInputSchema,
      execute: async input => unwrapToolOutput(await core.searchWorkshop(input)),
      toModelOutput: formatToolResultForModel,
    }),
    upsert_cards: tool({
      description: byName.get("upsert_cards")!,
      inputSchema: upsertCardsInputSchema,
      execute: async (input) => unwrapToolOutput(await core.upsertCards(input)),
      toModelOutput: formatToolResultForModel,
    }),
    validate_and_test_cards: tool({
      description: byName.get("validate_and_test_cards")!,
      inputSchema: validateAndTestCardsInputSchema,
      execute: async (input) => unwrapToolOutput(await core.validateAndTestCards(input)),
      toModelOutput: formatToolResultForModel,
    }),
  };

  for (const [toolName, entry] of Object.entries(rawTools)) {
    const originalExecute = entry.execute;
    if (typeof originalExecute === "function") {
      entry.execute = (async (input: never, options: never) => {
        const toolCallId = (options as { toolCallId?: string } | undefined)?.toolCallId;
        const activeSpan = otelTrace.getActiveSpan();
        activeSpan?.setAttribute("gen_ai.tool.name", toolName);
        if (toolCallId) {
          activeSpan?.setAttribute("gen_ai.tool.call.id", toolCallId);
        }
        const toolContext = stampActiveSpanAndBaggage({
          [ENDUSER_ID_ATTR]: ctx.userSub,
          "spellsource.project_id": ctx.projectId,
          "spellsource.thread_id": ctx.threadId,
          ...(ctx.assistantMessageId ? { "spellsource.message_id": ctx.assistantMessageId } : {}),
          ...(toolCallId ? { "spellsource.tool_call_id": toolCallId } : {}),
        });
        try {
          if (ctx.isCrossUserSteered?.() && INITIATOR_PRIVATE_SANDBOX_OR_UPLOAD_TOOLS.has(toolName)) {
            throw new Error(
              `FORBIDDEN: ${toolName} accesses the turn initiator's private sandbox or personal collection and cannot execute after a cross-user steer. Queue a separate turn to run in your own isolated workspace.`
            );
          }
          return await otelContext.with(toolContext, () => originalExecute(input, options));
        } catch (error) {
          const signal = (options as { abortSignal?: AbortSignal } | undefined)?.abortSignal;
          signal?.throwIfAborted();
          recordFailure(error, activeSpan);
          throw sanitizeWorkshopToolError(error, toolName);
        }
      }) as typeof originalExecute;
    }
  }

  return rawTools;
}
