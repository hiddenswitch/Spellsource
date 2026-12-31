import React, { act } from "react";
import { createRoot } from "react-dom/client";
import MatchReply, { MatchPlayerProvider, type MatchSetup } from "../../components/authoring/MatchReply";

jest.mock("../../components/webgl/SpellsourceWebGLCanvas", () => ({
  BattlefieldAuthoring: (props: { liveCards?: unknown; playerKey?: string; accessToken?: string; serverGameMessage?: {id: string; localPlayerId?: number}; recordedCast?: unknown }) =>
    <canvas data-live-art={Boolean(props.liveCards)} aria-label={props.playerKey} data-authenticated={props.accessToken === "token"} data-replay={props.serverGameMessage?.id}
      data-pov={props.serverGameMessage?.localPlayerId} data-recording={JSON.stringify(props.recordedCast)} />,
}));

beforeAll(() => { Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true}); });

const setups: Array<[MatchSetup, string, string]> = [
  [{ projectId: "project", expectedBaseRevisionId: "revision", mode: "BOT" }, "/api/authoring/projects", "start_match"],
  [{ kind: "shared-snapshot", token: "link" }, "/api/authoring/share-play", "play_snapshot"],
  [{ kind: "shared-card", projectId: "project", cardKey: "card" }, "/api/authoring/share-play", "start_shared_match"],
  [{ kind: "constructed", deckId: "deck" }, "/api/authoring/projects", "start_constructed_bot_match"],
];

test.each(setups)("visiting a saved %j reply starts one authenticated battlefield only on Play", async (setup, api, operation) => {
  const previousFetch = global.fetch;
  const success = { ok: true, json: async () => ({ resumeToken:"solo-seat", webglAccessToken: "token", session: { playerKey: "seat" } }) };
  const fetcher = jest.fn().mockResolvedValue(success);
  global.fetch = fetcher;
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MatchPlayerProvider projectId="project"><MatchReply setup={setup} /></MatchPlayerProvider>));
    expect(fetcher).not.toHaveBeenCalled();
    const play = container.querySelector("button")!;
    await act(async () => { play.click(); play.click(); });
    expect(container.querySelector("canvas")?.dataset.liveArt).toBe(String(operation === "start_match"));
    expect(container.querySelector('select, [aria-label="Opponent invitation"]')).toBeNull();
    expect(container.textContent).not.toContain("Invite opponent");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe(api);
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ ...setup, operation, webgl: true });
    expect(container.querySelector('canvas[aria-label="seat"][data-authenticated="true"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    global.fetch = previousFetch;
  }
});

