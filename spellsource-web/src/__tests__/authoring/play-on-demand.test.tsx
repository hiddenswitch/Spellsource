import React, { act } from "react";
import { createRoot } from "react-dom/client";
import MatchReply, { MatchPlayerProvider, type MatchSetup } from "../../components/authoring/MatchReply";
import {CurrentCards} from "../../components/authoring/DeckReply";
import type {CardsMap} from "../../lib/authoring-types";

jest.mock("next-auth/react", () => ({
  getSession: jest.fn(async () => ({
    token: { sub: "tester", accessToken: "kc-jwt-token" },
  })),
  signIn: jest.fn(async () => ({ ok: true })),
}));

jest.mock("../../components/webgl/SpellsourceWebGLCanvas", () => ({
  BattlefieldAuthoring: (props: {
    liveCards?: CardsMap;
    battlefield?: {base64Png: string};
    playerKey?: string;
    accessToken?: string;
    serverGameMessage?: { id: string; localPlayerId?: number };
    recordedCast?: unknown;
  }) => (
    <canvas
      data-live-art={Boolean(props.liveCards)}
      data-hen={props.liveCards?.minion_farm_hen?.cardDesc.art?.cardLayoutJson}
      data-board={props.battlefield?.base64Png}
      aria-label={props.playerKey}
      data-authenticated={props.accessToken === "token"}
      data-replay={props.serverGameMessage?.id}
      data-pov={props.serverGameMessage?.localPlayerId}
      data-recording={JSON.stringify(props.recordedCast)}
    />
  ),
}));

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

function parseGraphQLActionCall(options?: RequestInit): {
  operationName: string;
  operation: string;
  payload: Record<string, unknown>;
} {
  const gql = JSON.parse(String(options?.body ?? "{}"));
  const payload = JSON.parse(String(gql.variables?.payloadJson ?? "{}"));
  return {
    operationName: String(gql.operationName ?? ""),
    operation: String(gql.variables?.operation ?? ""),
    payload,
  };
}

function makeGraphQLActionResponse(
  operationName: string,
  result: Record<string, unknown>,
  status = 200
) {
  const field =
    operationName === "MutateAuthoringSharePlay"
      ? "mutateAuthoringSharePlay"
      : "mutateAuthoringProjectAction";
  const body = JSON.stringify({
    data: {
      [field]: JSON.stringify({ status, ...result }),
    },
  });
  return {
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    text: async () => body,
    json: async () => JSON.parse(body),
  };
}

const setups: Array<[MatchSetup, string, string]> = [
  [
    {projectId:"project",expectedBaseRevisionId:"revision",mode:"BOT",
      battlefield:{version:1, width:512,height:288,base64Png:"custom-board",regions:[]}},
    "MutateAuthoringProjectAction",
    "start_match",
  ],
  [
    { projectId: "project", expectedBaseRevisionId: "revision", mode: "BOT" },
    "MutateAuthoringProjectAction",
    "start_match",
  ],
  [{ kind: "shared-snapshot", token: "link" }, "MutateAuthoringSharePlay", "play_snapshot"],
  [
    { kind: "shared-card", projectId: "project", cardKey: "card" },
    "MutateAuthoringSharePlay",
    "start_shared_match",
  ],
  [
    { kind: "constructed", deckId: "deck" },
    "MutateAuthoringProjectAction",
    "start_constructed_bot_match",
  ],
];

