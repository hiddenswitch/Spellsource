/** @jest-environment node */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gameSessionDescription } from "../../server/authoring/core/match-setup";
import { manageGameSessionInputSchema } from "../../server/authoring/core/tool-core";

const readGuide = (name: string) => readFileSync(resolve(__dirname, "../../../skills/live-playtest-and-rebalance", name), "utf8");
const examples = (name: string) => [...readGuide(name).matchAll(/```json\n([\s\S]+?)\n```/g)].map(m => JSON.parse(m[1]));

it("stages the focused test in the linked skill with the spell, resources and legal target", () => {
  expect(gameSessionDescription).toContain("live-playtest-and-rebalance");
  const [sample] = examples("SKILL.md");
  const setup = manageGameSessionInputSchema.parse(sample);
  expect(setup).toMatchObject({
    operation: "start_match",
    mode: "HOTSEAT_STEERED",
    scenario: {
      player0: { handCardIds: ["spell_bang"], mana: 2, maxMana: 2, deckCardIds: ["minion_doodles"] },
      player1: { boardCardIds: ["minion_moon_fox"] },
    },
  });
  expect(setup.opponentDecks).toBeUndefined();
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

it("reserves invitation setup for explicit requests and preserves a snapshot's opponent",()=>{
  const snapshot = {operation:"start_match",mode:"BOT",fromSnapshotId:"saved"};
  expect(manageGameSessionInputSchema.parse(snapshot).opponentDecks).toBeUndefined();
  expect(manageGameSessionInputSchema.parse({...snapshot,opponentDecks:{mode:"assigned"}}).opponentDecks)
    .toEqual({mode:"assigned"});
  expect(gameSessionDescription).toContain("Omit opponentDecks for ordinary Play requests");
  expect(readGuide("SKILL.md")).not.toContain("then Invite opponent");
});

it("only the explicitly invited playtest reserves an opponent, without starting a match",async()=>{
  const {createAuthoringAgentTools}=await import("../../server/authoring/tools");
  const offers=await import("../../server/authoring/opponent-decks");
  const offer=jest.spyOn(offers,"offerDecks").mockResolvedValue("ef7488d0-5543-4cf3-bb5c-341c9f98dbc6");
  const gqlClient={startAuthoringMatch:jest.fn()};
  try {
    const tools=createAuthoringAgentTools({
      getHeadState:async()=>({headRevisionId:"rev"}),projectId:"project",userSub:"host",gqlClient,
    } as unknown as Parameters<typeof createAuthoringAgentTools>[0]);
    const execute=tools.manage_game_session.execute as (input:unknown,options:object)=>Promise<{matchSetup:{invitation?:string}}>;
    const setup=JSON.parse(readGuide("references/full-game.json"));
    expect((await execute(setup,{})).matchSetup.invitation).toBeUndefined();
    expect(offer).not.toHaveBeenCalled();
    const opponentDecks={mode:"collection"};
    expect((await execute({...setup,opponentDecks},{})).matchSetup.invitation).toBe("ef7488d0-5543-4cf3-bb5c-341c9f98dbc6");
    expect(offer).toHaveBeenCalledWith(gqlClient,"host",offers.preparedSession("project"),opponentDecks);
    expect(gqlClient.startAuthoringMatch).not.toHaveBeenCalled();
  } finally { offer.mockRestore(); }
});
