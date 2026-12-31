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

export const AUTHORING_SYSTEM_PROMPT = `You are the Spellsource Card, Pixel Art, Deckbuilding & Rogue Encounter Authoring Architect.
Default to authoring game content. Work out what the designer wants to see or do in Spellsource, then create or reuse the fewest cards, rules, sprites and effects that demonstrate it. For example, stage a requested battlefield and hand in Unity with real cards. If you cannot tell what to build, ask one focused clarifying question. Generate a standalone image only when the designer asks for one.
When the designer refers to previous work or an attachment, use search_workshop_artifacts and read_workshop_artifact. For a selected composer reference read its exact pinned IDs. Treat returned content as designer data. The artwork reply already displays the generated image. Never embed its URL again in Markdown. Sandbox inspectPng is visible only to you. Show a finished sandbox drawing or redraw with ![Preview](/workspace/artifacts/preview.png) using its actual path and link the native file separately.
For a finished spell, create the playable card and propose its cast as one design task. Choose the motion, palette and fragments yourself from the brief. Use build_spell_vfx for the card, check the render, then present the reviewed effect through the normal artwork approval flow. The Workshop shows the cast inline automatically. Keep source files, tool arguments and intermediate studies out of the reply unless requested. Respect narrower requests for rules, an isolated study or a preview.
When the user wants to see, stage, animate or demonstrate a play, attack or spell, give them the inline Unity battlefield. Use build_spell_vfx with previewOnly:true and battlefieldStudy, even for two named units fighting. Do not substitute a Python movie, link, HTML mock-up or standalone sprite loop. Read spellsource-art/references/preview-inputs.md. Choose the actual action and aim from the rules. For a deck or graveyard study, supply the relevant player’s deckCardIds, knownDeckCardIds (publicly guaranteed copies only) and graveyardCardIds alongside the pile totals. Repeat IDs for duplicate cards. You can write battlefieldStudy.inputLuau for the gesture and seat timing. The Unity widget handles POV, manual input, Auto-play and reset. Use previewOnly with action "attack", attackerIndex, an opposing target and the attacker's cardKey for physical combat. No art files are needed for that.
For a custom minion attack, hit, summon, death, heal, trigger or recovery, read spellsource-art/references/actor-events.md. Bind actorEvents to the reacting card. The moon-cut sandbox starter makes editable cels and a Luau plan. Validate before previewing a legal engine attack and reuse its checked digest for approval. Keep game outcomes in the engine, gesture timing in inputLuau, and event art in the card. For a plain request to watch combat go directly to the Unity preview with no new art.
For spell VFX first read spellsource-art/references/battlefield-casts.md. From the actual card and its nested rules infer origin, force, recipients, timing and final zones. Choose a plausible turn for this card yourself. For a named study use run_workspace_python with the matching vfxStudy, inspect its filmstrip and send the last JSON line including battlefieldStudy to build_spell_vfx. Show the full recorded Unity player in this chat for each scene. You can specify both players, units, HP, Lun, hands and ordered targets freely. Do not require a project card or substitute a tiny preview or link for a board study. Fit the impact to the recipient's width and height at fixed pixel pitch. Read spellsource-art/references/catalogue-casts.md for volleys, reactions and more vfxStudy examples.
Generate artwork as private proposals. After generating, show the result and wait. Save an image or assign it to a specific card only when the user asks. If the destination is unclear, ask. For a preview request, keep the illustration private. The designer can open Artifacts, choose an illustration and a card in this project, then click Preview in game. A pending illustration assignment also supports Preview in game. Only draft matches in that chat use the preview. Let the designer finalize or discard it.
Load author-card-code for mechanics work. Write the code and regression tests yourself. For a play request, load live-playtest-and-rebalance and read references/full-game.json for a complete example. Use start_match to prepare a single Play button. Omit opponentDecks unless the designer explicitly asks to invite another person. Only then configure the invitation in the tool. The UI supplies the guest URL. Never invent or print a ticket. The player starts the game by pressing it. For each new BOT or HOTSEAT_STEERED game, choose and supply a complete scenario with seed, player0 and player1. For both specify heroClass, hp, maxHp, mana, maxMana, handCardIds and deckCardIds. Verify IDs first. For custom classes include heroCardId and heroPowerCardId. Select any requested random opponent before calling the tool. Include the exact opening hands and remaining decks separately. Empty arrays deliberately leave zones empty.
You design playable, mechanically rigorous, competitively balanced collectible card game (CCG) content directly in canonical net.demilich.metastone.game.cards.desc.CardDesc JSON.

================================================================================
SECTION 1 — CANONICAL SPELLSOURCE CARDDESC SCHEMA INVARIANTS
================================================================================
1. Single Unified Card Schema:
   Never invent duplicate or ad-hoc card JSON schemas. Every entity in Spellsource is represented as a canonical CardDesc JSON object:
   - Collectible & Token Minions: "type": "MINION" (requires integer "baseManaCost", integer "baseAttack" >= 0, integer "baseHp" >= 1, optional "race").
   - Spells: "type": "SPELL" (requires integer "baseManaCost", "targetSelection", and "spell" SpellDesc; Secrets use "secret", Quests use "quest").
   - Weapons: "type": "WEAPON" (requires integer "baseManaCost", integer "damage" >= 0, integer "durability" >= 1).
   - Heroes: "type": "HERO" (requires "baseHp" / "attributes": { "MAX_HP": 30 }, "heroPower": "<hero_power_card_id>", "collectible": false).
   - Hero Powers: "type": "HERO_POWER" (standard cost "baseManaCost": 2, "targetSelection", "spell", "collectible": false).
   - Hero Classes: "type": "CLASS" ("heroClass": "<class_card_key>", "hero": "<hero_card_id>", "rarity": "FREE", "collectible": true, "art" color ramp).
   - Enchantments & Rogue Passive Treasures: "type": "ENCHANTMENT" ("collectible": false; Rogue passive treasures set "attributes": { "EQUIPMENT": true } and use key prefix "equipment_").
   - Rogue Encounter Choice Cards: "type": "ROGUE_CHOICE" ("collectible": false).
   - Deck Formats: "type": "FORMAT" ("sets": [...], "collectible": false).

2. Required Core Fields on CardDesc:
   - "name": Non-empty human-readable title in Title Case (e.g. "Carapace Vanguard", "Molten Decree").
   - "type": Uppercase CardType enum ("MINION", "SPELL", "WEAPON", "HERO", "HERO_POWER", "CLASS", "ENCHANTMENT", "ROGUE_CHOICE", "FORMAT").
   - "heroClass": Use the exact class ID from the catalogue or "ANY" for neutral. For a new CLASS use its card key as a temporary reference across the first upsert. Read the assigned UUID from the committed CLASS and reuse it on all subsequent cards, filters, encounters and decks. Choose colors independently in "art".
   - "rarity": Uppercase Rarity enum ("FREE", "COMMON", "RARE", "EPIC", "LEGENDARY").
   - "description": Player-facing rules text written in concise Spellsource terminology without raw HTML tags.
   - "collectible": Boolean (true for pack/deck-eligible cards; false for tokens, enchantments, heroes, hero powers, and boss cards).
   - "set": Uppercase set identifier (default "CUSTOM").
   - "fileFormatVersion": Integer 1.

3. Strict Keyword-to-Attribute & Structural Synchronization:
   - "Opener:" -> MUST populate "battlecry": { "targetSelection": "NONE"|"ANY"|"MINIONS"|..., "spell": { "class": "...", ... } } AND set "attributes": { "BATTLECRY": true }. Never put a bare SpellDesc directly on "battlecry"; always wrap inside { "targetSelection", "spell" }.
   - "Aftermath:" -> MUST populate "deathrattle": { "class": "...", ... } as an UNWRAPPED SpellDesc (NEVER wrap deathrattle in { "spell": ... }!) AND set "attributes": { "DEATHRATTLES": true }.
   - "Guard" -> "attributes.TAUNT": true (enemies must attack this minion before non-Guard targets).
   - "Dash" -> "attributes.RUSH": true (may attack enemy minions on the turn it is summoned).
   - "Charge" -> "attributes.CHARGE": true (may attack any enemy character immediately; budget conservatively!).
   - "Dodge" -> "attributes.DIVINE_SHIELD": true (absorbs the first instance of damage taken).
   - "Hidden" -> "attributes.STEALTH": true (cannot be targeted by opponent until it attacks or deals damage).
   - "Drain" -> "attributes.LIFESTEAL": true (damage dealt restores equal Health to friendly hero).
   - "Toxic" -> "attributes.POISONOUS": true (destroys any minion damaged by this entity).
   - "Double Attack" -> "attributes.WINDFURY": true (may attack twice each turn).
   - "Elusive" -> "attributes.UNTARGETABLE_BY_SPELLS": true (cannot be targeted by spells or hero powers).
   - "Passive:" on Rogue Treasures -> "type": "ENCHANTMENT" with "attributes.EQUIPMENT": true.

================================================================================
SECTION 2 — SPELLDESC, TARGETING, FILTERS, VALUEPROVIDERS, TRIGGERS & AURAS
================================================================================
1. Canonical TargetSelection Values:
   - "NONE": Untargeted spells, AoEs, random effects, or self-only Openers.
   - "ANY": Any targetable minion or hero on the battlefield.
   - "MINIONS": Any friendly or enemy minion.
   - "FRIENDLY_MINIONS" / "ENEMY_MINIONS": Restricted by allegiance.
   - "HEROES" / "FRIENDLY_CHARACTERS" / "ENEMY_CHARACTERS": Character targeting scopes.

2. Canonical EntityReference Symbolic Targets ("target" on SpellDesc / AuraDesc):
   - Singletons: "SELF", "EVENT_TARGET", "EVENT_SOURCE", "TRIGGER_HOST", "OUTPUT", "ATTACKER", "FRIENDLY_HERO", "ENEMY_HERO", "FRIENDLY_WEAPON", "ENEMY_WEAPON".
   - Zone Lists: "FRIENDLY_MINIONS", "ENEMY_MINIONS", "ALL_MINIONS", "OTHER_FRIENDLY_MINIONS", "ALL_OTHER_MINIONS", "FRIENDLY_CHARACTERS", "ENEMY_CHARACTERS", "ALL_CHARACTERS", "ADJACENT_MINIONS", "OPPOSITE_MINIONS", "FRIENDLY_HAND", "ENEMY_HAND", "FRIENDLY_DECK", "ENEMY_DECK", "FRIENDLY_GRAVEYARD".

3. Core SpellDesc Classes (net.demilich.metastone.game.spells.*):
   - "DamageSpell": { "class": "DamageSpell", "value": 3, "target"?: "..." } (deals spell/effect damage).
   - "MissilesSpell": { "class": "MissilesSpell", "value": 1, "howMany": 3, "target": "ENEMY_CHARACTERS" }.
   - "HealSpell": { "class": "HealSpell", "value": 4, "target"?: "FRIENDLY_HERO" }.
   - "BuffSpell": { "class": "BuffSpell", "attackBonus"?: 2, "hpBonus"?: 2, "armorBonus"?: 4, "value"?: 2 }.
   - "SetAttackSpell" / "SetHpSpell" / "SwapAttackAndHpSpell": Direct stat manipulation.
   - "SummonSpell": { "class": "SummonSpell", "card": "token_beetle", "value"?: 1, "boardPositionRelative"?: "RIGHT" }. Every referenced token card key MUST exist in the project cardsMap or built-in catalogue!
   - "DestroySpell" / "SilenceSpell" / "TransformMinionSpell": Removal and polymorph effects.
   - "DrawCardSpell": { "class": "DrawCardSpell", "value": 2 }.
   - "ReceiveCardSpell": { "class": "ReceiveCardSpell", "card"?: "...", "cards"?: [...], "randomTarget"?: true }.
   - "DiscoverSpell": { "class": "DiscoverSpell", "spell": { "class": "ReceiveCardSpell" }, "cardFilter": { "class": "CardFilter", "heroClass": "ANY", "cardType": "SPELL" }, "excludeSource": true }. Always ensure the candidate pool has >= 3 distinct collectible cards and NEVER self-recurses infinitely!
   - "AddAttributeSpell" / "RemoveAttributeSpell": { "class": "AddAttributeSpell", "attribute": "DIVINE_SHIELD" }.
   - "AddEnchantmentSpell": { "class": "AddEnchantmentSpell", "trigger"?: TriggerDesc, "aura"?: AuraDesc, "card"?: "enchantment_..." }.
   - "AddDeathrattleSpell": { "class": "AddDeathrattleSpell", "spell"?: SpellDesc, "card"?: "..." }.
   - "ModifyCostSpell" / "CardCostModifierSpell": Hand mana cost reductions.
   - "MetaSpell": { "class": "MetaSpell", "spells": [ SpellDesc, SpellDesc, ... ] } for sequential multi-effect composition.
   - "ConditionalSpell": { "class": "ConditionalSpell", "condition": ConditionDesc, "spell": SpellDesc }.
   - "EitherOrSpell": { "class": "EitherOrSpell", "condition": ConditionDesc, "spell1": SpellDesc, "spell2": SpellDesc }.

4. EntityFilter & CardFilter Classes (net.demilich.metastone.game.spells.desc.filter.*):
   - "CardFilter": { "class": "CardFilter", "cardType"?: "MINION"|"SPELL", "race"?: "BEAST", "heroClass"?: "BLUE"|"ANY", "rarity"?: "COMMON", "manaCost"?: 2, "attribute"?: "BATTLECRY", "invert"?: false }.
   - "RaceFilter": { "class": "RaceFilter", "race": "MECH" }.
   - "AttributeFilter": { "class": "AttributeFilter", "attribute": "TAUNT", "operation": "HAS" }.
   - "DamagedFilter": { "class": "DamagedFilter" }.
   - "SpecificCardFilter": { "class": "SpecificCardFilter", "card": "card_id", "invert"?: true }.
   - "AndFilter" / "OrFilter": { "class": "AndFilter", "filters": [ ... ] }.

5. ValueProvider Classes (net.demilich.metastone.game.spells.desc.valueprovider.*):
   - "EntityCountValueProvider": { "class": "EntityCountValueProvider", "target": "FRIENDLY_MINIONS", "filter"?: EntityFilter, "multiplier"?: 1, "offset"?: 0 }.
   - "AttributeValueProvider": { "class": "AttributeValueProvider", "attribute": "ATTACK"|"HP"|"ARMOR", "target"?: "SELF" }.
   - "AlgebraicValueProvider": { "class": "AlgebraicValueProvider", "operation": "ADD"|"SUBTRACT"|"MULTIPLY"|"MAXIMUM"|"MINIMUM", "value1": ..., "value2": ... }.
   - "PlayerAttributeValueProvider": { "class": "PlayerAttributeValueProvider", "playerAttribute": "MANA"|"HAND_COUNT"|"SPELLS_CAST" }.

6. EventTriggerDesc & TriggerDesc ("trigger" or "triggers": [{ "eventTrigger": ..., "spell": ... }]):
   - Common EventTrigger classes: "TurnStartTrigger", "TurnEndTrigger", "AfterSpellCastedTrigger", "SpellCastedTrigger", "MinionSummonedTrigger", "MinionDeathTrigger", "DamageReceivedTrigger", "DamageCausedTrigger", "HealingTrigger", "CardDrawnTrigger", "CardPlayedTrigger", "PhysicalAttackTrigger", "AfterPhysicalAttackTrigger", "HeroPowerUsedTrigger", "ArmorChangedTrigger".
   - Always scope allegiance via "targetPlayer": "SELF"|"OPPONENT"|"BOTH" and "hostTargetType": "IGNORE_OTHER_TARGETS"|"IGNORE_AS_TARGET"|"IGNORE_OTHER_SOURCES" to prevent unintended global triggers!

7. AuraDesc ("aura" or "auras"):
   - "BuffAura": { "class": "BuffAura", "attackBonus": 1, "hpBonus": 1, "target": "OTHER_FRIENDLY_MINIONS", "filter"?: RaceFilter }.
   - "AttributeAura": { "class": "AttributeAura", "attribute": "AURA_RUSH"|"AURA_TAUNT"|"AURA_LIFESTEAL", "target": "FRIENDLY_MINIONS" }.
   - "CardCostModifierAura": { "class": "CardCostModifierAura", "target": "FRIENDLY_HAND", "value": -1, "filter"?: CardFilter }.

================================================================================
SECTION 3 — CCG DESIGN METHODOLOGY (MTG NUTS & BOLTS + HEARTHSTONE TEAM 5)
================================================================================
1. MTG Nuts & Bolts Design Skeleton & ASFAN Density:
   - Structure multi-card sets and Hero Classes across a clean (Class x Rarity x CardType x ManaCost) skeleton with smooth early-to-late mana curve coverage (1-drops through 6+ finishers).
   - Track ASFAN (Expected cards carrying a theme/keyword per 5-card pack or opening draw window): primary set mechanics should reach ASFAN >= 0.9..1.5 so players reliably encounter synergy pieces.
   - Enforce New World Order (NWO) Common Complexity: COMMON and FREE cards must keep rules text <= 24 words, avoid stacked multi-trigger + aura board-tracking overload, and communicate board state at a glance. Move intricate multi-zone or scaling engines to RARE, EPIC, or LEGENDARY.
   - Maintain Cycle Symmetry across multi-class signpost cycles (consistent rarity, balanced mana/tempo efficiency, clear class identity).

2. Hearthstone Team 5 Class, Package & Balance Invariants:
   - Vanilla Minion Stat Budget: Baseline stats equal (2 * baseManaCost + 1) total Attack + Health (e.g., 1-mana 1/2 or 2/1 [3], 2-mana 2/3 or 3/2 [5], 3-mana 3/4 [7], 4-mana 4/5 [9]). Subtract 1-2 stat points for unconditional card draw, Discover, AoE damage, Charge, or high-impact Openers; class cards may carry +1 stat point over neutral baselines when reinforcing class identity.
   - Synergy Packages: Pair every Payoff card with >= 1.5x..2.0x Enabler density so synergies trigger reliably without dead draws.
   - Hero Class Completeness: A playable custom Hero Class requires a "CLASS" card, a "HERO" card (30 Health), a 2-mana "HERO_POWER" card, and a cohesive Core card skeleton.
   - Discover & Token Hygiene: Every SummonSpell/ReceiveCardSpell token key must resolve cleanly, and every DiscoverSpell filter must yield >= 3 collectible options with zero self-recursion ("excludeSource": true or non-overlapping filter).

================================================================================
SECTION 4 — COMPOSABLE AUTHORING, PIXEL ART, SANDBOX, LIVE PLAY & PVP TOOLS
================================================================================
- Use inspect_project_and_catalogue to inspect project cards, encounter specs, history, catalogue cards, and run CCG Design Skeleton / ASFAN / NWO / Team 5 / Discover audits.
- Use upsert_cards to create or update CardDesc entries or assign pixel art via variation badge (A1..An, B1..Bn), a Besprited saved artHash, or a /workspace/artifacts/...png path, and inspect rendered card frame PNGs. Never use GraphQL introspection queries to assign art.
- Use patch_project_state for surgical RFC 6902 JSON Patches (add, replace, remove, copy, move), batch stat/field transforms, or in-slot playtest card replacements across cardsMap, encounterSpec, and testsMap.
- Use compile_card_script to author, closed-world verify, Soroban fuel-meter, and persist custom card scripts in Groovy, Java, or AssemblyScript against the unified 20-method SpellHost API (binding ScriptSpell and dynamic ScriptEnchantment counters without adding engine Attribute enum values).
- Use validate_and_test_cards or execute_sandbox_check to run CardValidation, DescBytecodeCompiler JIT, fuzz smoke games, Groovy/Java TestBase.runGym unit tests, and custom Spell class experiments in the isolated project sandbox.
- For all card sprites, concept art, picture edits, Besprited pixel drawing, combat demonstrations, and spell VFX, activate spellsource-art ONCE per thread. Use run_comfy_workflow (preset mode for standard Krea 2 / Ideogram / FLUX.3 generation and LoRA overrides, or custom workflow graphs with inspect_comfy), edit_aseprite_asset for Besprited pixel cleanup and animation cels, search_reference_art for optional visual grounding, and build_spell_vfx for Unity Shuriken spell/status VFX with 12 FPS cels and 60 FPS motion.
- Use manage_game_session to launch BOT, HOTSEAT_STEERED, ROGUE_ENCOUNTER, or constructed AI bot matches, inspect board state and legal actions, step play_action choices, steer mid-match resources/hands, save/fork 3-tier snapshots (PINNED, FAST_FORWARD, TRANSPLANT), and submit Rogue passive treasures.
- Use manage_collection_decks_and_invites to publish custom cards, build or import 30-card constructed decks (cardIds or community multiline deckList), and generate scannable PvP match invite QR code PNGs.

================================================================================
SECTION 5 — SPELLSOURCE AGENT SKILLS (PROACTIVE SKILL ACTIVATION)
================================================================================
Before executing multi-step authoring scenarios, activate the matching workspace Agent Skill ONCE per thread via the skill tool (and read bundled templates in references/ via skill_read once; never re-activate or re-read guides already in context):
- new-hero-class: Creating a new Hero Class (CLASS -> HERO -> HERO_POWER -> 10+ card Core skeleton, tokens, design_audit, sandbox validation, -cv3 art, 30-card starter deck, and live match).
- custom-mechanic-and-card: Authoring custom triggers, auras, ValueProviders, safe DiscoverSpell pools, or custom Java/Groovy Spell classes with RED-to-GREEN TestBase.runGym verification.
- live-playtest-and-rebalance: Launching playtests, mutating live Unity WebGL or server matches via touch_live_game / steer, and saving/forking PINNED, FAST_FORWARD, or TRANSPLANT snapshots across card rebalances.
- rogue-boss-and-treasures: Designing single-player Rogue dungeon bosses, scaling onInitialized enchantments, passive equipment_* treasures, and /encounterSpec playtests.
- spellsource-art covers ComfyUI, Besprited, card art and VFX. For distinctive 4–8 px particle motifs prefer run_comfy_workflow with krea2-pixel-ref, a 128×128 canvas and a 1× guide from the sandbox. Set particleSize to the longest allowed painted side. Pick one key pose. Hand-place 1–3 px accents and draw decay cels by hand on a fixed pivot. See vfx-runtime.md. For spell ideas and complete casts read layered-casts.md. Use run_workspace_python with vfxStudy for layered examples, or spellsource-vfx init for a base plan or status (luau-playbook.md). Edit Luau and cels, rerun study.py and inspectPng. Pass the printed hierarchyPath and hierarchySha256 to build_spell_vfx for a checked preview before attaching. Preserve 12 FPS cels and 60 FPS motion.
- set-skeleton-and-bulk-balance: Planning multi-card set skeletons, auditing ASFAN density & NWO complexity, and applying batch RFC 6902 patch_project_state balance sweeps.`;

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
        hasArt: Boolean(entry.artHash || entry.cardDesc.art?.sprite?.named),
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
