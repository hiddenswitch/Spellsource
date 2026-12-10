import React, { act } from "react";
import { createRoot } from "react-dom/client";
import MatchReply, { type MatchSetup } from "../../components/authoring/MatchReply";

jest.mock("../../components/webgl/SpellsourceWebGLCanvas", () => ({
  BattlefieldAuthoring: (props: { playerKey: string; accessToken: string }) =>
    <canvas aria-label={props.playerKey} data-authenticated={props.accessToken === "token"} />,
}));

const setups: Array<[MatchSetup, string, string]> = [
  [{ projectId: "project", expectedBaseRevisionId: "revision", mode: "BOT" }, "/api/authoring/projects", "start_match"],
  [{ kind: "shared-snapshot", token: "link" }, "/api/authoring/share-play", "play_snapshot"],
  [{ kind: "shared-card", projectId: "project", cardKey: "card" }, "/api/authoring/share-play", "start_shared_match"],
  [{ kind: "constructed", deckId: "deck" }, "/api/authoring/projects", "start_constructed_bot_match"],
];

test.each(setups)("visiting a saved %j reply starts one authenticated battlefield only on Play", async (setup, api, operation) => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const previousFetch = global.fetch;
  const success = { ok: true, json: async () => ({ webglAccessToken: "token", session: { playerKey: "seat" } }) };
  const fetcher = jest.fn().mockResolvedValue(success);
  global.fetch = fetcher;
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MatchReply setup={setup} />));
    expect(fetcher).not.toHaveBeenCalled();
    const play = container.querySelector("button")!;
    await act(async () => { play.click(); play.click(); });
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
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  const start = {
    kind: "data-liveSession", operation: "start_match", session: { projectId: "p", activeRevisionId: "revision", mode: "BOT" },
    matchState: { turnNumber: 2 }, media: [{ kind: "board_diagram", mimeType: "image/png", label: "Match State Turn 2", base64Data: "AA==" }],
  };
  try {
    await act(async () => root.render(<>
      <MultimediaCard toolName="manage_game_session" toolCallId="with-hand" result={start}
        args={{ scenario: { player0: { handCardIds: ["spell"] } } }} />
      <MultimediaCard toolName="manage_game_session" toolCallId="with-decks" result={start}
        args={{ scenario: { player0: { handCardIds: ["spell"], deckCardIds: ["spell"] } } }} />
      <MultimediaCard toolName="manage_game_session" toolCallId="inspect" result={{
        kind: "data-liveSession", operation: "inspect_state",
        matchState: { turnNumber: 2, gameState: { isLocalPlayerTurn: true } }, media: start.media,
      }} />
    </>));
    expect([...container.querySelectorAll("button")].map(b => b.textContent?.trim())).toEqual(["Play with opening hand", "Play with custom decks"]);
    expect(container.querySelector("p")?.textContent).toBe("Turn 2 · Your turn");
    expect(container.querySelector("img, canvas, [data-testid=multimedia-tool-card-manage_game_session]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