test.each(setups)(
  "visiting a saved %j reply starts one authenticated battlefield only on Play",
  async (setup, gqlOpName, operation) => {
    const previousFetch = global.fetch;
    const fetcher = jest.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
      const parsed = parseGraphQLActionCall(options);
      return makeGraphQLActionResponse(parsed.operationName, {
        resumeToken: "solo-seat",
        webglAccessToken: "token",
        session: { playerKey: "seat" },
      });
    });
    global.fetch = fetcher as unknown as typeof fetch;
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <MatchPlayerProvider projectId="project">
            <MatchReply setup={setup} />
          </MatchPlayerProvider>
        )
      );
      expect(fetcher).not.toHaveBeenCalled();
      const play = container.querySelector("button")!;
      await act(async () => {
        play.click();
        play.click();
      });
      expect(container.querySelector("canvas")?.dataset.liveArt).toBe(
        String(operation === "start_match")
      );
      expect(container.querySelector('[aria-label="Opponent invitation"]')).toBeNull();
      const device = container.querySelector<HTMLSelectElement>('select[aria-label="Preview size"]')!;
      const player = container.querySelector("canvas")!;
      for (const [screen, width, height] of [["portrait",390,844], ["landscape",844,390], ["tablet",1024,768], ["desktop",1920,1080], ["",0,0]] as const) {
        await act(async () => { device.value = screen; device.dispatchEvent(new Event("change",{bubbles:true})); });
        expect(container.querySelector("canvas")).toBe(player);
        const frame = player.closest<HTMLElement>("[data-device]");
        expect(frame?.dataset.deviceWidth).toBe(width ? String(width) : undefined);
        expect(frame?.dataset.deviceHeight).toBe(height ? String(height) : undefined);
        expect(!!container.querySelector('[aria-label="Resize match height"]')).toBe(!screen);
      }
      expect(container.textContent).not.toContain("Invite opponent");
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(String(fetcher.mock.calls[0][0])).toMatch(/\/graphql$/);
      const sent = parseGraphQLActionCall(fetcher.mock.calls[0][1]);
      expect(sent.operationName).toBe(gqlOpName);
      expect(sent.operation).toBe(operation);
      const expected = {...setup};
      if ("battlefield" in expected) delete expected.battlefield;
      expect(sent.payload).toMatchObject({ ...expected, webgl: true });
      expect(sent.payload).not.toHaveProperty("battlefield");
      expect(container.querySelector("canvas")?.dataset.board).toBe(
        "battlefield" in setup ? setup.battlefield?.base64Png : undefined);
      expect(
        container.querySelector('canvas[aria-label="seat"][data-authenticated="true"]')
      ).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
      global.fetch = previousFetch;
    }
  }
);

test("a workspace board has a separate Play button and uses the saved match origin", async()=>{
  const oldFetch=global.fetch;
  const rootEl=document.createElement("div");
  const root=createRoot(rootEl);
  const initial=location.href;
  const calls:ReturnType<typeof parseGraphQLActionCall>[]=[];
  const paths:string[]=[];
  const setup = {projectId:"project",expectedBaseRevisionId:"base",sourceMessageId:"message",mode:"BOT" as const,
    battlefield:{version:1 as const, width:960,height:600,base64Png:"original",regions:[]}};
  global.fetch=jest.fn(async (_url: RequestInfo | URL, options?: RequestInit)=>{
    const parsed=parseGraphQLActionCall(options);
    if (parsed.operation === "preview_board") {
      paths.push(String(parsed.payload.boardPath));
      return makeGraphQLActionResponse(parsed.operationName,{board:{...setup.battlefield,base64Png:"preview"}});
    }
    calls.push(parsed);
    return makeGraphQLActionResponse(parsed.operationName,{webglAccessToken:"token",session:{playerKey:"seat"}});
  }) as unknown as typeof fetch;
  try {
    history.replaceState(null,"","#board=call_room&file=room/play.json");
    await act(async()=>root.render(<MatchPlayerProvider projectId="project" scope="thread">
      <MatchReply replyId="other" setup={setup} />
      <MatchReply replyId="call_room" setup={setup} />
    </MatchPlayerProvider>));
    expect(paths).toEqual(["/workspace/artifacts/room/play.json"]);
    expect(calls).toHaveLength(0);
    const buttons=Array.from(rootEl.querySelectorAll("button"));
    expect(buttons).toHaveLength(3);
    await act(async()=>buttons[2].click());
    expect(calls).toHaveLength(1);
    expect(calls[0].payload).toMatchObject({toolCallId:"call_room",sourceMessageId:"message",threadId:"thread",expectedBaseRevisionId:"base"});
    expect(calls[0].payload).not.toHaveProperty("battlefield");
    expect(rootEl.querySelector("canvas")?.dataset.board).toBe("preview");
    expect(setup.battlefield.base64Png).toBe("original");
    await act(async()=>buttons[1].click());
    expect(rootEl.querySelector("canvas")?.dataset.board).toBe("original");
  } finally {
    await act(async()=>root.unmount());
    history.replaceState(null,"",initial);
    global.fetch=oldFetch;
  }
});

