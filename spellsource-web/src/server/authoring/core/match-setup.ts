import {opponentDecks} from "../../../lib/opponent-decks";
import { z } from "zod";

const scenarioPlayer = z.object({
  heroClass: z.string().trim().min(1),
  heroCardId: z.string().trim().min(1).optional(),
  heroPowerCardId: z.string().trim().min(1).optional(),
  hp: z.number().int().positive(),
  maxHp: z.number().int().positive(),
  armor: z.number().int().optional(),
  mana: z.number().int().nonnegative(),
  maxMana: z.number().int().nonnegative(),
  handCardIds: z.array(z.string().trim().min(1)),
  deckCardIds: z.array(z.string().trim().min(1)),
  equipmentCardIds: z.array(z.string()).optional(),
  graveyardCardIds: z.array(z.string()).optional(),
  boardCardIds: z.array(z.string()).optional().describe("Starting minion IDs without stat overrides"),
  boardMinions: z.array(z.object({
    cardId: z.string(), attack: z.number().int().optional(), hp: z.number().int().optional(),
    attributes: z.record(z.string(), z.unknown()).optional(),
  }).strict()).optional(),
}).strict();

export const matchScenario = z.object({
  catalogueKey: z.string().regex(/^[a-z0-9_-]{1,64}$/).optional(),
  formatName: z.string().trim().min(1).max(100).optional(),
  player0: scenarioPlayer,
  player1: scenarioPlayer,
  seed: z.number().int().safe(),
}).strict().refine(s => Boolean(s.catalogueKey) === Boolean(s.formatName),
  "Specify catalogueKey and formatName together.").describe("Supply both players, seed, classes, HP, mana, opening hands and remaining decks. Use actual card IDs. Empty arrays mean deliberately empty zones.");

export const matchStart = z.object({
  opponentDecks:opponentDecks.optional(),
  mode: z.enum(["BOT", "HOTSEAT_STEERED", "ROGUE_ENCOUNTER"]),
  scenario: matchScenario.optional(),
  fromSnapshotId: z.string().trim().min(1).optional(),
}).superRefine((start, ctx) => {
  if (start.scenario?.catalogueKey && (start.fromSnapshotId || start.mode === "ROGUE_ENCOUNTER" ||
      (start.opponentDecks && (start.opponentDecks.mode !== "assigned" || start.opponentDecks.deck)))) {
    ctx.addIssue({code:"custom",path:["scenario"],message:"Use a fresh game with two explicit seats for a named catalogue."});
  }
  if (start.opponentDecks && (start.opponentDecks.mode !== "assigned" || start.opponentDecks.deck) && (start.fromSnapshotId || !start.scenario)) {
    ctx.addIssue({code:"custom",path:["opponentDecks"],message:"Configure decks on a fresh scenario. A saved position keeps its decks."});
  }
  if (!start.fromSnapshotId && start.mode !== "ROGUE_ENCOUNTER" && !start.scenario) {
    ctx.addIssue({ code: "custom", path: ["scenario"], message: "Specify both players and a seed before offering Play. Include heroClass, hp, maxHp, mana, maxMana, handCardIds and deckCardIds for each player." });
  }
});

export const gameSessionDescription = `Stage a playable position or prepare a match in chat. The designer presses Play to start. Read live-playtest-and-rebalance for a focused board and hand, or references/full-game.json for a regular opening. To demonstrate a single recorded action use build_spell_vfx.
For a finished arena set battlefield.artPath to the exact native PNG beside scenario. A generated layout can use battlefield.manifestPath. Optional tiles, billboards, luauPath and opposingView control each side. See spellsource-art/references/battlefield-layout.md.
For a fresh start_match use BOT or HOTSEAT_STEERED, scenario.seed and both players. Player 0 acts first. Set hp, maxHp, mana and maxMana for each seat. Use verified IDs. Include heroClass, plus heroCardId and heroPowerCardId for custom classes. Put the opening hand in handCardIds and the remaining draw pile in deckCardIds. Empty arrays create empty zones. Choose a random opponent before submitting. Supply catalogueKey and formatName only for a requested alternate library.
Omit opponentDecks for ordinary Play requests. Only for an explicit invitation set opponentDecks beside scenario using the skill’s assigned, collection or choice policy. A snapshot keeps its original opponent. Workshop provides the guest link.
For a saved encounter use ROGUE_ENCOUNTER. For a snapshot use fromSnapshotId and compatibilityMode. Omit scenario for either. For saved decks use start_constructed_bot_match. Inspect current state before a requested play_action or steer_match.`;
