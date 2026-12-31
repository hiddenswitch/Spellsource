/** @jest-environment node */
import {reviewFrames,reviewPrompt} from "../../lib/cast-review";
import {editEffectTexture,textureKey} from "../../server/authoring/effect-texture";
import castBoard from "../../lib/approved-actor-cast-battlefield.json";
import sharp from "sharp";

test("capture review keeps the selected frame and samples the same visible cast in time order",()=>{
  const frames = Array.from({length:10},(_,i)=>({url:"frame-"+i,ms:i*120,
    visible:i!==0,target:i<8?12:35,completed:i<8?0:1}));
  const selected = reviewFrames(frames,3);
  expect(selected.map(f=>f.ms)).toEqual([120,360,480,840]);
  expect(reviewPrompt(selected,"frost",true,70)).toContain("360 ms (target 12)");
  expect(reviewFrames(frames,4)).toHaveLength(3);
  expect(reviewFrames(frames.slice(0,1),0)).toEqual([frames[0]]);
});

test("editing the native missile sheet changes pixels and keeps bindings and unrelated card art",async()=>{
  const source = castBoard.gameState.entities.find(e=>e.cardId==="spell_review_arcane_missile" && e.location?.zone==="HAND")!;
  const previous = source.art!.particleHierarchyJson!;
  const entry = {cardKey:source.cardId!,asepriteBase64:"original-card-layers",cardDesc:{art:{particleHierarchyJson:previous}}};
  const spec = JSON.parse(previous);
  const texture = spec.inlineTextures[0];
  const key = textureKey(entry.cardKey,texture.name,texture.base64Png);
  const pixels = await sharp(Buffer.from(texture.base64Png,"base64")).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  pixels.data.set([230,76,50,255],0);
  const png = await sharp(pixels.data,{raw:pixels.info}).png().toBuffer();
  const edited = await editEffectTexture(entry,texture.name,key,png);
  const changed = JSON.parse(edited.hierarchy);
  const decoded = await sharp(Buffer.from(changed.inlineTextures[0].base64Png,"base64")).raw().toBuffer();
  expect(decoded.equals(pixels.data)).toBe(true);
  changed.inlineTextures[0].base64Png = texture.base64Png;
  expect(changed).toEqual(spec);
  expect(edited.previous).toBe(previous);
  expect(edited.entry.asepriteBase64).toBe(entry.asepriteBase64);
  await expect(editEffectTexture(edited.entry,texture.name,key,png)).rejects.toThrow("changed");
  await expect(editEffectTexture(entry,texture.name,key,await sharp(png).resize(10,10).png().toBuffer()))
    .rejects.toThrow("dimensions");
});