test.each(["r29", "r30"])("opening %s uses that revision's art and only live drafts follow edits", async revision => {
  const original = global.fetch;
  global.fetch = jest.fn(async () => makeGraphQLActionResponse("MutateAuthoringProjectAction", {
    webglAccessToken:"token", session:{playerKey:"seat"},
  })) as unknown as typeof fetch;
  const container = document.createElement("div");
  const root = createRoot(container);
  const cards = (baseCardSprite: string) => ({
    minion_farm_hen: {cardKey:"minion_farm_hen", cardDesc:{
      id:"minion_farm_hen",type:"MINION",name:"Hen",art:{cardLayoutJson:JSON.stringify({baseCardSprite})},
    }},
  }) as CardsMap;
  const view = (head: string) => <CurrentCards.Provider value={cards(head)}>
    <MatchPlayerProvider projectId="farm" historicalCards={id => id === head ? undefined : cards(id)}>
      <MatchReply replyId={"nest-"+revision} setup={{projectId:"farm",expectedBaseRevisionId:revision,mode:"BOT"}}/>
    </MatchPlayerProvider>
  </CurrentCards.Provider>;
  const sprite = () => JSON.parse(container.querySelector("canvas")!.dataset.hen!).baseCardSprite;
  try {
    await act(async () => root.render(view("r30")));
    await act(async () => container.querySelector("button")!.click());
    expect(sprite()).toBe(revision);
    await act(async () => root.render(view("r31")));
    expect(sprite()).toBe(revision === "r29" ? "r29" : "r31");
    expect(global.fetch).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    global.fetch = original;
  }
});

