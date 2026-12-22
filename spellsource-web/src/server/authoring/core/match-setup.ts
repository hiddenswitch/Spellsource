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
  player0: scenarioPlayer,
  player1: scenarioPlayer,
  seed: z.number().int().safe(),
}).strict().describe("Supply both players, seed, classes, HP, mana, opening hands and remaining decks. Use actual card IDs. Empty arrays mean deliberately empty zones.");

export const matchStart = z.object({
  mode: z.enum(["BOT", "HOTSEAT_STEERED", "ROGUE_ENCOUNTER"]),
  scenario: matchScenario.optional(),
  fromSnapshotId: z.string().trim().min(1).optional(),
}).superRefine((start, ctx) => {
  if (!start.fromSnapshotId && start.mode !== "ROGUE_ENCOUNTER" && !start.scenario) {
    ctx.addIssue({ code: "custom", path: ["scenario"], message: "Specify both players and a seed before offering Play. Include heroClass, hp, maxHp, mana, maxMana, handCardIds and deckCardIds for each player." });
  }
});