test("a custom turn preserves wounded allies, ordered enemies, receipts and private hand backs", async () => {
  const {battlefieldStudyInput,resolveBattlefieldStudy} = await import("../../server/authoring/core/battlefield-study");
  const {stageBattlefieldStudy} = await import("../../lib/battlefield-study");
  const p = {heroCardId:"test_hero",hp:21,mana:6,maxMana:8};
  const input = battlefieldStudyInput.parse({
    turn:15,
    player0:{...p,boardMinions:[{cardId:"unit", hp:2}],handCardIds:["unit"]},
    player1:{...p,boardMinions:[{cardId:"unit"},{cardId:"unit",attack:5}],handCount:9},
    targets:[{player:1,index:1,exit:"return"},{player:1,index:0,exit:"return"}],
  });
  const catalogue = new Map([["test_hero",{type:"HERO"}],["unit",{type:"MINION",baseHp:6,baseAttack:2,rarity:"EPIC"}],
    ["spell",{type:"SPELL",name:"Tug",baseManaCost:5}]]);
  const resolve = (args:typeof input) => resolveBattlefieldStudy(args,"spell",{},catalogue);
  const full = {...input.player0, deckCount: 3, deckCardIds:["unit","spell","unit"], knownDeckCardIds:["unit"],
    graveyardCardIds:["spell"],graveyardCount:1};
  const fixture = await resolve({...input,player0:full});
  for (const viewAs of ["caster","opponent"] as const) {
    const board = structuredClone(castBoard);
    stageBattlefieldStudy(board,{...fixture,viewAs});
    const rows = board.gameState.entities.filter(e => e.owner===0);
    const cards = rows.filter(e => e.location.zone==="DECK");
    expect(cards).toHaveLength(3);
    expect(cards.every(e => !e.cardId && !e.name && !e.art)).toBe(true);
    const faces = rows.filter(e => e.location.zone==="NONE" && e.id<=-1000000);
    expect(faces.map(e=>e.cardId)).toEqual(viewAs==="caster"?["spell","unit","unit"]:["unit"]);
    expect(faces.every(e=>e.location.index===-1 && !e.playable)).toBe(true);
    expect(rows.filter(e=>e.location.zone==="GRAVEYARD").map(e=>e.cardId)).toEqual(["spell"]);
  }
  await expect(resolve({...input,player0:{...full,deckCount:1}})).rejects.toThrow(/deckCount/);
  await expect(resolve({...input,player0:{...full,knownDeckCardIds:["spell","spell"]}})).rejects.toThrow(/each knownDeckCardIds/i);
  const setup = await resolve(input);
  const copy = JSON.parse(JSON.stringify(castBoard));
  const replay = stageBattlefieldStudy(copy,setup);
  expect(replay).toMatchObject({sourceId:9, multiTarget:true, graveyardTargetId:30});
  expect(copy.actions.all).toHaveLength(1);
  expect(copy.actions.all[0].targetKeyToActions.map((a:{target:number})=>a.target)).toEqual([31,30]);
  expect(copy.gameState.entities).toContainEqual(expect.objectContaining({id:20,hp:2,maxHp:6}));
  expect(copy.gameState.entities).toContainEqual(expect.objectContaining({id:31,attack:5}));
  expect(copy.gameState.entities).toContainEqual(expect.objectContaining({id:9,name:"Tug",manaCost:5}));
  expect(copy.gameState.entities).toContainEqual(expect.objectContaining({
    id:40, cardId:"unit", rarity:"EPIC", attack:2, baseAttack:2, hp:6, maxHp:6, baseHp:6,
  }));
  const backs = copy.gameState.entities.filter((e:{owner:number;location:{zone:string}})=>e.owner===1 && e.location.zone==="HAND");
  expect(backs).toHaveLength(9);
  expect(backs[0].cardId).toBe("");
  expect(backs[0].rarity).toBe("FREE");
  expect(replay.departingIds).toEqual([31,30]);
  const reverse = await resolve({...input,viewAs:"opponent",player1:{...input.player1,handCount:1,handCardIds:["unit"]}});
  const other = JSON.parse(JSON.stringify(castBoard));
  const alt = stageBattlefieldStudy(other,reverse);
  expect(other.localPlayerId).toBe(1);
  expect(other.gameState.isLocalPlayerTurn).toBe(false);
  expect(other.gameState.entities).toContainEqual(expect.objectContaining({id:60, owner:1, cardId:"unit", rarity:"EPIC", attack:2, hp:6}));
  expect(alt.departingIds).toEqual([31,30]);
  expect(alt.graveyardTargetId).toBeUndefined();
  expect(copy.localPlayerId).toBe(0);
  await expect(resolve({...input,player1:{...input.player1,handCardIds:["unit"]}})).rejects.toThrow(/handCount/);
  expect(copy.gameState.entities.some((e:{id:number})=>e.id===17)).toBe(false);
  expect(castBoard.gameState.turnNumber).toBe(1);
  await expect(resolve({...input,targets:[{player:1,index:2}]})).rejects.toThrow(/present/);
  await expect(resolve({...input,targets:[input.targets[0],input.targets[0]]})).rejects.toThrow(/once/);
  expect((await resolve({...input,targets:[{player:0,index:-1}]})).targetIds).toEqual([2]);
  expect(stageBattlefieldStudy(copy,await resolve({...input,targets:[]})).untargeted).toBe(true);
});

test("the acting unit, power and resolved recipients are independent of the viewer", async () => {
  const {battlefieldStudyInput, resolveBattlefieldStudy} = await import("../../server/authoring/core/battlefield-study");
  const {stageBattlefieldStudy} = await import("../../lib/battlefield-study");
  const seat = {heroCardId:"hero", hp:20, mana:6, maxMana:6, boardMinions:[{cardId:"unit"}]};
  const turn = battlefieldStudyInput.parse({
    turn:11, action:"attack", attackerIndex:0, viewAs:"opponent",
    player0:{...seat, handCardIds:[]}, player1:{...seat, handCount:0}, targets:[{player:1, index:0}],
  });
  const cards = new Map([["hero",{type:"HERO",heroPower:"power"}],["power",{type:"HERO_POWER"}],
    ["unit",{type:"MINION",baseHp:6,baseAttack:3}]]);
  const resolve = (s:typeof turn, source = "unit") => resolveBattlefieldStudy(s,source,{},cards);
  const attack = await resolve(turn);
  const board = structuredClone(castBoard);
  expect(stageBattlefieldStudy(board, attack)).toMatchObject({sourceId:20, requiresTarget:true});
  expect(board.localPlayerId).toBe(1);
  expect(board.gameState.entities.some(e=>e.id===9)).toBe(false);
  expect(board.actions.all).toHaveLength(1);
  expect(board.actions.all[0]).toMatchObject({actionType:"PHYSICAL_ATTACK",sourceId:20,targetKeyToActions:[{target:30}]});
  await expect(resolve({...turn,attackerIndex:1})).rejects.toThrow(/attacker/);
  await expect(resolve({...turn,requiresTarget:false})).rejects.toThrow(/attacker/);
  await expect(resolve({...turn,targets:[{player:0,index:0}]})).rejects.toThrow(/attacker/);
  const power = await resolve({...turn,action:"hero_power",attackerIndex:undefined,requiresTarget:false},"power");
  const other = structuredClone(castBoard);
  expect(stageBattlefieldStudy(other,power)).toMatchObject({sourceId:3,requiresTarget:false});
  expect(other.actions.all[0]).toMatchObject({actionType:"HERO_POWER",sourceId:3,targetKeyToActions:[{target:30}]});
  expect(other.gameState.entities.find(e=>e.id===3)?.art?.particleHierarchyJson).toBeTruthy();
});