test("restored match inspection renders one turn summary and each distinct setup retains a Play button", async () => {
  const { default: MultimediaCard } = await import(
    "../../components/authoring/AuthoringMultimediaCard"
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  const start = {
    kind: "data-liveSession",
    operation: "start_match",
    session: { projectId: "p", activeRevisionId: "revision", mode: "BOT" },
    matchState: { turnNumber: 2 },
    media: [
      {
        kind: "board_diagram",
        mimeType: "image/png",
        label: "Match State Turn 2",
        base64Data: "AA==",
      },
    ],
  };
  try {
    await act(async () =>
      root.render(
        <>
          <MultimediaCard
            toolName="manage_game_session"
            toolCallId="with-hand"
            result={start}
            args={{
              playLabel: "Test Index Spark",
              scenario: { player0: { handCardIds: ["spell"] } },
            }}
          />
          <MultimediaCard
            toolName="manage_game_session"
            toolCallId="with-decks"
            result={start}
            args={{ scenario: { player0: { handCardIds: ["spell"], deckCardIds: ["spell"] } } }}
          />
          <MultimediaCard
            toolName="manage_game_session"
            toolCallId="inspect"
            result={{
              kind: "data-liveSession",
              operation: "inspect_state",
              matchState: { turnNumber: 2, gameState: { isLocalPlayerTurn: true } },
              media: start.media,
            }}
          />
        </>
      )
    );
    expect([...container.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual([
      "Test Index Spark",
      "Play the Spell deck",
    ]);
    expect(container.querySelector("p")?.textContent).toBe("Turn 2 (Your turn)");
    expect(
      container.querySelector("img, canvas, [data-testid=multimedia-tool-card-manage_game_session]")
    ).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

test("refresh resumes only the existing reply and Restart explicitly replaces its seat", async () => {
  const previousFetch = global.fetch;
  const fetcher = jest.fn(async (_url: string, options: RequestInit) => {
    const parsed = parseGraphQLActionCall(options);
    const next = parsed.payload.previousResumeToken ? "two" : "one";
    return makeGraphQLActionResponse(parsed.operationName, {
      session: { playerKey: next },
      webglAccessToken: "token",
      resumeToken: next,
    });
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
    expect(parseGraphQLActionCall(fetcher.mock.calls[1][1])).toMatchObject({
      operation: "resume_match",
      payload: { resumeToken: "one" },
    });
    expect(node.querySelector('canvas[aria-label="one"]')).not.toBeNull();
    await act(async () =>
      node.querySelector<HTMLButtonElement>('[aria-label="Restart match"]')!.click()
    );
    expect(parseGraphQLActionCall(fetcher.mock.calls[2][1])).toMatchObject({
      operation: "start_match",
      payload: { previousResumeToken: "one" },
    });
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
  const calls: { operation: string; resumeToken?: string; projectId?: string; threadId?: string; toolCallId?: string }[] = [];
  global.fetch = jest.fn(async (_url, options) => {
    const parsed = parseGraphQLActionCall(options);
    const request: { operation: string; resumeToken?: string; projectId?: string; threadId?: string; toolCallId?: string } = {
      ...(parsed.payload as Record<string, string>),
      operation: parsed.operation,
    };
    calls.push(request);
    const seat = request.resumeToken ?? request.projectId;
    return makeGraphQLActionResponse(parsed.operationName, {
      session: { playerKey: seat },
      webglAccessToken: "token",
      resumeToken: seat,
    });
  }) as unknown as typeof fetch;
  const node = document.createElement("div");
  let root = createRoot(node);
  const replies = (
    <React.StrictMode>
      <MatchPlayerProvider scope="room">
        {["one", "two"].map((id) => (
          <MatchReply
            key={id}
            setup={{ projectId: id, expectedBaseRevisionId: "r", mode: "BOT" }}
            replyId={id}
            label={id}
          />
        ))}
      </MatchPlayerProvider>
    </React.StrictMode>
  );
  try {
    await act(async () => root.render(replies));
    const click = async (text: string) => {
      const button = [...node.querySelectorAll("button")].find(
        (el) => el.textContent?.trim() === text
      )!;
      await act(async () => button.click());
    };
    await click("one");
    const canvas = node.querySelector("canvas");
    await click("two");
    expect(node.querySelectorAll("canvas")).toHaveLength(1);
    expect(node.querySelector("canvas")).toBe(canvas);
    expect(canvas?.closest('[aria-label="Playtest"]')).toBe(
      node.querySelectorAll('[aria-label="Playtest"]')[1]
    );
    await click("one");
    expect(node.querySelector("canvas")).toBe(canvas);
    expect(canvas?.getAttribute("aria-label")).toBe("one");
    expect(calls.map((r) => r.operation)).toEqual(["start_match", "start_match", "resume_match"]);
    await act(async () => root.unmount());
    root = createRoot(node);
    await act(async () => root.render(replies));
    expect(calls.slice(3)).toEqual([
      {
        operation: "resume_match",
        resumeToken: "one",
        threadId: "room",
        toolCallId: "one",
        projectId: "one",
      },
    ]);
    expect(node.querySelectorAll("canvas")).toHaveLength(1);
    expect(node.querySelector("canvas")?.getAttribute("aria-label")).toBe("one");
  } finally {
    await act(async () => root.unmount());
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
    await act(async () =>
      root.render(
        <MatchPlayerProvider
          resolveReplay={(setup) => ({ id: setup.kind === "shared-card" ? setup.cardKey : "" })}
        >
          <MatchReply replyId="replay-a" setup={{ kind: "shared-card", projectId: null, cardKey: "a" }} />
          <MatchReply replyId="replay-b" setup={{ kind: "shared-card", projectId: null, cardKey: "b" }} />
        </MatchPlayerProvider>
      )
    );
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
    await act(async () =>
      root.render(
        <MatchPlayerProvider resolveReplay={() => ({ id: "ten-card-hand" })}>
          <MatchReply
            replyId="tall-hand"
            setup={{ kind: "shared-card", projectId: null, cardKey: "spell_index_spark" }}
          />
        </MatchPlayerProvider>
      )
    );
    await act(async () => container.querySelector("button")!.click());
    const grip = container.querySelector<HTMLButtonElement>('[aria-label="Resize match height"]')!;
    expect(grip).not.toBeNull();
    const playtest = container.querySelector('[aria-label="Playtest"]')!;
    const slot = playtest.firstElementChild as HTMLDivElement;

    let currentHeight = 648;
    slot.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 700,
      bottom: currentHeight,
      width: 700,
      height: currentHeight,
      toJSON: () => ({}),
    });

    for (let i = 0; i < 8; i++) {
      await act(async () => {
        grip.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      currentHeight += 16;
    }
    expect(slot.style.getPropertyValue("--battlefield-aspect")).toBe("700 / 776");
    expect(slot.dataset.resizedMatch).toBe("");

    for (let i = 0; i < 9; i++) {
      await act(async () => {
        grip.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      currentHeight += 16;
    }
    expect(slot.style.getPropertyValue("--battlefield-aspect")).toBe("700 / 920");

    await act(async () => {
      grip.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(slot.style.getPropertyValue("--battlefield-aspect")).toBe("");
    expect(slot.dataset.resizedMatch).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
  }
});

test("an explicit invitation shows the guest link before Play and starts only the selected game", async () => {
  const original = global.fetch;
  const calls: Array<{ operation: string } & Record<string, unknown>> = [];
  global.fetch = jest.fn(async (_url: string, options: RequestInit) => {
    const parsed = parseGraphQLActionCall(options);
    const body: { operation: string; opponentLobby?: string } & Record<string, unknown> = {
      ...parsed.payload,
      operation: parsed.operation,
    };
    calls.push(body);
    const receipt = body.opponentLobby ? "next" : "initial";
    return makeGraphQLActionResponse(
      parsed.operationName,
      parsed.operation === "start_match"
        ? { session: { playerKey: receipt }, resumeToken: receipt, webglAccessToken: "token" }
        : parsed.operation === "invitation_link"
        ? { token: "invite" }
        : { ready: true }
    );
  }) as unknown as typeof fetch;
  const node = document.createElement("div");
  const root = createRoot(node);
  jest.useFakeTimers();
  try {
    await act(async () =>
      root.render(
        <MatchReply
          replyId="choices"
          setup={{
            projectId: "p",
            expectedBaseRevisionId: "r",
            mode: "BOT",
            scenario: {},
            invitation: "pending",
          }}
        />
      )
    );
    expect(calls).toEqual([{ operation: "invitation_link", projectId: "p", lobbyId: "pending" }]);
    expect(node.querySelector("input")?.value).toBe(location.origin + "/game#opponent=invite");
    expect(node.querySelector("select")).toBeNull();
    await act(async () => node.querySelector("button")!.click());
    expect(calls[1]).toMatchObject({ operation: "opponent_ready", lobbyId: "pending" });
    expect(calls[2]).toMatchObject({ operation: "start_match", opponentLobby: "pending" });
    expect(calls[3]).toMatchObject({
      operation: "invite_opponent",
      lobbyId: "pending",
      resumeToken: "next",
    });
    expect(calls).toHaveLength(4);
    expect(node.querySelector('canvas[aria-label="next"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    jest.useRealTimers();
    sessionStorage.clear();
    localStorage.clear();
    global.fetch = original;
  }
});

test("a restored attack reuses one player and resets to the chosen seat in manual and automatic mode", async () => {
  const { default: MultimediaCard } = await import(
    "../../components/authoring/AuthoringMultimediaCard"
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  const source = { name: "Sentinel", cardId: "guard", cardType: "MINION", attack: 2, hp: 4 };
  const other = { ...source, cardId: "fighter", name: "Fighter" };
  const seat = {
    hero: { ...source, cardType: "HERO" },
    mana: 5,
    maxMana: 6,
    hp: 22,
    maxHp: 30,
    graveyardCount: 0,
    deckCount: 14,
  };
  const inputs = {
    friend: ["source", 150, "submit", "target", "submit"],
    opponent: ["source", 480, "submit", "target", "submit"],
  };
  const study = {
    version: 1,
    action: "attack",
    attackerIndex: 0,
    source,
    turn: 11,
    requiresTarget: true,
    inputs,
    players: [
      { ...seat, units: [source] },
      { ...seat, units: [other] },
    ],
    hand: [],
    handCount: 0,
    targetIds: [30],
  };
  const result = {
    kind: "data-vfxPreview",
    cardKey: "guard",
    previewOnly: true,
    battlefieldStudy: study,
  };
  const previousFetch = global.fetch;
  const seatEvents = (localPlayerId: number) => {
    const actors = [source, other].map((unit, owner) => ({
      ...unit,
      id: 11 + owner,
      owner,
      location: { zone: "BATTLEFIELD", index: 0 },
      entityType: "MINION",
    }));
    const update = { messageType: "ON_UPDATE", localPlayerId, gameState: { entities: actors } };
    const event = { eventType: "PHYSICAL_ATTACK", source: actors[0], target: actors[1], value: 2 };
    return { initial: update, frames: [{ messageType: "ON_GAME_EVENT", localPlayerId, event }, update] };
  };
  const fetcher = jest.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
    const parsed = parseGraphQLActionCall(options);
    return makeGraphQLActionResponse(parsed.operationName, {
      version: 1,
      sourceId: 11,
      targetId: 12,
      friend: seatEvents(0),
      opponent: seatEvents(1),
    });
  });
  global.fetch = fetcher as unknown as typeof fetch;
  const take = () => JSON.parse(container.querySelector("canvas")!.dataset.recording!);
  try {
    await act(async () =>
      root.render(
        <MatchPlayerProvider scope="motion" projectId="workshop">
          <MultimediaCard
            toolName="build_spell_vfx"
            toolCallId="strike"
            result={result}
            args={{ previewOnly: true }}
            restoredToolIds={new Set(["strike"])}
          />
        </MatchPlayerProvider>
      )
    );
    expect(container.textContent).toContain("Play Sentinel attacking");
    await act(async () => container.querySelector("button")!.click());
    const toggle = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const pov = container.querySelector<HTMLSelectElement>('select[aria-label="POV"]')!;
    expect(toggle.checked).toBe(true);
    expect(take()).toMatchObject({
      sourceId: 20,
      autoPlay: true,
      inputs: inputs.friend,
      combat: { sourceId: 20, targetId: 30 },
    });
    expect(take().combat.messages[0].event).toMatchObject({
      eventType: "PHYSICAL_ATTACK",
      source: { id: 20 },
      target: { id: 30 },
    });
    const combatCall = parseGraphQLActionCall(fetcher.mock.calls[0][1]);
    expect(combatCall).toMatchObject({
      operationName: "MutateAuthoringProjectAction",
      operation: "preview_combat",
      payload: {
        projectId: "workshop",
        scenario: {
          attackerIndex: 0,
          target: { player: 1, index: 0 },
          player0: { boardMinions: [{ cardId: "guard" }] },
        },
      },
    });
    await act(async () => toggle.click());
    expect(take().autoPlay).toBe(false);
    expect(container.textContent).toContain("Sentinel");
    expect(container.textContent).toContain("Fighter");
    await act(async () => {
      pov.value = "opponent";
      pov.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelectorAll("canvas")).toHaveLength(1);
    expect(container.querySelector("canvas")!.dataset.pov).toBe("1");
    expect(take()).toMatchObject({ sourceId: 20, autoPlay: false, inputs: inputs.opponent });
    await act(async () => toggle.click());
    expect(take()).toMatchObject({ autoPlay: true, inputs: inputs.opponent });
    expect(take().combat.messages[0].localPlayerId).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    global.fetch = previousFetch;
    await act(async () => root.unmount());
  }
});

test("active preview matches expose Full screen toggle, preserve the mounted canvas, and exit on Escape or seat switch", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <MatchPlayerProvider
          resolveReplay={(setup) => ({
            id: setup.kind === "shared-card" ? setup.cardKey : "m",
          })}
        >
          <MatchReply
            replyId="fs-a"
            setup={{ kind: "shared-card", projectId: null, cardKey: "card-a" }}
          />
          <MatchReply
            replyId="fs-b"
            setup={{ kind: "shared-card", projectId: null, cardKey: "card-b" }}
          />
        </MatchPlayerProvider>
      )
    );

    // Unstarted replies do not render Full screen button yet
    expect(container.querySelector('[data-testid="match-fullscreen-toggle-btn"]')).toBeNull();

    const [playA] = container.querySelectorAll<HTMLButtonElement>("button");
    await act(async () => playA.click());

    const replyA = container.querySelectorAll<HTMLElement>('[aria-label="Playtest"]')[0];
    const canvasBefore = container.querySelector("canvas")!;
    expect(canvasBefore).not.toBeNull();

    const fsBtn = replyA.querySelector<HTMLButtonElement>(
      '[data-testid="match-fullscreen-toggle-btn"]'
    )!;
    expect(fsBtn).not.toBeNull();
    expect(fsBtn.getAttribute("aria-label")).toBe("Full screen");
    expect(replyA.getAttribute("data-fullscreen")).toBeNull();

    await act(async () => fsBtn.click());
    expect(replyA.getAttribute("data-fullscreen")).toBe("true");
    expect(fsBtn.getAttribute("aria-label")).toBe("Exit full screen");
    expect(container.querySelector("canvas")).toBe(canvasBefore);

    // Escape exits full screen cleanly while keeping the same canvas mounted
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(replyA.getAttribute("data-fullscreen")).toBeNull();
    expect(fsBtn.getAttribute("aria-label")).toBe("Full screen");
    expect(container.querySelector("canvas")).toBe(canvasBefore);

    // Re-enter full screen on A, then start B -> A automatically exits full screen
    await act(async () => fsBtn.click());
    expect(replyA.getAttribute("data-fullscreen")).toBe("true");
    const playB = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Play match"
    )!;
    await act(async () => playB.click());
    expect(replyA.getAttribute("data-fullscreen")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

test("effect preview renders resize grip, You/Opponent without POV label, single-row icon-only Record/Replay/Full screen buttons, and errors outside .matchActions", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <MatchPlayerProvider scope="effect-toolbar-test">
          <MatchReply
            replyId="fx-toolbar"
            setup={{
              kind: "effect",
              cardKey: "spell_index_spark",
              hierarchy: JSON.stringify({
                schemaVersion: "1.0",
                effectCategory: "SpellVfx",
                root: { name: "index_spark" },
              }),
            }}
          />
        </MatchPlayerProvider>
      )
    );
    // Flush microtask + async fixture import in MatchPlayerProvider.request
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    const reply = container.querySelector<HTMLElement>('[aria-label="Effect preview"]')!;
    expect(reply).not.toBeNull();

    // 1. Resize grip is restored on active effect previews and resizes --battlefield-aspect
    const grip = reply.querySelector<HTMLButtonElement>('[aria-label="Resize match height"]')!;
    expect(grip).not.toBeNull();
    const slot = grip.parentElement as HTMLDivElement;
    slot.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 640,
      bottom: 420,
      width: 640,
      height: 420,
      toJSON: () => ({}),
    });
    await act(async () => {
      grip.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(slot.style.getPropertyValue("--battlefield-aspect")).toBe("640 / 436");

    // 2. POV select omits visible "POV" label and uses "You" and "Opponent"
    const actionsGroup = reply.querySelector<HTMLElement>('[role="group"][aria-label="Effect actions"]')!;
    expect(actionsGroup).not.toBeNull();
    expect(actionsGroup.textContent).not.toContain("POV");
    const pov = actionsGroup.querySelector<HTMLSelectElement>('select[aria-label="POV"]')!;
    expect(pov).not.toBeNull();
    expect([...pov.options].map((o) => o.textContent)).toEqual(["You", "Opponent"]);
    expect([...pov.options].map((o) => o.value)).toEqual(["caster", "opponent"]);

    // 3. Record, Replay, and Full screen are icon-only buttons inside the same .matchActions row
    const recordBtn = actionsGroup.querySelector<HTMLButtonElement>('[aria-label="Record battlefield"]')!;
    const replayBtn = actionsGroup.querySelector<HTMLButtonElement>('[aria-label="Replay effect"]')!;
    const fsBtn = actionsGroup.querySelector<HTMLButtonElement>('[data-testid="match-fullscreen-toggle-btn"]')!;
    expect(recordBtn).not.toBeNull();
    expect(replayBtn).not.toBeNull();
    expect(fsBtn).not.toBeNull();
    expect(recordBtn.textContent).toBe("");
    expect(replayBtn.textContent).toBe("");
    expect(fsBtn.textContent).toBe("");

    // 4. Triggering a recording error renders role="alert" OUTSIDE .matchActions (after it in DOM order)
    const getContextSpy = jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(null);
    try {
      await act(async () => {
        recordBtn.click();
      });
      expect(actionsGroup.querySelector('[role="alert"]')).toBeNull();
      const alertEl = reply.querySelector<HTMLElement>('[role="alert"]')!;
      expect(alertEl).not.toBeNull();
      expect(alertEl.textContent).toContain("The battlefield is not ready to record.");
      expect(
        Boolean(
          actionsGroup.compareDocumentPosition(alertEl) & Node.DOCUMENT_POSITION_FOLLOWING
        )
      ).toBe(true);
    } finally {
      getContextSpy.mockRestore();
    }
  } finally {
    await act(async () => root.unmount());
  }
});
