import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import { expect } from "@playwright/test";
import { queryUnityGameState, test, until, waitForClient, watchGraphQL } from "./client";

const TINY_CYAN_2X2_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAIklEQVR42mNQVEz4TwlmABEKL/6ThUcNGDVg1ABqG0AJBgAycbJzSZOJGwAAAABJRU5ErkJggg==";

test.describe("authoring WebGL internal C# game state and server-token mutations", () => {
  test("JS inspects internal Unity GameController state and observes live server-token mutations over WebSocket", async ({
    page,
    request,
    isMobile,
  }) => {
    test.skip(isMobile, "Viewport-independent WebGL C# bridge and server-token test runs once on desktop");
    test.setTimeout(240_000);

    await page.route("https://cdp.cloud.unity3d.com/**", (route) =>
      route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } })
    );

    let graphqlOrigin = process.env.SPELLSOURCE_GRAPHQL_ORIGIN ?? "https://graphql.spellsource.com";
    let bearerToken = "";

    try {
      const graphql = await watchGraphQL(page);
      const candidate = process.env.SPELLSOURCE_EXPECTED_BUILD_ID;
      await page.goto(candidate ? "/game?buildId=" + encodeURIComponent(candidate) : "/game");
      await waitForClient(page);
      if (candidate) await expect(page.locator("html")).toHaveAttribute("data-webgl-build", candidate);
      // Wait for Unity's initial configuration + card catalogue sync so we do not tear down an in-flight GetCards request
      await graphql.waitFor("configuration", 45_000);
      await graphql.waitFor("cards", 90_000);
      if (graphql.origin) {
        graphqlOrigin = graphql.origin;
      }
      const graphqlHttpUrl = `${graphqlOrigin}/graphql`;
      const graphqlWsUrl = `${graphqlOrigin.replace(/^http/, "ws")}/subscriptions`;

      // 1. Create an authenticated user account & Bearer JWT token on the server (with retry for transient Keycloak 500s)
      const created = await until(
        async () => undefined,
        async () => {
          const nonce = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
          const createAcctRes = await request.post(graphqlHttpUrl, {
            data: {
              query: `mutation CreateAuthoringTestGuest($input: CreateAccountInput!) {
                createAccount(input: $input) {
                  userEntity { id username }
                  accessToken { token }
                }
              }`,
              variables: {
                input: {
                  email: `webgl-e2e-${nonce}@spellsource.com`,
                  username: `WebglE2E${nonce}`,
                  password: `Pw!${nonce}99`,
                  decks: true,
                  guest: true,
                },
              },
            },
          });
          if (!createAcctRes.ok()) throw new Error(`HTTP ${createAcctRes.status()}`);
          const createAcctBody = await createAcctRes.json();
          if (createAcctBody.errors) {
            throw new Error(JSON.stringify(createAcctBody.errors));
          }
          return createAcctBody.data.createAccount as {
            userEntity: { id: string };
            accessToken: { token: string };
          };
        },
        4
      );
      const userId: string = created.userEntity.id;
      bearerToken = created.accessToken.token;
      expect(userId).toBeTruthy();
      expect(bearerToken).toBeTruthy();

      // 2. Register authored draft card + custom 50-PPU pixel-art PNG inside Unity's C# GameData & RuntimeCardArtCache,
      //    and authenticate Unity's GraphQL/WebSocket client with the exact same Bearer token
      const customCardDesc = {
        id: "minion_solaris_warden",
        name: "Solaris Warden",
        type: "MINION",
        heroClass: "ANY",
        rarity: "EPIC",
        baseManaCost: 4,
        baseAttack: 6,
        baseHp: 8,
        description: "Taunt. Divine Shield.",
        attributes: { TAUNT: true, DIVINE_SHIELD: true },
        collectible: true,
        set: "CUSTOM",
        fileFormatVersion: 1,
      };

      // Authenticate Unity's GraphQL/WebSocket client with the Bearer token, only overriding endpoint URLs if needed
      // so we never rebuild IGraphQL unnecessarily when Unity is already pointed at graphqlHttpUrl
      await until(
        async () => {
          const pre = await queryUnityGameState(page);
          if (pre?.authenticated === true && pre?.userId === userId) return;
          const needsEndpointOverride = !pre?.graphqlUrl || pre.graphqlUrl !== graphqlHttpUrl;
          await page.evaluate(
            ({ token, gqlUrl, wsUrl, overrideEndpoint }) => {
              const inst = (
                window as unknown as {
                  __spellsourceUnityInstance?: {
                    SendMessage: (go: string, method: string, json: string) => void;
                  };
                }
              ).__spellsourceUnityInstance;
              if (!inst) return;
              inst.SendMessage(
                "UnityWebComponentBridge",
                "ExecuteBridgeCommandJson",
                JSON.stringify({
                  action: "configure_session",
                  ...(overrideEndpoint ? { graphqlUrl: gqlUrl, wsUrl } : {}),
                  accessToken: token,
                  hideMenuNavigation: true,
                })
              );
            },
            {
              token: bearerToken,
              gqlUrl: graphqlHttpUrl,
              wsUrl: graphqlWsUrl,
              overrideEndpoint: needsEndpointOverride,
            }
          );
        },
        () =>
          expect
            .poll(
              async () => {
                const st = await queryUnityGameState(page);
                return st?.authenticated === true && st?.userId === userId && st?.isClientReady === true;
              },
              { timeout: 10_000, intervals: [400] }
            )
            .toBe(true),
        5
      );

      await page.evaluate(
        ({ cardDesc, base64Png }) => {
          const inst = (
            window as unknown as {
              __spellsourceUnityInstance?: {
                SendMessage: (go: string, method: string, json: string) => void;
              };
            }
          ).__spellsourceUnityInstance;
          if (!inst) throw new Error("Unity WebGL instance is not attached to window");
          inst.SendMessage(
            "UnityWebComponentBridge",
            "ExecuteBridgeCommandJson",
            JSON.stringify({
              action: "upsert_draft_cards",
              cards: [
                {
                  cardId: cardDesc.id,
                  cardDescJson: JSON.stringify(cardDesc),
                  base64ArtPng: base64Png,
                },
              ],
            })
          );
        },
        {
          cardDesc: customCardDesc,
          base64Png: TINY_CYAN_2X2_PNG_BASE64,
        }
      );

      // 3. Create an authoring project + start a live authoring match on the server using ONLY Authorization: Bearer <token>
      const initProjRes = await request.post(graphqlHttpUrl, {
        headers: { Authorization: `Bearer ${bearerToken}` },
        data: {
          query: `mutation InitProj($input: InitializeAuthoringProjectInput!) {
            initializeAuthoringProject(input: $input) {
              authoringProject { id headRevisionId }
            }
          }`,
          variables: {
            input: {
              title: "WebGL Live GameState E2E",
              scope: "SINGLE_CARD",
              initialCardsMap: {
                [customCardDesc.id]: {
                  cardKey: customCardDesc.id,
                  cardDesc: customCardDesc,
                },
              },
              encounterSpec: null,
            },
          },
        },
      });
      expect(initProjRes.ok()).toBeTruthy();
      const initProjBody = await initProjRes.json();
      expect(initProjBody.errors).toBeUndefined();
      const projectId: string = initProjBody.data.initializeAuthoringProject.authoringProject.id;
      const revisionId: string =
        initProjBody.data.initializeAuthoringProject.authoringProject.headRevisionId;

      const startMatchRes = await request.post(graphqlHttpUrl, {
        headers: { Authorization: `Bearer ${bearerToken}` },
        data: {
          query: `mutation StartMatch($input: StartAuthoringMatchInput!) {
            startAuthoringMatch(input: $input) {
              sessionId
              gameId
              playerKey
              playerSecret
              turnNumber
              activePlayerId
            }
          }`,
          variables: {
            input: {
              projectId,
              revisionId,
              mode: "BOT",
              draftCardsOverride: {
                [customCardDesc.id]: customCardDesc,
              },
            },
          },
        },
      });
      expect(startMatchRes.ok()).toBeTruthy();
      const startMatchBody = await startMatchRes.json();
      expect(startMatchBody.errors).toBeUndefined();
      const matchConn = startMatchBody.data.startAuthoringMatch as {
        sessionId: string;
        gameId: string;
        playerKey: string;
        playerSecret: string;
      };
      expect(matchConn.sessionId).toBeTruthy();

      // 4. Connect the running Unity WebGL WASM client to the live server match
      await page.evaluate(
        ({ playerKey, playerSecret, sessionId }) => {
          const inst = (
            window as unknown as {
              __spellsourceUnityInstance?: {
                SendMessage: (go: string, method: string, json: string) => void;
              };
            }
          ).__spellsourceUnityInstance!;
          inst.SendMessage(
            "UnityWebComponentBridge",
            "ExecuteBridgeCommandJson",
            JSON.stringify({
              action: "connect_authoring_match",
              sessionId,
              playerKey,
              playerSecret,
              hideMenuNavigation: true,
            })
          );
        },
        { playerKey: matchConn.playerKey, playerSecret: matchConn.playerSecret, sessionId: String(matchConn.gameId) }
      );

      // Verify JS reads Unity's real internal C# GameController state once the live snapshot arrives over WebSocket
      await expect
        .poll(
          async () => {
            const st = await queryUnityGameState(page);
            return Boolean(
              st &&
                st.ok &&
                st.hasGameController &&
                st.sessionPhase === "Live" &&
                st.totalEntityCount > 4 &&
                st.localPlayer.hp > 0 &&
                st.legalActions.length > 0
            );
          },
          { timeout: 35_000, intervals: [500] }
        )
        .toBe(true);

      const initialUnityState = (await queryUnityGameState(page))!;
      expect(initialUnityState.registeredDraftCardIds).toContain("minion_solaris_warden");
      const originalHand = new Set(initialUnityState.localPlayer.hand.map(card => card.id));

      // 5. Touch game state from the server via Bearer token: SET_PLAYER_RESOURCES (10/10 mana, 27 HP, 5 armor)
      const steerResourcesRes = await request.post(graphqlHttpUrl, {
        headers: { Authorization: `Bearer ${bearerToken}` },
        data: {
          query: `mutation SteerResources($input: SteerAuthoringMatchInput!) {
            steerAuthoringMatch(input: $input) {
              applied
              summary
            }
          }`,
          variables: {
            input: {
              sessionId: matchConn.sessionId,
              command: "SET_PLAYER_RESOURCES",
              playerIndex: 0,
              mana: 10,
              maxMana: 10,
              hp: 27,
              armor: 5,
            },
          },
        },
      });
      expect(steerResourcesRes.ok()).toBeTruthy();
      expect((await steerResourcesRes.json()).data.steerAuthoringMatch.applied).toBe(true);

      // Assert Unity's internal C# GameController received the WebSocket push and updated player resources
      await expect
        .poll(
          async () => {
            const st = await queryUnityGameState(page);
            return st
              ? {
                  mana: st.localPlayer.mana,
                  maxMana: st.localPlayer.maxMana,
                  hp: st.localPlayer.hp,
                  armor: st.localPlayer.armor,
                }
              : null;
          },
          { timeout: 20_000, intervals: [400] }
        )
        .toEqual({ mana: 10, maxMana: 10, hp: 27, armor: 5 });

      // 6. Touch game state from the server via Bearer token: inject authored Solaris Warden & Nightmare into HAND,
      //    then play Solaris Warden onto BATTLEFIELD via sendGameAction using Unity's internal C# legalActions & lastRequestId
      const steerWardenHandRes = await request.post(graphqlHttpUrl, {
        headers: { Authorization: `Bearer ${bearerToken}` },
        data: {
          query: `mutation SteerWardenHand($input: SteerAuthoringMatchInput!) {
            steerAuthoringMatch(input: $input) {
              applied
              summary
            }
          }`,
          variables: {
            input: {
              sessionId: matchConn.sessionId,
              command: "DRAW_OR_INJECT_CARD",
              playerIndex: 0,
              zone: "HAND",
              cardId: customCardDesc.id,
            },
          },
        },
      });
      expect(steerWardenHandRes.ok()).toBeTruthy();
      const steerWardenHandBody = await steerWardenHandRes.json();
      expect(steerWardenHandBody.errors).toBeUndefined();
      expect(steerWardenHandBody.data.steerAuthoringMatch.applied).toBe(true);

      // Steering publishes state and actions in separate frames. Identify the action
      // for this newly injected entity before issuing the next change to that action list.
      let wardenRequestId = "";
      let injectedWardenId: number | undefined;
      await expect.poll(async () => {
        const state = await queryUnityGameState(page);
        const warden = state?.localPlayer.hand.find(card => card.cardId === customCardDesc.id && !originalHand.has(card.id));
        if (!warden || !state?.lastRequestId || !state.legalActions.some(action => action.sourceEntityId === warden.id)) return false;
        wardenRequestId = state.lastRequestId;
        injectedWardenId = warden.id;
        return true;
      }, {timeout:20_000}).toBe(true);

      // Stage a private PNG under its hash only. The live seat must accept both
      // preview and discard without reconnecting or changing the outstanding action.
      const png = readFileSync("public/static/card-images/art/Spellsource Minions/Clockwork Owl.png");
      const hash = createHash("sha256").update(png).digest("hex");
      for (const preview of [true, false]) {
        await page.evaluate(({preview, hash, base64ArtPng, sessionId}) => {
          const win = window as any;
          const send = (cmd: unknown) => win.__spellsourceUnityInstance.SendMessage(
            "UnityWebComponentBridge", "ExecuteBridgeCommandJson", JSON.stringify(cmd));
          win.__lastUnityWebComponentBridgeEvent = null;
          if (preview) send({action:"upsert_draft_cards",cards:[{cardId:hash,base64ArtPng}]});
          send({action:"update_match_art",sessionId,cards:[{cardId:"minion_solaris_warden",
            spriteNamed:preview ? "/art/"+hash+".png" : null}]});
        },{preview, hash, base64ArtPng:png.toString("base64"), sessionId:String(matchConn.gameId)});
        await expect.poll(()=>page.evaluate(()=>{
          const raw = (window as any).__lastUnityWebComponentBridgeEvent;
          const event = typeof raw === "string" ? JSON.parse(raw) : raw;
          return event?.action === "update_match_art" && event.upsertedCount;
        })).toBe(1);
        const current=await queryUnityGameState(page);
        expect(current?.lastRequestId).toBe(wardenRequestId);
        expect(current?.registeredDraftCardIds).not.toContain(hash);
      }

      const steerHandRes = await request.post(graphqlHttpUrl, {
        headers: { Authorization: `Bearer ${bearerToken}` },
        data: {
          query: `mutation SteerHand($input: SteerAuthoringMatchInput!) {
            steerAuthoringMatch(input: $input) {
              applied
              summary
            }
          }`,
          variables: {
            input: {
              sessionId: matchConn.sessionId,
              command: "DRAW_OR_INJECT_CARD",
              playerIndex: 0,
              zone: "HAND",
              cardId: "spell_nightmare_two",
            },
          },
        },
      });
      expect(steerHandRes.ok()).toBeTruthy();
      expect((await steerHandRes.json()).data.steerAuthoringMatch.applied).toBe(true);

      // Wait for JS reading Unity's internal C# GameController to observe both injected cards in HAND + Play action
      let playWardenActionIndex = -1;
      let playRepliesTo = "";
      await expect
        .poll(
          async () => {
            const st = await queryUnityGameState(page);
            if (!st) return null;
            const wardenInHand = st.localPlayer.hand.find(
              (c) => c.id === injectedWardenId
            );
            const hasNightmare = st.localPlayer.hand.some(
              (c) => c.cardId === "spell_nightmare_two" && !originalHand.has(c.id)
            );
            const playAction = wardenInHand
              ? st.legalActions.find((a) => a.sourceEntityId === wardenInHand.id)
              : undefined;
            const resolvedIdx =
              playAction?.targetActions && playAction.targetActions.length > 0
                ? playAction.targetActions[0].actionIndex
                : playAction?.actionIndex;
            if (typeof resolvedIdx === "number") {
              playWardenActionIndex = resolvedIdx;
              playRepliesTo = st.lastRequestId;
            }
            return {
              foundWarden: Boolean(wardenInHand),
              hasNightmare,
              hasLastRequestId: Boolean(st.lastRequestId && st.lastRequestId !== wardenRequestId),
              hasActionIndex: typeof resolvedIdx === "number",
              handGrew: st.localPlayer.handCount >= originalHand.size + 2,
              hasCustomRuntimeSprite: Boolean(wardenInHand?.hasCustomRuntimeSprite),
            };
          },
          { timeout: 20_000, intervals: [400] }
        )
        .toEqual({
          foundWarden: true,
          hasNightmare: true,
          hasLastRequestId: true,
          hasActionIndex: true,
          handGrew: true,
          hasCustomRuntimeSprite: true,
        });

      // Submit sendGameAction from the server via Authorization: Bearer <token> to summon Solaris Warden onto BATTLEFIELD
      const sendPlayRes = await request.post(graphqlHttpUrl, {
        headers: { Authorization: `Bearer ${bearerToken}` },
        data: {
          query: `mutation PlayWarden($actionIndex: Int!, $repliesTo: String!) {
            sendGameAction(actionIndex: $actionIndex, repliesTo: $repliesTo)
          }`,
          variables: {
            actionIndex: playWardenActionIndex,
            repliesTo: playRepliesTo,
          },
        },
      });
      expect(sendPlayRes.ok()).toBeTruthy();
      const sendPlayBody = await sendPlayRes.json();
      expect(sendPlayBody.errors).toBeUndefined();
      expect(sendPlayBody.data.sendGameAction).toBe(true);

      // Assert Unity's internal C# GameController now has Solaris Warden (6/8 Taunt Divine Shield + custom runtime sprite)
      // on BATTLEFIELD, mana spent (10 -> 6), and Nightmare in HAND
      await expect
        .poll(
          async () => {
            const st = await queryUnityGameState(page);
            if (!st) return null;
            const warden = st.localPlayer.battlefield.find(
              (m) => m.cardId === "minion_solaris_warden" || m.name === "Solaris Warden"
            );
            const hasNightmare = st.localPlayer.hand.some(
              (c) => c.cardId === "spell_nightmare_two" || c.name === "Nightmare"
            );
            if (!warden) {
              return {
                debugMissingWarden: true,
                mana: st.localPlayer.mana,
                battlefieldCount: st.localPlayer.battlefield.length,
                battlefieldNames: st.localPlayer.battlefield.map((m) => `${m.cardId}:${m.name}:${m.zone}`),
                handCount: st.localPlayer.handCount,
                playedIdx: playWardenActionIndex,
              };
            }
            return {
              wardenName: warden.name,
              attack: warden.attack,
              hp: warden.hp,
              taunt: warden.taunt,
              divineShield: warden.divineShield,
              hasCustomRuntimeSprite: warden.hasCustomRuntimeSprite,
              hasNightmare,
              manaAfterPlay: st.localPlayer.mana,
            };
          },
          { timeout: 20_000, intervals: [400] }
        )
        .toEqual({
          wardenName: "Solaris Warden",
          attack: 6,
          hp: 8,
          taunt: true,
          divineShield: true,
          hasCustomRuntimeSprite: true,
          hasNightmare: true,
          manaAfterPlay: 6,
        });

      // 7. Touch entity & submit a game action from the server via Bearer token (touchEntity + sendGameAction)
      const postSteerState = (await queryUnityGameState(page))!;
      const wardenEntity = postSteerState.localPlayer.battlefield.find(
        (m) => m.cardId === "minion_solaris_warden" || m.name === "Solaris Warden"
      )!;
      const touchRes = await request.post(graphqlHttpUrl, {
        headers: { Authorization: `Bearer ${bearerToken}` },
        data: {
          query: `mutation TouchMinion($entityId: Int!) { touchEntity(entityId: $entityId) }`,
          variables: { entityId: wardenEntity.id },
        },
      });
      expect(touchRes.ok()).toBeTruthy();
      expect((await touchRes.json()).data.touchEntity).toBe(true);

      // Also verify window.__spellsourceInspectUnityGameState() global JS helper returns the same C# state
      const globalHelperCheck = await page.evaluate(() => {
        const fn = (
          window as unknown as {
            __spellsourceInspectUnityGameState?: () => { ok: boolean; totalEntityCount: number } | null;
          }
        ).__spellsourceInspectUnityGameState;
        const res = typeof fn === "function" ? fn() : null;
        return Boolean(res && res.ok && res.totalEntityCount > 4);
      });
      expect(globalHelperCheck).toBe(true);
    } finally {
      if (bearerToken) {
        await request
          .post(`${graphqlOrigin}/graphql`, {
            headers: { Authorization: `Bearer ${bearerToken}` },
            data: { query: "mutation { concedeGame }" },
          })
          .catch(() => undefined);
      }
    }
  });
});