test("takeEpoch isolates returned unit IDs across consecutive POV switches without shifting attack or hero IDs", async () => {
  const {battlefieldStudyInput, resolveBattlefieldStudy} = await import("../../server/authoring/core/battlefield-study");
  const {stageBattlefieldStudy} = await import("../../lib/battlefield-study");
  const seat = {heroCardId:"hero", hp:20, mana:6, maxMana:6, boardMinions:[{cardId:"unit"}, {cardId:"unit"}]};
  const cards = new Map([["hero",{type:"HERO",heroPower:"power"}],["power",{type:"HERO_POWER"}],
    ["unit",{type:"MINION",baseHp:6,baseAttack:3}],["spell_web_wrap",{type:"SPELL",name:"Web Wrap",baseManaCost:5}]]);
  const spellStudy = await resolveBattlefieldStudy(battlefieldStudyInput.parse({
    turn:13, viewAs:"caster",
    player0:{...seat, handCardIds:["unit"]},
    player1:{...seat, handCount:9},
    targets:[{player:1, index:0, exit:"return"}, {player:1, index:1, exit:"return"}],
  }), "spell_web_wrap", {}, cards);

  const take1Board = structuredClone(castBoard);
  const take1 = stageBattlefieldStudy(take1Board, spellStudy, { takeEpoch: 1 });
  const take2Board = structuredClone(castBoard);
  const take2 = stageBattlefieldStudy(take2Board, { ...spellStudy, viewAs: "opponent" }, { takeEpoch: 2 });

  expect(take1.sourceId).toBe(9);
  expect(take2.sourceId).toBe(9);
  expect(take1.departingIds).toEqual([2030, 2031]);
  expect(take1.graveyardTargetId).toBe(2031);
  expect(take1Board.actions.all[0].targetKeyToActions.map((t: {target: number}) => t.target)).toEqual([2030, 2031]);
  expect(take2.departingIds).toEqual([3030, 3031]);
  expect(take2.graveyardTargetId).toBe(3031);
  expect(take2Board.actions.all[0].targetKeyToActions.map((t: {target: number}) => t.target)).toEqual([3030, 3031]);

  // Attack studies preserve canonical 20..39 IDs for stageResolvedCombat slot checks
  const attackStudy = await resolveBattlefieldStudy(battlefieldStudyInput.parse({
    turn:11, action:"attack", attackerIndex:0,
    player0:{...seat, handCardIds:[]}, player1:{...seat, handCount:0}, targets:[{player:1, index:0}],
  }), "unit", {}, cards);
  const attackBoard = structuredClone(castBoard);
  const stagedAttack = stageBattlefieldStudy(attackBoard, attackStudy, { takeEpoch: 5 });
  expect(stagedAttack.sourceId).toBe(20);
  expect(attackBoard.actions.all[0].targetKeyToActions[0].target).toBe(30);
});

(process.env.SS_LUAU_CLI_PATH ? test : test.skip)("the native Luau compiler checks both seats and rejects malformed or unbounded gestures", async () => {
  const {compilePreviewInputs} = await import("../../server/authoring/luau-vfx-compiler");
  const script = `return function(ctx)
    assert(ctx.action == "attack" and ctx.targeted and ctx.recipients == 1)
    return {"source", if ctx.pov == "friend" then 180 else 360, "submit", "target", "submit"}
  end`;
  const inputs = await compilePreviewInputs(script, "attack", true, 1);
  expect(inputs.friend[1]).toBe(180);
  expect(inputs.opponent[1]).toBe(360);
  expect(inputs.coverage?.missed).toEqual([]);
  const cancel = ["source", "submit", "cancel", "source", "submit", "target", "submit"];
  expect((await compilePreviewInputs('return function() return {"'+cancel.join('","')+'"} end',"spell",true,1)).friend).toEqual(cancel);
  for (const program of [
    'return {"target","submit"}', 'return {"source","submit"}', 'while true do end',
    'return {"source",3000,2500,"submit","target","submit"}',
    'return {"source","submit","target","submit", [30]="submit"}',
    'return {"source","submit","target","submit","submit"}',
    'if ctx.pov=="opponent" then error("bad seat") end return {"source","submit","target","submit"}',
  ]) {
    await expect(compilePreviewInputs("return function(ctx) "+program+" end","spell",true,1)).rejects.toThrow();
  }
});
