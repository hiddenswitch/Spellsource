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

export const gameSessionDescription = `Prepare a Play button in chat. The match starts when the designer presses Play. For a full game read live-playtest-and-rebalance/references/full-game.json.
Use operation start_match with mode BOT (AI opponent) or HOTSEAT_STEERED (control both players). Supply scenario.seed and both players. Player 0 acts first. Set current and maximum HP and mana. Use verified project or catalogue IDs. For a custom class copy its committed heroClass UUID, CLASS.hero into heroCardId and HERO.heroPower into heroPowerCardId.
Only on explicit request for an alternate catalogue, look up IDs with inspect_project_and_catalogue using catalogueKey and formatName, then pass the same pair inside scenario. Use the requested format for both players. Omit both fields by default.
Choose the opponent now, even for a random matchup. For each 30-card list put four opening cards in handCardIds and the other 26 in deckCardIds. Repeat IDs for copies. Empty arrays create empty zones. The seed controls game randomness and supplies no cards.
Omit opponentDecks for ordinary Play requests. Only if asked to invite another person, set opponentDecks on start_match outside scenario. This creates the guest URL in chat alongside Play. Select the policy yourself. Use {"mode":"assigned"} to invite someone into the exact prepared seat, including snapshots. For a fresh game use {"mode":"collection"} for the recipient’s playable decks (guests get starters), {"mode":"assigned","deck":{"deckId":"saved-id"}} to assign one, or {"mode":"choice","decks":[{"deckId":"first-id"},{"deckId":"second-id"}]} for a shortlist. Use real IDs from the host’s Collection. Saved decks are shuffled and dealt four cards. Each deck may instead be an explicit draft with name, heroClass, optional heroCardId and heroPowerCardId, handCardIds and deckCardIds. Such lists preserve order and may include unpublished project cards. Choices apply to fresh scenarios only. A saved position always uses its existing deck.
This small board test lets player 0 cast Bang! on Moon Fox.
{"operation":"start_match","mode":"HOTSEAT_STEERED","playLabel":"Test Bang! against Moon Fox","scenario":{"seed":42,"player0":{"heroClass":"COPPER","hp":30,"maxHp":30,"mana":2,"maxMana":2,"handCardIds":["spell_bang"],"deckCardIds":["minion_doodles"]},"player1":{"heroClass":"PEACH","hp":30,"maxHp":30,"mana":1,"maxMana":1,"handCardIds":[],"deckCardIds":["spell_fire_ring"],"boardCardIds":["minion_moon_fox"]}}}
To replay a snapshot use start_match with mode, fromSnapshotId and compatibilityMode instead of scenario. For saved decks use start_constructed_bot_match with deckId and botDeckId. Other operations include inspect_state, play_action, steer_match, save_snapshot, list_snapshots, touch_live_game and submit_rogue_treasure.`;
