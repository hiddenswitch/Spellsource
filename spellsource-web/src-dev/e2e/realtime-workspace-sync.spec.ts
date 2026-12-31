import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

const BACKEND_URL = "http://127.0.0.1:3206";

const ALICE = {
  sub: "owner-a",
  username: "alice",
  displayName: "Alice Designer",
  token: "tok-owner-a",
};

const ONE_BY_ONE_PNG_BUFFER = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
  "base64"
);

async function backendPost<T = Record<string, unknown>>(
  path: string,
  body: Record<string, unknown> = {}
): Promise<T> {
  const res = await fetch(`${BACKEND_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Backend ${path} failed (${res.status})`);
  }
  return (await res.json()) as T;
}

async function openIsolatedSession(
  browser: Browser,
  projectId: string,
  threadId: string,
  artPath: string
): Promise<{ context: BrowserContext; page: Page; restCalls: string[] }> {
  const context = await browser.newContext({
    viewport: { width: 1360, height: 860 },
  });
  const page = await context.newPage();
  const restCalls: string[] = [];

  page.on("request", (req) => {
    const url = req.url();
    if (
      url.includes("/api/authoring/") &&
      !/\/api\/authoring\/(?:uploads|card-image|layered-art|besprited(?:-widget|-ws)?)\b/.test(
        url
      )
    ) {
      restCalls.push(url);
    }
  });

  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        user: { name: ALICE.displayName, email: "alice@spellsource.test" },
        token: { sub: ALICE.sub, accessToken: ALICE.token },
        expires: "2099-01-01T00:00:00.000Z",
      },
    })
  );

  await page.route(`**${artPath}`, (route) =>
    route.fulfill({
      body: ONE_BY_ONE_PNG_BUFFER,
      contentType: "image/png",
    })
  );

  await page.goto(`/authoring/${projectId}?threadId=${threadId}`);
  await expect(page.locator("[data-workshop-composer]")).toBeVisible({ timeout: 25_000 });
  return { context, page, restCalls };
}

