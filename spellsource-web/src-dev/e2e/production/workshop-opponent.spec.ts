import { expect } from "@playwright/test";
import { queryUnityGameState, test, useFullAccountSession } from "./client";

test.use({ trace: "off" });
test("a Workshop guest joins the unpublished opponent seat and reloads", async ({
  browser,
  page,
  request,
}, info) => {
  test.skip(process.env.WORKSHOP_E2E_OPPONENT !== "1", "Creates a private QA draft on the deployed server");
  test.setTimeout(240_000);
  const sender = await browser.newContext();
  try {
    const owner = await useFullAccountSession(await sender.newPage());
    const headers = { Authorization: "Bearer " + owner.token };
    const post = async (data: object, route = "projects") => {
      const response = await request.post("/api/authoring/" + route, { headers, data });
      expect(response.status()).toBeLessThan(300);
      return response.json();
    };
    const id = "minion_unpublished_visitor";
    const cardDesc = {
      id,
      name: "Unpublished Visitor",
      type: "MINION",
      heroClass: "ANY",
      rarity: "COMMON",
      baseManaCost: 1,
      baseAttack: 1,
      baseHp: 2,
      description: "",
      collectible: true,
      set: "CUSTOM",
      fileFormatVersion: 1,
    };
    const { project } = await post({
      operation: "create_project",
      title: "QA opponent",
      initialCardsMap: { [id]: { cardKey: id, cardDesc } },
    });
    const player = {
      hp: 30,
      maxHp: 30,
      mana: 3,
      maxMana: 3,
      heroClass: "BLUE",
      handCardIds: ["minion_hard_puncher"],
      deckCardIds: Array(15).fill("minion_hard_puncher"),
    };
    const host = await post({
      operation: "start_match",
      mode: "BOT",
      webgl: true,
      projectId: project.id,
      expectedBaseRevisionId: project.headRevisionId,
      scenario: { seed: 17, player0: player, player1: { ...player, heroClass: "RED", handCardIds: [id] } },
    });
    try {
      const { token } = await post({ operation: "invite_opponent", resumeToken: host.resumeToken }, "share-play");
      expect(Boolean(token)).toBe(true);
      await page.goto("/game#opponent=" + encodeURIComponent(token));
      const button = page.getByRole("button", { name: "Join match" });
      await expect(button).toBeVisible();
      await page.screenshot({ path: info.outputPath("opponent.png") });
      const joined = page.waitForResponse((r) => r.url().endsWith("/api/authoring/share-play"));
      await button.click();
      expect((await joined).status()).toBe(200);
      const checkHand = async () =>
        expect
          .poll(
            async () => {
              const state = await queryUnityGameState(page);
              return (
                state?.localPlayerId === 1 && state.localPlayer?.hand?.some((card) => card.name === cardDesc.name)
              );
            },
            { timeout: 90_000 }
          )
          .toBe(true);
      await checkHand();
      await page.screenshot({ path: info.outputPath("opponent-hand.png") });
      const other = await request.post("/api/authoring/share-play", {
        data: { operation: "join_opponent", token },
      });
      expect(other.ok()).toBe(false);
      await page.reload();
      await checkHand();
    } finally {
      await request.post(owner.origin + "/graphql", {
        headers,
        data: {
          query:
            "mutation Retire($id:String!,$secret:String!){retireAuthoringMatch(sessionId:$id,playerSecret:$secret)}",
          variables: { id: host.session.id, secret: host.session.playerSecret },
        },
      });
    }
  } finally {
    await sender.close();
  }
});

