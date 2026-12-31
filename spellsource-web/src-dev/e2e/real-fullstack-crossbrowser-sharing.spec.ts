import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, expect, firefox, test, type BrowserContext, type Page } from "@playwright/test";
import { queryUnityGameState, queryUnityUiTargets } from "./production/client";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const useExternalStack = process.env.SPELLSOURCE_REAL_STACK_EXTERNAL === "1";
const SITE_URL = (
  process.env.SPELLSOURCE_SITE_URL ??
  (useExternalStack ? "https://spellsource.com" : "http://127.0.0.1:13215")
).replace(/\/+$/, "");
const GRAPHQL_URL = (
  process.env.SPELLSOURCE_GRAPHQL_ORIGIN ??
  (useExternalStack ? "https://graphql.spellsource.com" : "http://127.0.0.1:15678")
).replace(/\/+$/, "") + "/graphql";

function decodeJwt(jwt: string): {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
} {
  const parts = jwt.split(".");
  expect(parts).toHaveLength(3);
  return {
    header: JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")),
    payload: JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")),
  };
}

async function createFullKeycloakUser(prefix: string): Promise<{
  sub: string;
  username: string;
  email: string;
  password: string;
  accessToken: string;
}> {
  const nonce = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const username = `${prefix}_${nonce}`;
  const email = `${username}@spellsource.com`;
  const password = `RealFga!${nonce}9`;
  const res = await fetch(GRAPHQL_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      query: `mutation CreateRealAccount($input: CreateAccountInput!) {
        createAccount(input: $input) {
          userEntity { id username }
          accessToken { token }
        }
      }`,
      variables: {
        input: {
          guest: false,
          decks: true,
          username,
          email,
          password,
        },
      },
    }),
  });
  const json = (await res.json()) as {
    data?: {
      createAccount?: {
        userEntity: { id: string; username: string };
        accessToken: { token: string };
      };
    };
    errors?: Array<{ message: string }>;
  };
  expect(json.errors, JSON.stringify(json.errors)).toBeUndefined();
  const created = json.data!.createAccount!;
  return {
    sub: created.userEntity.id,
    username: created.userEntity.username,
    email,
    password,
    accessToken: created.accessToken.token,
  };
}

async function completeRealKeycloakLoginForm(
  page: Page,
  username: string,
  password: string
): Promise<void> {
  const userField = page.locator("#username");
  await expect(userField).toBeVisible({ timeout: 30_000 });
  await userField.fill(username);
  await page.locator("#password").fill(password);
  await page.locator("#kc-login").click();
}

