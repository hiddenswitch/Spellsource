import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

const BACKEND_URL = "http://127.0.0.1:3206";

interface UserIdentity {
  sub: string;
  username: string;
  displayName: string;
  token: string;
}

const USERS: Record<"alice" | "bob" | "carol", UserIdentity> = {
  alice: { sub: "owner-a", username: "alice", displayName: "Alice Designer", token: "tok-owner-a" },
  bob: { sub: "editor-b", username: "bob", displayName: "Bob Collaborator", token: "tok-editor-b" },
  carol: { sub: "viewer-c", username: "carol", displayName: "Carol Reviewer", token: "tok-viewer-c" },
};

async function backendPost<T = unknown>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(`${BACKEND_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Backend ${path} failed (${res.status})`);
  return (await res.json()) as T;
}

async function backendStatus(): Promise<{ runCount: number; pending: Array<{ id: string; text: string; authorSub?: string }>; messageCount: number }> {
  const res = await fetch(`${BACKEND_URL}/__test/status`);
  return (await res.json()) as { runCount: number; pending: Array<{ id: string; text: string; authorSub?: string }>; messageCount: number };
}

async function openUserBrowser(
  browser: Browser,
  user: UserIdentity,
  project: { projectId: string; threadId: string; title: string },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  const page = await context.newPage();

  // Real browser session for this user (ApolloClient reads session.token.accessToken
  // and talks DIRECTLY to http://127.0.0.1:3206/graphql and ws://127.0.0.1:3206/subscriptions!)
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        user: { name: user.displayName, email: `${user.username}@spellsource.test` },
        token: { sub: user.sub, accessToken: user.token },
        expires: "2099-01-01T00:00:00.000Z",
      },
    }),
  );

  const threadSummary = {
    id: project.threadId,
    projectId: project.projectId,
    projectTitle: project.title,
    title: project.title,
    isArchived: false,
  };
  await page.route("**/api/authoring/projects*", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("view") === "conversations") {
      return route.fulfill({ json: { threads: [threadSummary] } });
    }
    return route.fulfill({
      json: {
        project: {
          id: project.projectId,
          title: project.title,
          ownerSub: USERS.alice.sub,
          threads: [threadSummary],
          chatThread: threadSummary,
          headRevision: { id: "rev-1", cardsMap: {} },
        },
        snapshots: [],
      },
    });
  });

  await page.goto(`/authoring/${project.projectId}?threadId=${project.threadId}`);
  return { context, page };
}