for (const mode of ["assigned", "choice", "collection"])
  test(`Workshop deck options · ${mode} starts with the selected deck`, async ({
    browser,
    page,
    request,
  }, info) => {
    test.skip(process.env.WORKSHOP_E2E_OPPONENT !== "1", "Creates private QA playtests");
    test.setTimeout(240_000);
    const sender = await browser.newContext();
    const owner = await useFullAccountSession(await sender.newPage());
    const headers = { Authorization: "Bearer " + owner.token };
    const post = async (data: object, route = "share-play") => {
      const response = await request.post("/api/authoring/" + route, { headers, data });
      expect(response.status(), (data as { operation: string }).operation).toBeLessThan(300);
      return response.json();
    };
    const guest = (token: string, extra: object) =>
      page.request.post("/api/authoring/share-play", { data: { operation: "join_opponent", token, ...extra } });
    const id = "minion_private_visitor";
    const cardDesc = {
      id,
      name: "Private Visitor",
      type: "MINION",
      heroClass: "ANY",
      rarity: "COMMON",
      baseManaCost: 1,
      baseAttack: 1,
      baseHp: 2,
      description: "",
      collectible: true,
      set: "CUSTOM",
      fileFormatVersion: 1,
    };
    const { project } = await post(
      {
        operation: "create_project",
        title: "Deck options QA",
        initialCardsMap: { [id]: { cardKey: id, cardDesc } },
      },
      "projects"
    );
    const player = {
      hp: 30,
      maxHp: 30,
      mana: 3,
      maxMana: 3,
      heroClass: "BLUE",
      handCardIds: ["minion_hard_puncher"],
      deckCardIds: Array(15).fill("minion_hard_puncher"),
    };
    const setup = {
      operation: "start_match",
      mode: "BOT",
      webgl: true,
      projectId: project.id,
      expectedBaseRevisionId: project.headRevisionId,
      scenario: { seed: 17, player0: player, player1: { ...player, heroClass: "RED" } },
    };
    let host = await post(setup, "projects");
    const { default: WebSocket } = await import("ws");
    let closeSocket = () => {};
    try {
      const resumeToken = host.resumeToken;
      const invite = (opponentDecks: object) => post({ operation: "invite_opponent", resumeToken, opponentDecks });
      const { decks } = await post({ operation: "host_decks", resumeToken });
      expect(decks.length).toBeGreaterThan(1);
      const { lobbyId, token } = await invite(
        mode === "assigned"
          ? { mode, deck: { deckId: decks[0].id } }
          : mode === "collection"
            ? { mode }
            : {
                mode,
                decks: [
                  { deckId: decks[0].id },
                  {
                    name: "Unpublished list",
                    heroClass: "RED",
                    handCardIds: [id],
                    deckCardIds: player.deckCardIds,
                  },
                ],
              }
      );
      const options = await (await guest(token, { inspect: true })).json();
      if (mode === "assigned")
        expect(options.choices.map((c: { name: string }) => c.name)).toEqual([decks[0].name]);
      else expect(options.choices.length).toBeGreaterThan(1);
      expect((await guest(token, { deckId: "unlisted" })).status()).toBe(409);
      await page.goto("/game#opponent=" + encodeURIComponent(token));
      const pick = page.getByLabel("Choose deck");
      if (mode === "assigned") {
        await expect(page.getByRole("status")).toContainText(decks[0].name);
        await expect(pick).toHaveCount(0);
      } else {
        await expect(pick).toBeVisible({ timeout: 45_000 });
        await pick.selectOption(mode === "choice" ? { label: "Unpublished list" } : { index: 2 });
      }
      await page.screenshot({ path: info.outputPath(mode + ".png") });
      await page.getByRole("button", { name: "Join match" }).click();
      await expect
        .poll(async () => (await post({ operation: "opponent_ready", resumeToken, lobbyId })).ready)
        .toBe(true);
      host = await post({ ...setup, previousResumeToken: resumeToken, opponentLobby: lobbyId }, "projects");
      const ws = new WebSocket(
        owner.origin.replace(/^http/, "ws") + "/subscriptions?accessToken=" + encodeURIComponent(owner.token),
        "graphql-transport-ws",
        { handshakeTimeout: 10_000 }
      );
      closeSocket = () => ws.close();
      const connectionId = crypto.randomUUID();
      const init = () => ws.send(JSON.stringify({ type: "connection_init", payload: headers }));
      const ready = new Promise<void>((resolve, reject) => {
        ws.on("message", (raw) => {
          if (JSON.parse(raw.toString()).type === "connection_ack") {
            ws.send(
              JSON.stringify({
                type: "subscribe",
                id: "match",
                payload: {
                  query: "subscription($id:String!){gameMessages(connectionId:$id){messageType}}",
                  variables: { id: connectionId },
                },
              })
            );
            resolve();
          }
        });
        ws.on("error", reject);
        ws.on("close", (code) => reject(Error("Subscription closed " + code)));
        if (ws.readyState === WebSocket.OPEN) init();
        else ws.on("open", init);
      });
      await ready;
      const connect = await request.post(owner.origin + "/graphql", {
        headers,
        data: {
          query:
            "mutation($key:String!,$secret:String!,$id:String!){connectToGame(playerKey:$key,playerSecret:$secret,connectionId:$id)}",
          variables: { key: host.session.playerKey, secret: host.session.playerSecret, id: connectionId },
        },
      });
      const result = await connect.json();
      expect(result.data?.connectToGame, result.errors?.[0]?.message).toBe(true);
      await expect
        .poll(
          async () =>
            (
              await post({
                operation: "invite_opponent",
                lobbyId,
                previousResumeToken: resumeToken,
                resumeToken: host.resumeToken,
              })
            ).ready
        )
        .toBe(true);
      await expect
        .poll(
          async () => {
            const state = await queryUnityGameState(page);
            const player = state?.localPlayer;
            return (
              state?.localPlayerId === 1 &&
              (mode === "choice"
                ? player?.hand?.some((c) => c.name === cardDesc.name)
                : player && player.handCount >= 4 && player.deckCount + player.handCount === 30)
            );
          },
          { timeout: 90_000 }
        )
        .toBe(true);
      await page.screenshot({ path: info.outputPath("board.png") });
    } finally {
      closeSocket();
      await request.post(owner.origin + "/graphql", {
        headers,
        data: {
          query:
            "mutation Retire($id:String!,$secret:String!){retireAuthoringMatch(sessionId:$id,playerSecret:$secret)}",
          variables: { id: host.session.id, secret: host.session.playerSecret },
        },
      });
      await sender.close();
    }
  });
