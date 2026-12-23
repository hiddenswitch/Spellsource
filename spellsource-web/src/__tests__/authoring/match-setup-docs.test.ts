/** @jest-environment node */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gameSessionDescription } from "../../server/authoring/core/match-setup";
import { manageGameSessionInputSchema } from "../../server/authoring/core/tool-core";

const readGuide = (name: string) => readFileSync(resolve(__dirname, "../../../skills/live-playtest-and-rebalance", name), "utf8");
const examples = (name: string) => [...readGuide(name).matchAll(/```json\n([\s\S]+?)\n```/g)].map(m => JSON.parse(m[1]));

it("shows the same playable board test in the tool and playtest guide", () => {
  const sample = JSON.parse(gameSessionDescription.split("\n").find(line => line.startsWith("{"))!);
  expect(examples("SKILL.md")).toEqual([sample]);
  expect(manageGameSessionInputSchema.parse(sample).scenario?.player1.boardCardIds).toEqual(["minion_moon_fox"]);
});

it("provides two complete premade lists, with opening cards removed from each draw pile", () => {
  const full = manageGameSessionInputSchema.parse(JSON.parse(readGuide("references/full-game.json")));
  for (const player of [full.scenario!.player0, full.scenario!.player1]) {
    expect(player.handCardIds).toHaveLength(4);
    expect(player.deckCardIds).toHaveLength(26);
    expect(player.heroCardId).toBeTruthy();
    expect(player.heroPowerCardId).toBeTruthy();
  }
});

it("uses supported operations for inspecting, saving, restoring and steering", () => {
  const calls = examples("references/snapshot-tiers-and-steering.md");
  expect(calls.map(input => manageGameSessionInputSchema.parse(input).operation)).toEqual([
    "inspect_state", "save_snapshot", "start_match", "steer_match", "steer_match",
  ]);
});

it("keeps the three invitation policies on fresh, fully specified setups",()=>{
  const setup=JSON.parse(readGuide("references/full-game.json"));
  const draft={name:"Draft",heroClass:"RED",handCardIds:["minion_moon_fox"],deckCardIds:[]};
  for(const opponentDecks of [{mode:"assigned"},{mode:"assigned",deck:draft},{mode:"collection"},
    {mode:"choice",decks:[draft,{deckId:"saved"}]}]) {
    expect(manageGameSessionInputSchema.parse({...setup,opponentDecks}).opponentDecks).toEqual(opponentDecks);
  }
  for(const opponentDecks of [{mode:"choice",decks:[draft]},{mode:"collection",decks:[draft]}]) {
    expect(manageGameSessionInputSchema.safeParse({...setup,opponentDecks}).success).toBe(false);
  }
  expect(manageGameSessionInputSchema.safeParse({...setup,fromSnapshotId:"saved",opponentDecks:{mode:"collection"}}).success).toBe(false);
});