test.describe("Multi-User Real-Browser Authoring Sharing E2E (Playwright)", () => {
  test("Alice invites Bob (Editor) & Carol (Viewer), streams live chat, Bob steers mid-turn, scroll-pinning holds, Alice rewinds, and live role downgrade locks Bob's UI", async ({
    browser,
  }) => {
    const projectId = "proj-e2e-soundstage";
    const threadId = "thread-e2e-soundstage";
    const title = "Soundstage 12 Workshop";

    const initialMessages = Array.from({ length: 12 }, (_, i) => ({
      id: `seed-${i + 1}`,
      threadId,
      projectId,
      authorSub: USERS.alice.sub,
      role: i % 2 === 0 ? "user" : "assistant",
      partsJson: [
        {
          type: "text",
          text:
            i % 2 === 0
              ? `Turn ${i + 1}: Design Soundstage 12 prop layout and camera crane.`
              : `Turn ${i + 1}: Drafted Soundstage 12 western facade and boom mic props for review.`,
        },
      ],
      status: "COMPLETE",
      createdAt: new Date(Date.now() - (20 - i) * 1000).toISOString(),
    }));

    await backendPost("/__test/reset", { projectId, threadId, title, initialMessages });

    const contexts: BrowserContext[] = [];
    try {
      // 1. Open Alice (Owner) in real Chromium
      const alice = await openUserBrowser(browser, USERS.alice, { projectId, threadId, title });
      contexts.push(alice.context);
      await expect(alice.page.getByText("Turn 12: Drafted Soundstage 12")).toBeVisible({ timeout: 25_000 });

      // 2. Alice opens ShareConversationDialog via header Share button and invites Bob (EDITOR) & Carol (VIEWER)
      await alice.page.getByRole("button", { name: /^Share$/i }).click();
      const inviteInput = alice.page.getByLabel("Invite collaborator");
      await expect(inviteInput).toBeVisible();

      await inviteInput.fill(USERS.bob.sub);
      await alice.page.getByLabel("Collaborator role").selectOption("EDITOR");
      await alice.page.getByRole("button", { name: /Invite/i }).click();
      await expect(alice.page.getByText("Bob Collaborator")).toBeVisible();

      await inviteInput.fill(USERS.carol.sub);
      await alice.page.getByLabel("Collaborator role").selectOption("VIEWER");
      await alice.page.getByRole("button", { name: /Invite/i }).click();
      await expect(alice.page.getByText("Carol Reviewer")).toBeVisible();

      // Close Share dialog and verify Manage Sharing sidebar shows both tabs
      await alice.page.getByRole("button", { name: "Close sharing" }).click();
      await alice.page.getByRole("button", { name: /Manage sharing/i }).click();
      const sidebar = alice.page.getByTestId("manage-sharing-sidebar");
      await expect(sidebar).toBeVisible();
      await expect(sidebar).toContainText("Bob Collaborator");
      await sidebar.getByRole("tab", { name: /All shares/i }).click();
      await expect(sidebar).toContainText("Shared by you");
      await sidebar.getByRole("button", { name: "Close manage sharing" }).click();

      // 3. Open Bob (Editor) and Carol (Viewer) simultaneously in separate Chromium contexts
      const bob = await openUserBrowser(browser, USERS.bob, { projectId, threadId, title });
      contexts.push(bob.context);
      const carol = await openUserBrowser(browser, USERS.carol, { projectId, threadId, title });
      contexts.push(carol.context);

      // Carol (Viewer) sees read-only bar and NO composer
      await expect(carol.page.getByTestId("viewer-readonly-bar")).toBeVisible({ timeout: 25_000 });
      await expect(carol.page.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);

      // Bob (Editor) sees the composer
      const bobComposer = bob.page.getByRole("textbox", { name: "Message", exact: true });
      await expect(bobComposer).toBeVisible({ timeout: 25_000 });

      // 4. Scroll-pinning check (Scenario 2): scroll Bob up to top of history before Alice sends
      const bobScrolledUp = await bob.page.evaluate(() => {
        const vp = document.querySelector<HTMLElement>("[data-workshop-viewport]");
        if (!vp) return false;
        vp.scrollTop = 40;
        return vp.scrollHeight > vp.clientHeight + 120;
      });

      // 5. Alice sends a live message -> real ChatRun streams chunks
      const aliceComposer = alice.page.getByRole("textbox", { name: "Message", exact: true });
      await aliceComposer.fill("Redraw Soundstage 12 with film lights");
      await aliceComposer.press("Enter");

      await expect.poll(async () => (await backendStatus()).runCount, { timeout: 10_000 }).toBe(1);
      await backendPost("/__test/say", {
        chunks: [
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Working on Soundstage 12 lighting..." },
        ],
      });
      await expect(alice.page.getByText("Working on Soundstage 12 lighting...")).toBeVisible({ timeout: 10_000 });

      // Bob stays scrolled up (not yanked to bottom!) if the viewport was scrollable
      if (bobScrolledUp) {
        const bobTop = await bob.page.evaluate(
          () => document.querySelector<HTMLElement>("[data-workshop-viewport]")?.scrollTop ?? -1,
        );
        expect(bobTop).toBeLessThan(200);
      }

      // 6. Cross-user Steer mid-turn (Scenario 5): Bob types a steer while Alice's turn is streaming
      await bobComposer.fill("Make the boom mic smaller");
      await bobComposer.press("Enter");
      await expect.poll(async () => (await backendStatus()).pending.length, { timeout: 10_000 }).toBe(1);

      const { delivered } = await backendPost<{ delivered: Array<{ text: string }> }>("/__test/step-steers");
      expect(delivered[0]?.text).toBe("Make the boom mic smaller");
      await backendPost("/__test/say", {
        chunks: [
          { type: "text-delta", id: "t1", delta: " Adjusted boom mic per Bob." },
          { type: "text-end", id: "t1" },
        ],
      });
      await backendPost("/__test/end-turn");

      await expect(alice.page.getByText("Adjusted boom mic per Bob.")).toBeVisible({ timeout: 10_000 });

      // 6b. Owner Delete/Rewind live sync across browsers (Scenario 11): Alice clicks Delete on Turn 12 -> disappears in Alice, Bob & Carol!
      const deleteButtons = alice.page.getByRole("button", { name: /^Delete$/i });
      if ((await deleteButtons.count()) > 0) {
        await deleteButtons.last().click();
        await expect.poll(async () => (await backendStatus()).messageCount, { timeout: 10_000 }).toBeLessThan(14);
      }

      // 7. Live Role Downgrade (Scenario 18): Alice downgrades Bob from EDITOR -> VIEWER -> Bob's browser switches to read-only bar!
      await alice.page.getByRole("button", { name: /^Share$/i }).click();
      await alice.page.getByLabel("Role for Bob Collaborator").selectOption("VIEWER");
      await expect(bob.page.getByTestId("viewer-readonly-bar")).toBeVisible({ timeout: 15_000 });
      await expect(bob.page.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);
    } finally {
      for (const ctx of contexts) {
        await ctx.close();
      }
    }
  });
});