test.describe("Multi-Session Realtime GraphQL + Apollo Cache Sync (Playwright E2E)", () => {
  test("Apply Art and Conversations sidebar sync live across isolated browser sessions via GraphQL subscriptions with zero REST calls and zero 409 errors", async ({
    browser,
  }) => {
    const projectId = "proj-e2e-realtime-sync";
    const threadId = "thread-e2e-realtime-sync";
    const title = "Clockwork Owl Studio";
    const artHash = "c".repeat(64);
    const artUrl = `/art/${artHash}.png`;

    await backendPost("/__test/reset", {
      projectId,
      threadId,
      title,
      initialBadges: {
        A1: {
          badge: "A1",
          cardKey: "minion_clockwork_owl",
          sha256: artHash,
          artUrl,
          prompt: "Clockwork owl perched on brass gears",
          seed: 42,
          modelUri: "models:/flux3-pixel/56",
          createdAt: "2026-12-31T00:00:00Z",
        },
      },
      initialMessages: [
        {
          id: "msg-user-1",
          threadId,
          projectId,
          authorSub: ALICE.sub,
          role: "user",
          partsJson: [{ type: "text", text: "Paint Clockwork Owl and prepare assignment." }],
          status: "COMPLETE",
          createdAt: "2026-12-31T00:00:01Z",
        },
        {
          id: "msg-asst-proposal",
          threadId,
          projectId,
          authorSub: ALICE.sub,
          role: "assistant",
          partsJson: [
            {
              type: "tool-result",
              toolName: "generate_card_art_variations",
              toolCallId: "art-owl-grid-1",
              output: {
                kind: "data-artGrid",
                items: [
                  {
                    badge: "A1",
                    cardKey: "minion_clockwork_owl",
                    sha256: artHash,
                    artUrl,
                    prompt: "Clockwork owl perched on brass gears",
                  },
                ],
              },
            },
            {
              type: "tool-result",
              toolName: "upsert_cards",
              toolCallId: "proposal-owl-1",
              output: {
                kind: "data-artworkConfirmation",
                baseRevisionId: "rev-1",
                change: {
                  operation: "assign",
                  assignments: [{ source: "A1", cardKey: "minion_clockwork_owl" }],
                },
              },
            },
            {
              type: "text",
              text: "Ready to assign illustration A1 to Clockwork Owl.",
            },
          ],
          status: "COMPLETE",
          createdAt: "2026-12-31T00:00:02Z",
        },
      ],
    });

    const contexts: BrowserContext[] = [];
    try {
      // Open two completely separate browser contexts (simulating two independent devices / sessions)
      const sessionA = await openIsolatedSession(browser, projectId, threadId, artUrl);
      contexts.push(sessionA.context);
      const sessionB = await openIsolatedSession(browser, projectId, threadId, artUrl);
      contexts.push(sessionB.context);

      // 1. Both sessions initially show "Apply assignment"
      const applyBtnA = sessionA.page.getByRole("button", { name: "Apply assignment" });
      const applyBtnB = sessionB.page.getByRole("button", { name: "Apply assignment" });
      await expect(applyBtnA).toBeVisible({ timeout: 15_000 });
      await expect(applyBtnB).toBeVisible({ timeout: 15_000 });

      // 2. Session A clicks "Apply assignment" -> Session B updates LIVE via authoringWorkspaceUpdated!
      await applyBtnA.click();
      await expect(
        sessionA.page.getByText("Artwork assigned to the saved cards.")
      ).toBeVisible({ timeout: 15_000 });

      // Session B automatically hides Apply assignment and renders applied confirmation without reload or 409!
      await expect(
        sessionB.page.getByText("Artwork assigned to the saved cards.")
      ).toBeVisible({ timeout: 15_000 });
      await expect(applyBtnB).toHaveCount(0);
      await expect(
        sessionB.page.locator("main [role='alert']")
      ).toHaveCount(0);

      // 3. Conversations sidebar syncs live across sessions (create, rename, archive)
      const ensureSidebarOpen = async (page: Page) => {
        const nav = page.getByRole("navigation", { name: "Chats" });
        if (!(await nav.isVisible())) {
          await page.getByRole("button", { name: "Open sidebar" }).click();
        }
        await expect(nav).toBeVisible();
        return nav;
      };

      const sidebarA = await ensureSidebarOpen(sessionA.page);
      const sidebarB = await ensureSidebarOpen(sessionB.page);
      await expect(sidebarA).toContainText("Clockwork Owl Studio");
      await expect(sidebarB).toContainText("Clockwork Owl Studio");

      // Session A creates a second conversation via GraphQL CreateAuthoringThread
      const createdThreadRes = await fetch(`${BACKEND_URL}/graphql`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${ALICE.token}`,
        },
        body: JSON.stringify({
          operationName: "CreateAuthoringThread",
          query:
            "mutation CreateAuthoringThread($projectId: ID!, $title: String) { createAuthoringThread(projectId: $projectId, title: $title) { id title } }",
          variables: { projectId, title: "Balance Pass Thread" },
        }),
      });
      const createdThreadJson = (await createdThreadRes.json()) as {
        data: { createAuthoringThread: { id: string; title: string } };
      };
      const secondThreadId = createdThreadJson.data.createAuthoringThread.id;

      // Session B's sidebar receives authoringConversationsUpdated live without page reload!
      await expect(sidebarB).toContainText("Balance Pass Thread", { timeout: 15_000 });
      await expect(sidebarA).toContainText("Balance Pass Thread", { timeout: 15_000 });

      // Session A renames the conversation via UI menu -> Session B's sidebar updates live!
      const rowMenuBtnA = sidebarA.getByRole("button", {
        name: "Actions for Balance Pass Thread",
      });
      await rowMenuBtnA.click();
      await sessionA.page.getByTestId("conversation-rename-btn").click();
      const renameInput = sidebarA.getByTestId("conversation-rename-input");
      await renameInput.fill("Mech Synergy Balance");
      await renameInput.press("Enter");

      await expect(sidebarA).toContainText("Mech Synergy Balance", { timeout: 15_000 });
      await expect(sidebarB).toContainText("Mech Synergy Balance", { timeout: 15_000 });

      // Session A archives the second thread -> disappears live from Session B's sidebar!
      await fetch(`${BACKEND_URL}/graphql`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${ALICE.token}`,
        },
        body: JSON.stringify({
          operationName: "ArchiveAuthoringThread",
          query:
            "mutation ArchiveAuthoringThread($threadId: ID!, $projectId: ID) { archiveAuthoringThread(threadId: $threadId, projectId: $projectId) { id isArchived } }",
          variables: { threadId: secondThreadId, projectId },
        }),
      });

      await expect(sidebarB).not.toContainText("Mech Synergy Balance", { timeout: 15_000 });
      await expect(sidebarA).not.toContainText("Mech Synergy Balance", { timeout: 15_000 });

      // Zero legacy /api/authoring/* JSON REST requests were issued in either browser session!
      expect(sessionA.restCalls).toEqual([]);
      expect(sessionB.restCalls).toEqual([]);
    } finally {
      for (const ctx of contexts) {
        await ctx.close().catch(() => undefined);
      }
    }
  });

  test("recovers from 'Could not load conversations.' when pressing Retry after session refresh or transient failure, and offers Sign in on RefreshAccessTokenError", async ({
    browser,
  }) => {
    const projectId = "proj-e2e-retry-conv";
    const threadId = "thread-e2e-retry-conv";
    await backendPost("/__test/reset", {
      projectId,
      threadId,
      title: "Recovered Workshop Thread",
      initialMessages: [],
    });

    // 1. Initial load hits a failure with an expired token -> pressing Retry refreshes /api/auth/session and loads conversations
    const retryContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const sessionExpiredContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    try {
      const page = await retryContext.newPage();
      let sessionRefreshed = false;
      let sessionCalls = 0;

      await page.route("**/api/auth/session*", async (route) => {
        sessionCalls += 1;
        if (sessionCalls >= 2) {
          sessionRefreshed = true;
        }
        await route.fulfill({
          json: {
            user: { name: ALICE.displayName, email: "alice@spellsource.test" },
            token: {
              sub: ALICE.sub,
              accessToken: sessionRefreshed ? ALICE.token : "stale-unusable-token",
            },
            expires: "2099-01-01T00:00:00.000Z",
          },
        });
      });

      await page.route("**/graphql", async (route) => {
        const auth = route.request().headers()["authorization"] ?? "";
        const bodyText = route.request().postData() ?? "";
        if (bodyText.includes("AuthoringConversations") && auth !== `Bearer ${ALICE.token}`) {
          await route.fulfill({
            status: 502,
            contentType: "application/json",
            body: JSON.stringify({ errors: [{ message: "Gateway restarting" }] }),
          });
          return;
        }
        await route.continue();
      });

      await page.goto("/authoring");
      const alert = page.locator("div[role='alert']");
      await expect(alert).toContainText("Could not load conversations.", { timeout: 15_000 });

      await alert.getByRole("button", { name: "Retry" }).click();
      await expect(alert).toHaveCount(0, { timeout: 15_000 });

      const nav = page.getByRole("navigation", { name: "Chats" });
      if (!(await nav.isVisible())) {
        await page.getByRole("button", { name: "Open sidebar" }).click();
      }
      await expect(nav).toContainText("Recovered Workshop Thread", { timeout: 15_000 });

      // 2. Unrefreshable session (RefreshAccessTokenError) prompts Sign in instead of a dead Retry button
      const expiredPage = await sessionExpiredContext.newPage();
      await expiredPage.route("**/api/auth/session*", (route) =>
        route.fulfill({
          json: {
            user: { name: ALICE.displayName },
            token: { sub: ALICE.sub, error: "RefreshAccessTokenError" },
            expires: "2099-01-01T00:00:00.000Z",
          },
        })
      );

      await expiredPage.goto("/authoring");
      const expiredAlert = expiredPage.locator("div[role='alert']");
      await expect(expiredAlert).toContainText("Your session expired.", { timeout: 15_000 });
      await expect(expiredAlert.getByRole("button", { name: "Sign in" })).toBeVisible();
      await expect(expiredAlert).not.toContainText("Could not load conversations.");
    } finally {
      await retryContext.close().catch(() => undefined);
      await sessionExpiredContext.close().catch(() => undefined);
    }
  });
});