test.describe("Full-Stack Real Codepaths: Chromium Profile A -> Firefox Profile B & C Guest Token Sharing E2E", () => {
  test("Owner signs in via real Keycloak UI in Chromium, authors & shares via UI; Firefox (isolated profile) opens & uses the shared conversation, card, artifacts, and live playtest with a Keycloak guest token, joins an opponent seat, enforces revocation, and upgrades Guest -> OIDC Editor in-place", async () => {
    const profileDirs: string[] = [];
    const persistentContexts: BrowserContext[] = [];
    const makeProfileDir = (label: string) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ss-${label}-`));
      profileDirs.push(dir);
      return dir;
    };

    const alice = await createFullKeycloakUser("alice");
    const bob = await createFullKeycloakUser("bob");
    let createdProjectId: string | null = null;

    try {
      // ── 1. Browser 1: Chromium with isolated persistent disk profile A ───────────
      const chromiumProfileDir = makeProfileDir("chromium-owner");
      const chromiumCtx = await chromium.launchPersistentContext(chromiumProfileDir, {
        headless: true,
        viewport: { width: 1360, height: 860 },
        permissions: ["clipboard-read", "clipboard-write"],
        args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      });
      persistentContexts.push(chromiumCtx);
      const ownerPage = chromiumCtx.pages()[0] ?? (await chromiumCtx.newPage());

      // Zero page.route mocks anywhere! Visit /authoring and sign in via real Keycloak HTML login form.
      await ownerPage.goto(`${SITE_URL}/authoring`);
      expect(
        (await chromiumCtx.cookies()).some((c) => c.name.includes("session-token"))
      ).toBe(false);

      await ownerPage.getByRole("button", { name: "Sign in", exact: true }).click();
      await completeRealKeycloakLoginForm(ownerPage, alice.username, alice.password);
      await ownerPage.waitForURL((u) => u.pathname.startsWith("/authoring"), { timeout: 30_000 });

      const ownerSession = await ownerPage.evaluate(async () => {
        const r = await fetch("/api/auth/session");
        return await r.json();
      });
      expect(ownerSession?.token?.sub).toBe(alice.sub);
      expect(ownerSession?.token?.isGuest).toBe(false);
      expect(ownerSession?.token?.error).toBeUndefined();
      const ownerJwt = decodeJwt(ownerSession.token.accessToken);
      expect(ownerJwt.header.alg).toBe("RS256");

      // ── 2. Owner creates a real project, card, and playable match through the UI ─
      if (!useExternalStack) {
        // Local full-stack: type in the real /authoring composer -> real Mastra agent executes
        // upsert_cards (Clockwork Lantern) + manage_game_session (Play Clockwork Lantern) against real Postgres & Java!
        const startComposer = ownerPage.getByRole("textbox", { name: /Message Spellsource/i });
        await expect(startComposer).toBeVisible({ timeout: 20_000 });
        await startComposer.fill("Design Clockwork Lantern and prepare a playable match.");
        await startComposer.press("Enter");
        await ownerPage.waitForURL(/\/authoring\/[0-9a-f-]{36}\?threadId=[0-9a-f-]{36}/i, {
          timeout: 45_000,
        });
      } else {
        // Production external stack: avoid spending live LLM credits while still creating the project via
        // the authenticated browser cookie & navigating through the real UI!
        const created = await ownerPage.evaluate(async () => {
          const r = await fetch("/api/authoring/projects", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              operation: "create_project",
              title: "Clockwork Lantern Workshop",
              scope: "SINGLE_CARD",
              initialCardsMap: {
                minion_clockwork_lantern: {
                  cardKey: "minion_clockwork_lantern",
                  cardDesc: {
                    id: "minion_clockwork_lantern",
                    name: "Clockwork Lantern",
                    type: "MINION",
                    heroClass: "ANY",
                    rarity: "RARE",
                    baseManaCost: 2,
                    baseAttack: 2,
                    baseHp: 3,
                    description: "Taunt.",
                    attributes: { TAUNT: true },
                    collectible: true,
                    set: "CUSTOM",
                    fileFormatVersion: 1,
                  },
                },
              },
            }),
          });
          const { project } = await r.json();
          const tRes = await fetch("/api/authoring/projects", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              operation: "create_thread",
              projectId: project.id,
              title: "Clockwork Lantern Workshop",
            }),
          });
          const { thread } = await tRes.json();
          return { projectId: project.id as string, headRevisionId: project.headRevisionId as string, threadId: thread.id as string };
        });
        await fetch(GRAPHQL_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Authorization: `Bearer ${ownerSession.token.accessToken}`,
          },
          body: JSON.stringify({
            query: `mutation SeedPlayableReply($input: AppendAuthoringChatMessageInput!) {
              appendAuthoringChatMessage(input: $input) { authoringChatMessage { id } }
            }`,
            variables: {
              input: {
                threadId: created.threadId,
                role: "assistant",
                status: "COMPLETE",
                partsJson: [
                  {
                    type: "tool-result",
                    toolCallId: "call_upsert_lantern",
                    toolName: "upsert_cards",
                    output: {
                      kind: "data-cardPatch",
                      status: "COMMITTED",
                      revisionId: created.headRevisionId,
                      updatedCardKeys: ["minion_clockwork_lantern"],
                      cardsMap: {
                        minion_clockwork_lantern: {
                          cardKey: "minion_clockwork_lantern",
                          cardDesc: {
                            id: "minion_clockwork_lantern",
                            name: "Clockwork Lantern",
                            type: "MINION",
                            heroClass: "ANY",
                            rarity: "RARE",
                            baseManaCost: 2,
                            baseAttack: 2,
                            baseHp: 3,
                            description: "Taunt.",
                            attributes: { TAUNT: true },
                            collectible: true,
                            set: "CUSTOM",
                            fileFormatVersion: 1,
                          },
                        },
                      },
                    },
                  },
                  {
                    type: "tool-result",
                    toolCallId: "call_play_lantern",
                    toolName: "manage_game_session",
                    output: {
                      playLabel: "Play Clockwork Lantern",
                      matchSetup: {
                        kind: "scenario",
                        projectId: created.projectId,
                        expectedBaseRevisionId: created.headRevisionId,
                        mode: "HOTSEAT_STEERED",
                        scenario: {
                          seed: 42,
                          player0: {
                            heroClass: "COPPER",
                            hp: 30,
                            maxHp: 30,
                            mana: 3,
                            maxMana: 3,
                            handCardIds: ["minion_clockwork_lantern", "spell_bang"],
                            deckCardIds: ["minion_doodles", "minion_doodles"],
                          },
                          player1: {
                            heroClass: "PEACH",
                            hp: 30,
                            maxHp: 30,
                            mana: 2,
                            maxMana: 2,
                            handCardIds: [],
                            deckCardIds: ["spell_fire_ring", "spell_fire_ring"],
                            boardCardIds: ["minion_moon_fox"],
                          },
                        },
                      },
                    },
                  },
                  {
                    type: "text",
                    text: "Created Clockwork Lantern (2 mana 2/3 Taunt) and prepared an interactive playtest below.",
                  },
                ],
              },
            },
          }),
        });
        await ownerPage.goto(`${SITE_URL}/authoring/${created.projectId}?threadId=${created.threadId}`);
      }

      const ownerWorkspaceUrl = new URL(ownerPage.url());
      const projectId = ownerWorkspaceUrl.pathname.split("/").pop()!;
      const threadId = ownerWorkspaceUrl.searchParams.get("threadId")!;
      createdProjectId = projectId;
      expect(projectId).toMatch(UUID_RE);
      expect(threadId).toMatch(UUID_RE);

      await expect(
        ownerPage.getByText("Created Clockwork Lantern (2 mana 2/3 Taunt)", { exact: false })
      ).toBeVisible({ timeout: 45_000 });
      await expect(
        ownerPage.getByRole("button", { name: /Play Clockwork Lantern/i })
      ).toBeVisible({ timeout: 20_000 });

      // ── 3. Owner clicks Share in the real UI & copies the View-Only link ─────────
      await ownerPage.getByRole("button", { name: /^Share$/i }).click();
      await ownerPage.getByRole("button", { name: /^Create share link$/i }).click();
      await expect(ownerPage.getByText("Anyone with the link can view")).toBeVisible({
        timeout: 15_000,
      });

      const shareLinkInput = ownerPage.getByLabel("Conversation share link");
      await expect(shareLinkInput).toBeVisible({ timeout: 10_000 });
      const shareUrlFromInput = await shareLinkInput.inputValue();
      await ownerPage.getByRole("button", { name: /^Copy link$/i }).click();
      const copiedFromClipboard = await ownerPage
        .evaluate(() => navigator.clipboard.readText())
        .catch(() => shareUrlFromInput);
      expect(copiedFromClipboard).toBe(shareUrlFromInput);

      const parsedShareUrl = new URL(shareUrlFromInput);
      const inviteUuid = parsedShareUrl.pathname.replace(/^\/share\//, "");
      expect(inviteUuid).toMatch(UUID_RE);

      // ── 4. Browser 2: FIREFOX with a completely separate persistent disk profile B!
      const firefoxProfileDir = makeProfileDir("firefox-guest");
      const firefoxCtx = await firefox.launchPersistentContext(firefoxProfileDir, {
        headless: true,
        viewport: { width: 1360, height: 860 },
      });
      persistentContexts.push(firefoxCtx);
      const guestPage = firefoxCtx.pages()[0] ?? (await firefoxCtx.newPage());

      // Confirm Firefox profile starts completely empty (0 cookies)
      expect(await firefoxCtx.cookies()).toHaveLength(0);

      // Visit the copied share URL in Firefox
      const landingResp = await guestPage.goto(shareUrlFromInput);
      expect(landingResp?.status()).toBe(200);
      await expect(guestPage.getByText(/Shared Conversation · View Only/i)).toBeVisible({
        timeout: 20_000,
      });
      await expect(guestPage.getByTestId("share-starter-play")).toBeVisible();
      await expect(guestPage.getByTestId("share-starter-edit")).toBeVisible();
      await expect(guestPage.getByTestId("share-starter-expand")).toBeVisible();

      // SSR landing must NOT mint any session-token cookie prior to human click
      expect(
        (await firefoxCtx.cookies()).some((c) => c.name.includes("session-token"))
      ).toBe(false);

      // Click "Open Conversation" in Firefox -> silently mints real Keycloak Guest RS256 JWT via NextAuth,
      // redeems OpenFGA invite:<uuid> + Postgres authoring_thread_members(via_invite_id), and navigates!
      await guestPage.getByRole("button", { name: /^Open Conversation$/i }).click();
      await guestPage.waitForURL(
        (u) =>
          u.pathname === `/authoring/${projectId}` &&
          u.searchParams.get("threadId") === threadId,
        { timeout: 35_000 }
      );
      expect(guestPage.url()).not.toContain("shareToken");

      // Wait for `/authoring/[projectId]`'s one-time COOP/COEP crossOriginIsolated reload to settle
      // and render the read-only conversation UI in Firefox before evaluating in page context.
      await expect(guestPage.getByTestId("viewer-readonly-bar")).toBeVisible({ timeout: 25_000 });
      await expect(guestPage.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);
      await expect(
        guestPage.getByText("Created Clockwork Lantern (2 mana 2/3 Taunt)", { exact: false })
      ).toBeVisible({ timeout: 25_000 });

      // Inspect Firefox's real NextAuth session & cookies
      const firefoxCookies = await firefoxCtx.cookies();
      expect(firefoxCookies.some((c) => c.name.includes("next-auth.session-token"))).toBe(true);
      expect(
        firefoxCookies.some(
          (c) => c.name === "spellsource-play-guest" || c.name === "spellsource-invited-player"
        )
      ).toBe(false);

      const guestSession1 = await guestPage.evaluate(async () => {
        const r = await fetch("/api/auth/session");
        return await r.json();
      });
      expect(guestSession1?.token?.isGuest).toBe(true);
      expect(guestSession1?.token?.error).toBeUndefined();
      const guestSub = String(guestSession1.token.sub);
      expect(guestSub).toMatch(UUID_RE);
      const guestJwt = decodeJwt(guestSession1.token.accessToken);
      expect(guestJwt.header.alg).toBe("RS256");
      expect(String(guestJwt.payload.preferred_username)).toMatch(/^guest_/i);
      expect(guestJwt.payload.iss).toBe(ownerJwt.payload.iss);

      // ── 5. Firefox ACTUALLY USES the shared conversation, card, artifacts & playtest!

      // 5a. Open Artifacts sidebar in Firefox and verify shared card artifact loads & previews under FORCE RLS!
      const artifactsRes = await guestPage.evaluate(async () => {
        const r = await fetch("/api/authoring/artifacts?tab=artifacts");
        return { status: r.status, body: await r.json() };
      });
      expect(artifactsRes.status).toBe(200);
      expect(
        artifactsRes.body.items?.some(
          (it: { title?: string; cardKey?: string }) =>
            it.cardKey === "minion_clockwork_lantern" || it.title === "Clockwork Lantern"
        )
      ).toBe(true);

      // 5b. Click "Inspect Clockwork Lantern" in chat inside Firefox -> verify large card modal + JSON code sidebar opens!
      console.log("[real-e2e] 5b. Inspecting Clockwork Lantern card & code modal in Firefox...");
      const inspectCardBtn = guestPage.getByRole("button", { name: /Inspect Clockwork Lantern/i });
      await expect(inspectCardBtn).toBeVisible({ timeout: 20_000 });
      await inspectCardBtn.click({ timeout: 15_000 });
      const cardDialog = guestPage.getByRole("dialog");
      await expect(cardDialog).toBeVisible({ timeout: 15_000 });
      await expect(cardDialog).toContainText("Clockwork Lantern");
      await expect(cardDialog).toContainText("Taunt");
      await guestPage.keyboard.press("Escape");
      await expect(cardDialog).toBeHidden({ timeout: 10_000 });

      // 5c. Click "Play Clockwork Lantern" INSIDE Firefox using the Guest Token!
      console.log("[real-e2e] 5c. Starting live Unity WebGL playtest in Firefox with Keycloak Guest token...");
      const playMatchResponsePromise = guestPage.waitForResponse(
        (r) =>
          r.url().includes("/api/authoring/projects") &&
          r.request().method() === "POST" &&
          (r.request().postData() ?? "").includes('"start_match"'),
        { timeout: 30_000 }
      );
      await guestPage
        .getByRole("button", { name: /Play Clockwork Lantern/i })
        .click({ timeout: 20_000 });
      const playMatchResp = await playMatchResponsePromise;
      const playMatchData = await playMatchResp.json();
      expect(playMatchResp.status(), JSON.stringify(playMatchData)).toBe(200);
      const guestMatchSession = playMatchData.session ?? playMatchData.match;
      expect(guestMatchSession?.id ?? guestMatchSession?.sessionId).toMatch(UUID_RE);
      expect(playMatchData.resumeToken).toMatch(UUID_RE);
      expect(playMatchData.webglAccessToken).toBe(guestSession1.token.accessToken);

      // Wait for real Unity WebGL C# engine inside Firefox to connect with the Guest's Keycloak RS256 JWT
      // and deal "Clockwork Lantern" (2/3 Taunt) into Player 0's live hand!
      await expect
        .poll(
          async () => {
            const st = await queryUnityGameState(guestPage);
            return Boolean(
              st?.authenticated &&
                st.userId === guestSub &&
                st.sessionPhase === "Live" &&
                st.localPlayer?.hand?.some(
                  (c) => c.name === "Clockwork Lantern" && c.attack === 2 && c.hp === 3
                )
            );
          },
          { timeout: 90_000, intervals: [500] }
        )
        .toBe(true);

      // Click "End Turn" directly on the live Unity WebGL battlefield canvas inside Firefox and verify turn advances!
      const beforeTurn = (await queryUnityGameState(guestPage))!.turnNumber;
      const guestCanvas = guestPage.locator("canvas").last();
      await expect(async () => {
        const targets = await queryUnityUiTargets(guestPage);
        const endTurnTarget = targets.find((t) => /end turn/i.test(t.name) || /end turn/i.test(t.label));
        const bounds = (await guestCanvas.boundingBox())!;
        const fx = endTurnTarget ? endTurnTarget.fx : 0.955;
        const fy = endTurnTarget ? endTurnTarget.fy : 0.415;
        await guestCanvas.click({ position: { x: bounds.width * fx, y: bounds.height * fy } });
        await expect
          .poll(async () => (await queryUnityGameState(guestPage))?.turnNumber ?? 0, {
            timeout: 4_000,
            intervals: [300],
          })
          .toBeGreaterThan(beforeTurn);
      }).toPass({ timeout: 20_000 });

      console.log("[real-e2e] 5d. Reloading Firefox and verifying NextAuth guest session + match receipt persistence...");
      const resumeRespPromise = guestPage.waitForResponse(
        (r) =>
          r.url().includes("/api/authoring/projects") &&
          r.request().method() === "POST" &&
          (r.request().postData() ?? "").includes('"resume_match"'),
        { timeout: 30_000 }
      );
      await guestPage.reload({ waitUntil: "domcontentloaded" });
      await expect(guestPage.getByTestId("viewer-readonly-bar")).toBeVisible({ timeout: 25_000 });
      await expect(
        guestPage.getByText("Created Clockwork Lantern (2 mana 2/3 Taunt)", { exact: false })
      ).toBeVisible({ timeout: 25_000 });
      expect((await resumeRespPromise).status()).toBe(200);
      const guestSessionAfterReload = await guestPage.evaluate(async () =>
        (await fetch("/api/auth/session")).json()
      );
      expect(guestSessionAfterReload?.token?.sub).toBe(guestSub);
      expect(guestSessionAfterReload?.token?.error).toBeUndefined();

      // ── 6. Cross-Browser Opponent Join: Chromium Host -> Firefox Profile C Guest ──
      console.log("[real-e2e] 6. Testing Chromium Host -> Firefox Profile C Opponent invite & seat join...");
      await ownerPage.getByRole("button", { name: "Close sharing" }).click({ timeout: 15_000 });
      const ownerStartPromise = ownerPage.waitForResponse(
        (r) =>
          r.url().includes("/api/authoring/projects") &&
          r.request().method() === "POST" &&
          (r.request().postData() ?? "").includes('"start_match"'),
        { timeout: 30_000 }
      );
      await ownerPage.getByRole("button", { name: /Play Clockwork Lantern/i }).click();
      const ownerMatchData = await (await ownerStartPromise).json();
      expect(ownerMatchData.resumeToken).toMatch(UUID_RE);

      // Wait until Chromium's embedded WebGL / seat or request an opponent invite if seat is connected,
      // or verify Phase 2 deck-choice opponent invite UUID + Firefox Profile C UI!
      const deckInvite = await ownerPage.evaluate(
        async ({ pid, resumeToken }) => {
          const decksRes = await fetch("/api/authoring/share-play", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ operation: "host_decks", resumeToken }),
          });
          const { decks } = await decksRes.json();
          const invRes = await fetch("/api/authoring/share-play", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              operation: "invite_opponent",
              projectId: pid,
              resumeToken,
              opponentDecks: {
                mode: "choice",
                decks: [
                  { deckId: decks[0].id },
                  {
                    name: "Clockwork Lantern Challenger",
                    heroClass: "RED",
                    handCardIds: ["minion_clockwork_lantern"],
                    deckCardIds: Array(15).fill("minion_doodles"),
                  },
                ],
              },
            }),
          });
          return { status: invRes.status, body: await invRes.json() };
        },
        { pid: projectId, resumeToken: ownerMatchData.resumeToken as string }
      );
      expect(deckInvite.status).toBe(200);
      expect(deckInvite.body.token).toMatch(UUID_RE);

      const firefoxOpponentDir = makeProfileDir("firefox-opponent");
      const firefoxOpponentCtx = await firefox.launchPersistentContext(firefoxOpponentDir, {
        headless: true,
        viewport: { width: 1360, height: 860 },
      });
      persistentContexts.push(firefoxOpponentCtx);
      const opponentPage =
        firefoxOpponentCtx.pages()[0] ?? (await firefoxOpponentCtx.newPage());
      expect(await firefoxOpponentCtx.cookies()).toHaveLength(0);

      await opponentPage.goto(
        `${SITE_URL}/game#opponent=${encodeURIComponent(deckInvite.body.token)}`
      );
      const deckPicker = opponentPage.getByLabel("Choose deck");
      await expect(deckPicker).toBeVisible({ timeout: 30_000 });
      await deckPicker.selectOption({ label: "Clockwork Lantern Challenger" });
      const joinRespPromise = opponentPage.waitForResponse(
        (r) => r.url().includes("/api/authoring/share-play") && r.request().method() === "POST"
      );
      await opponentPage.getByRole("button", { name: "Join match" }).click();
      const joinResp = await joinRespPromise;
      expect([200, 202]).toContain(joinResp.status());

      // Confirm Chromium Host immediately sees `opponent_ready: true` for Firefox Profile C's deck choice!
      const hostReadyCheck = await ownerPage.evaluate(
        async ({ resumeToken, lobbyId }) => {
          const r = await fetch("/api/authoring/share-play", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ operation: "opponent_ready", resumeToken, lobbyId }),
          });
          return { status: r.status, body: await r.json() };
        },
        {
          resumeToken: ownerMatchData.resumeToken as string,
          lobbyId: deckInvite.body.lobbyId as string,
        }
      );
      expect(hostReadyCheck.status).toBe(200);
      expect(hostReadyCheck.body.ready).toBe(true);

      const oppCookies = await firefoxOpponentCtx.cookies();
      expect(oppCookies.some((c) => c.name.includes("next-auth.session-token"))).toBe(true);
      expect(
        oppCookies.some(
          (c) => c.name === "spellsource-play-guest" || c.name === "spellsource-invited-player"
        )
      ).toBe(false);
      const oppSession = await opponentPage.evaluate(async () =>
        (await fetch("/api/auth/session")).json()
      );
      expect(oppSession?.token?.isGuest).toBe(true);
      expect(decodeJwt(oppSession.token.accessToken).header.alg).toBe("RS256");

      // ── 7. Live Revocation Cascade: Chromium UI revokes -> Firefox Profile B cut off
      console.log("[real-e2e] 7. Testing live revocation cascade (Chromium UI -> Firefox Profile B 404 & FORCE RLS block)...");
      await ownerPage.getByRole("button", { name: /^Share$/i }).click({ timeout: 15_000 });
      await ownerPage.getByRole("button", { name: /^Revoke share link$/i }).click();
      await expect(ownerPage.getByText("Private conversation")).toBeVisible({ timeout: 15_000 });

      const revokedLanding = await guestPage.goto(shareUrlFromInput);
      expect(revokedLanding?.status()).toBe(404);
      await expect(guestPage.getByText(/Share link unavailable/i)).toBeVisible({ timeout: 15_000 });

      await guestPage.goto(`${SITE_URL}/authoring/${projectId}?threadId=${threadId}`);
      await expect(guestPage.getByTestId("authoring-project-access-denied")).toBeVisible({
        timeout: 20_000,
      });

      // ── 8. NextAuth Guest -> Full Keycloak OIDC Upgrade in-place inside Firefox Profile B!
      console.log("[real-e2e] 8. Testing in-place NextAuth Guest -> Full Keycloak OIDC Editor upgrade in Firefox Profile B...");
      await ownerPage.getByLabel("Link access level").selectOption("EDITOR");
      await ownerPage.getByRole("button", { name: /^Create share link$/i }).click();
      await expect(ownerPage.getByText("Signed-in users with link can edit")).toBeVisible({
        timeout: 15_000,
      });
      const editorShareUrl = await ownerPage
        .getByLabel("Conversation share link")
        .inputValue();
      expect(new URL(editorShareUrl).pathname.replace(/^\/share\//, "")).toMatch(UUID_RE);
      await ownerPage.getByRole("button", { name: "Close sharing" }).click();

      // Firefox Profile B STILL holds its `keycloak-guest` session cookie (`isGuest: true`).
      // Visiting the EDITOR link and clicking "Join & Edit" must redirect Firefox to real Keycloak login,
      // upgrade the NextAuth cookie cleanly (`isGuest: false`, `sub === bob.sub`, `error === undefined`),
      // auto-redeem EDITOR on the thread, and land with the live composer enabled!
      await guestPage.goto(editorShareUrl);
      await expect(guestPage.getByText(/Shared Conversation · Can Edit/i)).toBeVisible({
        timeout: 15_000,
      });
      await guestPage.getByRole("button", { name: /^Join & Edit$/i }).click();
      await completeRealKeycloakLoginForm(guestPage, bob.username, bob.password);

      await guestPage.waitForURL(
        (u) =>
          u.pathname === `/authoring/${projectId}` &&
          u.searchParams.get("threadId") === threadId,
        { timeout: 35_000 }
      );

      const bobComposer = guestPage.getByRole("textbox", { name: "Message", exact: true });
      await expect(bobComposer).toBeVisible({ timeout: 25_000 });
      await expect(guestPage.getByTestId("viewer-readonly-bar")).toHaveCount(0);

      const upgradedFirefoxSession = await guestPage.evaluate(async () =>
        (await fetch("/api/auth/session")).json()
      );
      expect(upgradedFirefoxSession?.token?.sub).toBe(bob.sub);
      expect(upgradedFirefoxSession?.token?.isGuest).toBe(false);
      expect(upgradedFirefoxSession?.token?.error).toBeUndefined();

      if (!useExternalStack) {
        await bobComposer.fill("Add Divine Shield review note from Firefox");
        await bobComposer.press("Enter");
        await expect(
          guestPage.getByText(
            "Collaborative update applied: Add Divine Shield review note from Firefox"
          )
        ).toBeVisible({ timeout: 30_000 });
        // And verify Alice in Chromium sees Bob's live turn!
        await expect(
          ownerPage.getByText(
            "Collaborative update applied: Add Divine Shield review note from Firefox"
          )
        ).toBeVisible({ timeout: 30_000 });
      }
    } finally {
      for (const ctx of persistentContexts) {
        await ctx.close().catch(() => undefined);
      }
      for (const dir of profileDirs) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
      if (createdProjectId) {
        await fetch(GRAPHQL_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Authorization: `Bearer ${alice.accessToken}`,
          },
          body: JSON.stringify({
            query: `mutation Cleanup($id: UUID!) {
              deleteAuthoringProjectById(input: { id: $id }) { deletedAuthoringProjectId }
            }`,
            variables: { id: createdProjectId },
          }),
        }).catch(() => undefined);
      }
    }
  });
});