test("restored match inspection renders one turn summary and each distinct setup retains a Play button", async () => {
  const { default: MultimediaCard } = await import("../../components/authoring/AuthoringMultimediaCard");
  const container = document.createElement("div");
  const root = createRoot(container);
  const start = {
    kind: "data-liveSession", operation: "start_match", session: { projectId: "p", activeRevisionId: "revision", mode: "BOT" },
    matchState: { turnNumber: 2 }, media: [{ kind: "board_diagram", mimeType: "image/png", label: "Match State Turn 2", base64Data: "AA==" }],
  };
  try {
    await act(async () => root.render(<>
      <MultimediaCard toolName="manage_game_session" toolCallId="with-hand" result={start}
        args={{ playLabel: "Test Index Spark", scenario: { player0: { handCardIds: ["spell"] } } }} />
      <MultimediaCard toolName="manage_game_session" toolCallId="with-decks" result={start}
        args={{ scenario: { player0: { handCardIds: ["spell"], deckCardIds: ["spell"] } } }} />
      <MultimediaCard toolName="manage_game_session" toolCallId="inspect" result={{
        kind: "data-liveSession", operation: "inspect_state",
        matchState: { turnNumber: 2, gameState: { isLocalPlayerTurn: true } }, media: start.media,
      }} />
    </>));
    expect([...container.querySelectorAll("button")].map(b => b.textContent?.trim())).toEqual(["Test Index Spark", "Play the Spell deck"]);
    expect(container.querySelector("p")?.textContent).toBe("Turn 2 (Your turn)");
    expect(container.querySelector("img, canvas, [data-testid=multimedia-tool-card-manage_game_session]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

test("refresh resumes only the existing reply and Restart explicitly replaces its seat", async () => {
  const previousFetch = global.fetch;
  const fetcher = jest.fn(async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    const next = body.previousResumeToken ? "two" : "one";
    return { ok: true, json: async () => ({ session: { playerKey: next }, webglAccessToken: "token", resumeToken: next }) };
  });
  global.fetch = fetcher as unknown as typeof fetch;
  const node = document.createElement("div");
  const setup = setups[0][0];
  let root = createRoot(node);
  try {
    await act(async () => root.render(<MatchReply setup={setup} replyId="original" />));
    await act(async () => node.querySelector("button")!.click());
    await act(async () => root.unmount());
    root = createRoot(node);
    await act(async () => root.render(<MatchReply setup={setup} replyId="other" />));
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<MatchReply setup={setup} replyId="original" />));
    expect(JSON.parse(String(fetcher.mock.calls[1][1].body))).toEqual({operation:"resume_match",resumeToken:"one"});
    expect(node.querySelector('canvas[aria-label="one"]')).not.toBeNull();
    await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="Restart match"]')!.click());
    expect(JSON.parse(String(fetcher.mock.calls[2][1].body))).toMatchObject({operation:"start_match",previousResumeToken:"one"});
    expect(node.querySelector('canvas[aria-label="two"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
    global.fetch = previousFetch;
  }
});

test("two saved match replies move the same canvas and reload only the selected game", async () => {
  localStorage.clear();
  const previous = global.fetch;
  const calls: {operation: string; resumeToken?: string; projectId?: string}[] = [];
  global.fetch = jest.fn(async (_url, options) => {
    const request = JSON.parse(String(options?.body));
    calls.push(request);
    const seat = request.resumeToken ?? request.projectId;
    return {ok:true, json:async()=>({session:{playerKey:seat},webglAccessToken:"token",resumeToken:seat})};
  }) as unknown as typeof fetch;
  const node = document.createElement("div");
  let root = createRoot(node);
  const replies = <React.StrictMode><MatchPlayerProvider scope="room">
    {["one","two"].map(id=><MatchReply key={id} setup={{projectId:id,expectedBaseRevisionId:"r",mode:"BOT"}} replyId={id} label={id}/>)}
  </MatchPlayerProvider></React.StrictMode>;
  try {
    await act(async()=>root.render(replies));
    const click = async (text:string) => {
      const button = [...node.querySelectorAll("button")].find(el=>el.textContent?.trim() === text)!;
      await act(async()=>button.click());
    };
    await click("one");
    const canvas = node.querySelector("canvas");
    await click("two");
    expect(node.querySelectorAll("canvas")).toHaveLength(1);
    expect(node.querySelector("canvas")).toBe(canvas);
    expect(canvas?.closest('[aria-label="Playtest"]')).toBe(node.querySelectorAll('[aria-label="Playtest"]')[1]);
    await click("one");
    expect(node.querySelector("canvas")).toBe(canvas);
    expect(canvas?.getAttribute("aria-label")).toBe("one");
    expect(calls.map(r=>r.operation)).toEqual(["start_match","start_match","resume_match"]);
    await act(async()=>root.unmount());
    root = createRoot(node);
    await act(async()=>root.render(replies));
    expect(calls.slice(3)).toEqual([{operation:"resume_match",resumeToken:"one",threadId:"room",toolCallId:"one",projectId:"one"}]);
    expect(node.querySelectorAll("canvas")).toHaveLength(1);
    expect(node.querySelector("canvas")?.getAttribute("aria-label")).toBe("one");
  } finally {
    await act(async()=>root.unmount());
    localStorage.clear();
    global.fetch = previous;
  }
});


test("recorded setups switch the same player without creating remote seats", async () => {
  const previous = global.fetch;
  const fetcher = jest.fn();
  global.fetch = fetcher;
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MatchPlayerProvider resolveReplay={setup =>
      ({id: setup.kind === "shared-card" ? setup.cardKey : ""})}>
      <MatchReply replyId="replay-a" setup={{kind:"shared-card", projectId:null, cardKey:"a"}} />
      <MatchReply replyId="replay-b" setup={{kind:"shared-card", projectId:null, cardKey:"b"}} />
    </MatchPlayerProvider>));
    const [first, second] = container.querySelectorAll<HTMLButtonElement>("button");
    await act(async () => first.click());
    const canvas = container.querySelector("canvas");
    expect(canvas?.dataset.replay).toBe("a");
    await act(async () => second.click());
    expect(container.querySelector("canvas")).toBe(canvas);
    expect(canvas?.dataset.replay).toBe("b");
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    global.fetch = previous;
  }
});

test("match height grip stretches a 700px Workshop chat match to 776px and 920px and resets cleanly", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <MatchPlayerProvider resolveReplay={() => ({ id: "ten-card-hand" })}>
        <MatchReply replyId="tall-hand" setup={{ kind: "shared-card", projectId: null, cardKey: "spell_index_spark" }} />
      </MatchPlayerProvider>
    ));
    await act(async () => container.querySelector("button")!.click());
    const grip = container.querySelector<HTMLButtonElement>('[aria-label="Resize match height"]')!;
    expect(grip).not.toBeNull();
    const playtest = container.querySelector('[aria-label="Playtest"]')!;
    const slot = playtest.firstElementChild as HTMLDivElement;

    let currentHeight = 648;
    slot.getBoundingClientRect = () => ({
      x: 0, y: 0, left: 0, top: 0, right: 700, bottom: currentHeight,
      width: 700, height: currentHeight, toJSON: () => ({}),
    });

    // Keyboard ArrowDown (+128px in 8 presses -> 700 / 776)
    for (let i = 0; i < 8; i++) {
      await act(async () => {
        grip.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      currentHeight += 16;
    }
    expect(slot.style.getPropertyValue("--battlefield-aspect")).toBe("700 / 776");
    expect(slot.dataset.resizedMatch).toBe("");

    // Stretch tall further to 700 / 920 (9 more ArrowDown presses -> 776 + 144 = 920)
    for (let i = 0; i < 9; i++) {
      await act(async () => {
        grip.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      currentHeight += 16;
    }
    expect(slot.style.getPropertyValue("--battlefield-aspect")).toBe("700 / 920");

    // Enter resets aspect ratio and removes resizedMatch marker
    await act(async () => {
      grip.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(slot.style.getPropertyValue("--battlefield-aspect")).toBe("");
    expect(slot.dataset.resizedMatch).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
  }
});


test("an explicit invitation shows the guest link before Play and starts only the selected game",async()=>{
  const original=global.fetch;
  const calls: unknown[] = [];
  global.fetch=jest.fn(async(_url:string,options:RequestInit)=>{
    const body=JSON.parse(String(options.body));
    calls.push(body);
    const receipt=body.opponentLobby?"next":"initial";
    return {ok:true,json:async()=>body.operation==="start_match"?
      {session:{playerKey:receipt},resumeToken:receipt,webglAccessToken:"token"}:
      body.operation==="invitation_link"?{token:"invite"}:{ready:true}};
  }) as unknown as typeof fetch;
  const node=document.createElement("div");
  const root=createRoot(node);
  jest.useFakeTimers();
  try {
    await act(async()=>root.render(<MatchReply replyId="choices" setup={{projectId:"p",expectedBaseRevisionId:"r",
      mode:"BOT",scenario:{},invitation:"pending"}}/>));
    expect(calls).toEqual([{operation:"invitation_link",projectId:"p",lobbyId:"pending"}]);
    expect(node.querySelector("input")?.value).toBe(location.origin + "/game#opponent=invite");
    expect(node.querySelector("select")).toBeNull();
    await act(async()=>node.querySelector("button")!.click());
    expect(calls[1]).toMatchObject({operation:"opponent_ready",lobbyId:"pending"});
    expect(calls[2]).toMatchObject({operation:"start_match",opponentLobby:"pending"});
    expect(calls[3]).toMatchObject({operation:"invite_opponent",lobbyId:"pending",resumeToken:"next"});
    expect(calls).toHaveLength(4);
    expect(node.querySelector('canvas[aria-label="next"]')).not.toBeNull();
  } finally {
    await act(async()=>root.unmount());
    jest.useRealTimers();
    sessionStorage.clear();
    localStorage.clear();
    global.fetch=original;
  }
});

test("a restored attack reuses one player and resets to the chosen seat in manual and automatic mode", async () => {
  const {default: MultimediaCard} = await import("../../components/authoring/AuthoringMultimediaCard");
  const container = document.createElement("div");
  const root = createRoot(container);
  const source = {name:"Sentinel", cardId:"guard", cardType:"MINION", attack:2, hp:4};
  const other = {...source, cardId:"fighter", name:"Fighter"};
  const seat = {hero:{...source, cardType:"HERO"}, mana:5, maxMana:6, hp:22, maxHp:30,
    graveyardCount:0, deckCount:14};
  const inputs = {friend:["source",150,"submit","target","submit"], opponent:["source",480,"submit","target","submit"]};
  const study = {version:1, action:"attack", attackerIndex:0, source, turn:11, requiresTarget:true, inputs,
    players:[{...seat,units:[source]},{...seat,units:[other]}], hand:[],handCount:0,targetIds:[30]};
  const result = {kind:"data-vfxPreview",cardKey:"guard",previewOnly:true,battlefieldStudy:study};
  const previousFetch = global.fetch;
  const seatEvents = (localPlayerId: number) => {
    const actors = [source,other].map((unit, owner) => ({
      ...unit, id: 11 + owner, owner, location: {zone:"BATTLEFIELD", index:0}, entityType:"MINION",
    }));
    const update = {messageType:"ON_UPDATE", localPlayerId, gameState:{entities:actors}};
    const event = {eventType:"PHYSICAL_ATTACK",source:actors[0],target:actors[1],value:2};
    return {initial:update,frames:[{messageType:"ON_GAME_EVENT", localPlayerId, event}, update]};
  };
  const fetcher = jest.fn().mockResolvedValue({ok:true,json:async () => ({
    version:1,sourceId:11,targetId:12,friend:seatEvents(0),opponent:seatEvents(1),
  })});
  global.fetch = fetcher;
  const take = () => JSON.parse(container.querySelector("canvas")!.dataset.recording!);
  try {
    await act(async () => root.render(<MatchPlayerProvider scope="motion" projectId="workshop">
      <MultimediaCard toolName="build_spell_vfx" toolCallId="strike" result={result} args={{previewOnly:true}}
        restoredToolIds={new Set(["strike"])}/>
    </MatchPlayerProvider>));
    expect(container.textContent).toContain("Play Sentinel attacking");
    await act(async () => container.querySelector("button")!.click());
    const toggle = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const pov = container.querySelector<HTMLSelectElement>('select[aria-label="POV"]')!;
    expect(toggle.checked).toBe(true);
    expect(take()).toMatchObject({sourceId:20,autoPlay:true,inputs:inputs.friend,
      combat:{sourceId:20,targetId:30}});
    expect(take().combat.messages[0].event).toMatchObject({eventType:"PHYSICAL_ATTACK",source:{id:20},target:{id:30}});
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({
      operation:"preview_combat",projectId:"workshop",scenario:{
        attackerIndex:0, target:{player:1,index:0}, player0:{boardMinions:[{cardId:"guard"}]},
      },
    });
    await act(async () => toggle.click());
    expect(take().autoPlay).toBe(false);
    expect(container.textContent).toContain("Sentinel");
    expect(container.textContent).toContain("Fighter");
    await act(async () => {pov.value="opponent";pov.dispatchEvent(new Event("change",{bubbles:true}));});
    expect(container.querySelectorAll("canvas")).toHaveLength(1);
    expect(container.querySelector("canvas")!.dataset.pov).toBe("1");
    expect(take()).toMatchObject({sourceId:20,autoPlay:false,inputs:inputs.opponent});
    await act(async () => toggle.click());
    expect(take()).toMatchObject({autoPlay:true,inputs:inputs.opponent});
    expect(take().combat.messages[0].localPlayerId).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally { global.fetch = previousFetch; await act(async () => root.unmount()); }
});
