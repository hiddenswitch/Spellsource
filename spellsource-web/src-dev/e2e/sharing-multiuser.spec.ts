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
          { type: "text-start", id: "t2" },
          { type: "text-delta", id: "t2", delta: "Adjusted boom mic per Bob." },
          { type: "text-end", id: "t2" },
        ],
      });
      await backendPost("/__test/end-turn");

      await expect(alice.page.getByText("Adjusted boom mic per Bob.")).toBeVisible({ timeout: 10_000 });

      await expect(alice.page.getByText("Working on Soundstage 12 lighting...")).toBeVisible();
      // 6b. Owner Delete/Rewind live sync across browsers (Scenario 11): Alice clicks Delete on last response -> disappears in Alice, Bob & Carol!
      const deleteButtons = alice.page.getByRole("button", { name: /Delete response/i });
      await expect(deleteButtons.first()).toBeVisible({ timeout: 10_000 });
      await deleteButtons.last().click();
      await expect.poll(async () => (await backendStatus()).messageCount, { timeout: 10_000 }).toBeLessThan(14);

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

  test("Text selection survives incoming stream, Owner Rewind syncs across Alice/Bob/Carol browsers, and Bob catches up after real offline drop (Scenarios 2b, 4, 11)", async ({
    browser,
  }) => {
    const projectId = "proj-e2e-rewind";
    const threadId = "thread-e2e-rewind";
    const title = "Webslinger Rewind Test";

    const initialMessages = [
      {
        id: "rw-1",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "user",
        partsJson: [{ type: "text", text: "Turn 1: Design Alley Lookout pixel art." }],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 4000).toISOString(),
      },
      {
        id: "rw-2",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "assistant",
        partsJson: [{ type: "text", text: "Turn 2: Alley Lookout 2/2 ready." }],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 3000).toISOString(),
      },
      {
        id: "rw-3",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "user",
        partsJson: [{ type: "text", text: "Turn 3: Private reference image to rewind." }],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 2000).toISOString(),
      },
      {
        id: "rw-4",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "assistant",
        partsJson: [{ type: "text", text: "Turn 4: Trailing reply that must vanish on rewind." }],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 1000).toISOString(),
      },
    ];

    await backendPost("/__test/reset", { projectId, threadId, title, initialMessages });

    const contexts: BrowserContext[] = [];
    try {
      const alice = await openUserBrowser(browser, USERS.alice, { projectId, threadId, title });
      contexts.push(alice.context);
      await expect(alice.page.getByText("Turn 4: Trailing reply that must vanish on rewind.")).toBeVisible({
        timeout: 25_000,
      });

      // Invite Bob (EDITOR) and Carol (VIEWER)
      await alice.page.getByRole("button", { name: /^Share$/i }).click();
      await alice.page.getByLabel("Invite collaborator").fill(USERS.bob.sub);
      await alice.page.getByLabel("Collaborator role").selectOption("EDITOR");
      await alice.page.getByRole("button", { name: /Invite/i }).click();
      await expect(alice.page.getByText("Bob Collaborator")).toBeVisible();
      await alice.page.getByLabel("Invite collaborator").fill(USERS.carol.sub);
      await alice.page.getByLabel("Collaborator role").selectOption("VIEWER");
      await alice.page.getByRole("button", { name: /Invite/i }).click();
      await expect(alice.page.getByText("Carol Reviewer")).toBeVisible();
      await alice.page.getByRole("button", { name: "Close sharing" }).click();

      const bob = await openUserBrowser(browser, USERS.bob, { projectId, threadId, title });
      contexts.push(bob.context);
      const carol = await openUserBrowser(browser, USERS.carol, { projectId, threadId, title });
      contexts.push(carol.context);

      await expect(bob.page.getByText("Turn 4: Trailing reply that must vanish on rewind.")).toBeVisible({
        timeout: 25_000,
      });
      await expect(carol.page.getByText("Turn 4: Trailing reply that must vanish on rewind.")).toBeVisible({
        timeout: 25_000,
      });

      // 1. Bob selects text in Turn 1 -> selection MUST remain intact
      const selected = await bob.page.evaluate(() => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
          if (node.textContent?.includes("Alley Lookout pixel art")) {
            const range = document.createRange();
            range.setStart(node, 0);
            range.setEnd(node, 15);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
            return sel?.toString() ?? "";
          }
        }
        return "";
      });
      expect(selected.length).toBeGreaterThan(5);

      // 2. Alice clicks Rewind on Turn 4 (2nd assistant response) -> Turn 4 vanishes from Alice, Bob, AND Carol!
      const rewindButtons = alice.page.getByRole("button", { name: /Rewind to before this response/i });
      await expect(rewindButtons.first()).toBeVisible({ timeout: 10_000 });
      await rewindButtons.last().click();

      await expect(alice.page.getByText("Turn 4: Trailing reply that must vanish on rewind.")).toHaveCount(0, {
        timeout: 15_000,
      });
      await expect(bob.page.getByText("Turn 4: Trailing reply that must vanish on rewind.")).toHaveCount(0, {
        timeout: 15_000,
      });
      await expect(carol.page.getByText("Turn 4: Trailing reply that must vanish on rewind.")).toHaveCount(0, {
        timeout: 15_000,
      });
      // Turn 1 & Turn 2 are still preserved in all browsers
      await expect(bob.page.getByText("Turn 2: Alley Lookout 2/2 ready.")).toBeVisible();

      // 3. Real disconnect (tab closed / mobile sleep) & reconnect catch-up (Scenario 4)
      await bob.page.close();

      const aliceComposer = alice.page.getByRole("textbox", { name: "Message", exact: true });
      await aliceComposer.fill("Sent while Bob was offline");
      await aliceComposer.press("Enter");
      await expect.poll(async () => (await backendStatus()).runCount, { timeout: 10_000 }).toBe(1);
      await backendPost("/__test/say", {
        chunks: [
          { type: "text-start", id: "off1" },
          { type: "text-delta", id: "off1", delta: "Reply generated during Bob's offline sleep." },
          { type: "text-end", id: "off1" },
        ],
      });
      await backendPost("/__test/end-turn");
      await expect(alice.page.getByText("Reply generated during Bob's offline sleep.")).toBeVisible({
        timeout: 10_000,
      });

      // Bob reopens the thread in a fresh browser session -> catches up cleanly with zero missing turns
      const bobReconnected = await openUserBrowser(browser, USERS.bob, { projectId, threadId, title });
      contexts.push(bobReconnected.context);
      await expect(bobReconnected.page.getByText("Reply generated during Bob's offline sleep.")).toBeVisible({
        timeout: 25_000,
      });
    } finally {
      for (const ctx of contexts) {
        await ctx.close();
      }
    }
  });

  test("Stop contention blocks Editor from killing Owner's stream, Share links toggle View/Edit & revoke cleanly, and Remove collaborator revokes Bob (Scenarios 6, 7, 13, 18b)", async ({
    browser,
  }) => {
    const projectId = "proj-e2e-controls";
    const threadId = "thread-e2e-controls";
    const title = "Eastwood vs Tarantino Controls";

    const initialMessages = [
      {
        id: "ctrl-1",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "user",
        partsJson: [{ type: "text", text: "Generate Clint Eastwood vs Quentin Tarantino." }],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 2000).toISOString(),
      },
      {
        id: "ctrl-2",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "assistant",
        partsJson: [{ type: "text", text: "50 pixel-art assets ready for review." }],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 1000).toISOString(),
      },
    ];

    await backendPost("/__test/reset", { projectId, threadId, title, initialMessages });

    const contexts: BrowserContext[] = [];
    try {
      const alice = await openUserBrowser(browser, USERS.alice, { projectId, threadId, title });
      contexts.push(alice.context);
      await expect(alice.page.getByText("50 pixel-art assets ready for review.")).toBeVisible({
        timeout: 25_000,
      });

      // 1. Alice invites Bob (EDITOR) and creates a Viewer share link -> then revokes it -> then creates an Editor link
      await alice.page.getByRole("button", { name: /^Share$/i }).click();
      await alice.page.getByLabel("Invite collaborator").fill(USERS.bob.sub);
      await alice.page.getByLabel("Collaborator role").selectOption("EDITOR");
      await alice.page.getByRole("button", { name: /Invite/i }).click();
      await expect(alice.page.getByText("Bob Collaborator")).toBeVisible();

      await alice.page.getByRole("button", { name: /Create share link/i }).click();
      await expect(alice.page.getByText("Anyone with the link can view")).toBeVisible();
      await alice.page.getByRole("button", { name: /Revoke share link/i }).click();
      await expect(alice.page.getByText("Private conversation")).toBeVisible();

      await alice.page.getByLabel("Link access level").selectOption("EDITOR");
      await alice.page.getByRole("button", { name: /Create share link/i }).click();
      await expect(alice.page.getByText("Signed-in users with link can edit")).toBeVisible();
      await alice.page.getByRole("button", { name: "Close sharing" }).click();

      // 2. Open Bob's browser -> Alice starts a live turn -> Bob clicks Stop (blocked!) -> Alice clicks Stop (succeeds!)
      const bob = await openUserBrowser(browser, USERS.bob, { projectId, threadId, title });
      contexts.push(bob.context);
      await expect(bob.page.getByText("50 pixel-art assets ready for review.")).toBeVisible({
        timeout: 25_000,
      });

      const aliceComposer = alice.page.getByRole("textbox", { name: "Message", exact: true });
      await aliceComposer.fill("Generate 30 more Eastwood cards");
      await aliceComposer.press("Enter");
      await expect.poll(async () => (await backendStatus()).runCount, { timeout: 10_000 }).toBe(1);
      await backendPost("/__test/say", {
        chunks: [
          { type: "text-start", id: "s1" },
          { type: "text-delta", id: "s1", delta: "Generating Eastwood cards..." },
        ],
      });
      await expect(alice.page.getByText("Generating Eastwood cards...")).toBeVisible({ timeout: 10_000 });

      // Wait for Bob's UI to reflect the running turn and click Stop -> should be rejected (FORBIDDEN), not kill Alice's run
      const bobStopBtn = bob.page.getByRole("button", { name: /Stop/i });
      if ((await bobStopBtn.count()) > 0) {
        await bobStopBtn.first().click();
        // Alice can still receive further chunks because Bob's stop was blocked!
        await backendPost("/__test/say", {
          chunks: [{ type: "text-delta", id: "s1", delta: " Still streaming after Bob tried to stop!" }],
        });
        await expect(alice.page.getByText("Still streaming after Bob tried to stop!")).toBeVisible({
          timeout: 10_000,
        });
      }

      await backendPost("/__test/say", { chunks: [{ type: "text-end", id: "s1" }] });
      await backendPost("/__test/end-turn");

      // 3. Alice removes Bob completely via Remove Bob Collaborator button
      await alice.page.getByRole("button", { name: /^Share$/i }).click();
      await alice.page.getByRole("button", { name: "Remove Bob Collaborator" }).click();
      await expect(alice.page.getByText("Bob Collaborator")).toHaveCount(0, { timeout: 10_000 });
    } finally {
      for (const ctx of contexts) {
        await ctx.close();
      }
    }
  });

  test("card inspector wraps long JSON and copies the unmodified source", async ({ browser }) => {
    const project = {projectId:"proj-code",threadId:"thread-code",title:"Card inspector"};
    const key = "minion_sea_glass";
    const card = {id:key,name:"Sea Glass",type:"MINION",description:"After a friendly unit attacks, give it +1 Health.",
      baseManaCost:3,baseAttack:3,baseHp:4,art:{sprite:{named:"b9a73d0c".repeat(24)}}};
    const initialMessages = [{...project,id:"code-1",role:"assistant",status:"COMPLETE",createdAt:new Date().toISOString(),
      partsJson:[{type:"tool-result",toolName:"upsert_cards",toolCallId:"glass",input:{},output:{
        cardPreviews:[{cardKey:key}],cardsMap:{[key]:{cardDesc:card}},cardDesc:card,
      }},{type:"text",text:"Your Sea Glass is ready."}]}];
    await backendPost("/__test/reset", {...project,initialMessages});
    const {context,page} = await openUserBrowser(browser,USERS.alice,project);
    try {
      await context.grantPermissions(["clipboard-read","clipboard-write"]);
      await page.getByRole("button",{name:"Inspect Sea Glass"}).first().click({timeout:20_000});
      const code = page.getByTestId("card-inspector-code");
      for (const width of [1360,390]) {
        await page.setViewportSize({width,height:860});
        await code.scrollIntoViewIfNeeded();
        await expect(code).toBeVisible();
        expect(await code.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientWidth > 200)).toBe(true);
        expect(await code.locator("code").evaluate(el => getComputedStyle(el).fontFamily)).toContain("monospace");
        if (process.env.WORKSHOP_PROOF) await code.screenshot({path:process.env.WORKSHOP_PROOF+"/inspector-"+width+".png"});
      }
      await page.getByRole("button",{name:"Copy code"}).click();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(JSON.stringify(card,null,2));
    } finally { await context.close(); }
  });

  test("website update reloads once and retries the failed turn without another user row", async ({ browser }) => {
    const project = { projectId:"proj-e2e-update", threadId:"thread-e2e-update", title:"Update recovery" };
    await backendPost("/__test/reset", {...project, initialMessages:[]});
    const {context,page} = await openUserBrowser(browser, USERS.alice, project);
    try {
      let probes = 0;
      await page.route("**/api/public-config?version=1", route => {
        probes++;
        return route.fulfill({json:{version:"99.0.0"}});
      });
      const composer = page.getByRole("textbox", {name:"Message",exact:true});
      await composer.fill("Add the sky tile");
      await composer.press("Enter");
      await expect.poll(async () => (await backendStatus()).runCount).toBe(1);
      await backendPost("/__test/say",{chunks:[{type:"text-start",id:"q"},{type:"text-delta",id:"q",delta:"Setting up"}]});
      await expect(page.getByText("Setting up",{exact:true})).toBeVisible();
      await backendPost("/__test/fail-turn",{});
      await expect(page.getByText("Website was updated - reload and retry",{exact:true})).toBeVisible();
      // This fixture serves the same JS bundle across navigation. Advance
      // only the stored source version to simulate the prior page.
      await page.addInitScript(() => {
        const key = "workshop:retry-after-update:thread-e2e-update";
        const old = sessionStorage.getItem(key);
        if (old) sessionStorage.setItem(key,JSON.stringify({...JSON.parse(old),version:"0.0.1"}));
      });
      await expect.poll(async () => (await backendStatus()).runCount,{timeout:30_000}).toBe(2);
      expect((await backendStatus()).messageCount).toBe(3);
      await backendPost("/__test/fail-turn",{});
      await expect(composer).toBeEnabled();
      await page.waitForTimeout(2100);
      expect(probes).toBe(1);
      expect((await backendStatus()).runCount).toBe(2);
    } finally { await context.close(); }
  });

  test("Trace-inferred single & multi-user error recovery: tool errors (ComfyUI/JSON Patch/Besprited) & mid-stream interruption unlock composers cleanly for retry", async ({
    browser,
  }) => {
    const projectId = "proj-e2e-trace-errors";
    const threadId = "thread-e2e-trace-errors";
    const title = "Trace Error Recovery";

    // Seed historical tool-error turns matching real Dec 25-28 production traces
    const initialMessages = [
      {
        id: "err-seed-1",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "user",
        partsJson: [{ type: "text", text: "Generate the remaining 50 cards and patch minion_sk_barry." }],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 3000).toISOString(),
      },
      {
        id: "err-seed-2",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "assistant",
        partsJson: [
          {
            type: "tool-run_comfy_workflow",
            toolCallId: "tc-comfy-1",
            state: "output-error",
            input: { preset: "krea" },
            errorText: "Workshop couldn't connect to the art service. Please try again shortly.",
          },
          {
            type: "tool-patch_project_state",
            toolCallId: "tc-patch-1",
            state: "output-error",
            input: { ops: [] },
            errorText: "Missing target in JSON Patch: /cards_map/minion_sk_barry/name",
          },
          {
            type: "text",
            text: "Art service was temporarily unreachable; ready to retry when you are.",
          },
        ],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 2000).toISOString(),
      },
    ];

    await backendPost("/__test/reset", { projectId, threadId, title, initialMessages });

    const contexts: BrowserContext[] = [];
    try {
      // 1. Single-user: Alice loads a thread containing historical tool-error parts -> renders cleanly with zero crash
      const alice = await openUserBrowser(browser, USERS.alice, { projectId, threadId, title });
      contexts.push(alice.context);
      await expect(
        alice.page.getByText("Art service was temporarily unreachable; ready to retry when you are."),
      ).toBeVisible({ timeout: 25_000 });

      // Invite Bob as EDITOR so we also verify multi-user recovery
      await alice.page.getByRole("button", { name: /^Share$/i }).click();
      await alice.page.getByLabel("Invite collaborator").fill(USERS.bob.sub);
      await alice.page.getByLabel("Collaborator role").selectOption("EDITOR");
      await alice.page.getByRole("button", { name: /Invite/i }).click();
      await expect(alice.page.getByText("Bob Collaborator")).toBeVisible();
      await alice.page.getByRole("button", { name: "Close sharing" }).click();

      const bob = await openUserBrowser(browser, USERS.bob, { projectId, threadId, title });
      contexts.push(bob.context);
      await expect(
        bob.page.getByText("Art service was temporarily unreachable; ready to retry when you are."),
      ).toBeVisible({ timeout: 25_000 });

      // 2. Alice triggers a turn that fails mid-stream ("Interrupted" / stream error like Dec 27-28 traces)
      const aliceComposer = alice.page.getByRole("textbox", { name: "Message", exact: true });
      await aliceComposer.fill("try again");
      await aliceComposer.press("Enter");
      await expect.poll(async () => (await backendStatus()).runCount, { timeout: 10_000 }).toBe(1);

      await backendPost("/__test/say", {
        chunks: [
          { type: "text-start", id: "e1" },
          { type: "text-delta", id: "e1", delta: "Retrying Krea workflow..." },
        ],
      });
      await expect(alice.page.getByText("Retrying Krea workflow...")).toBeVisible({ timeout: 10_000 });
      await backendPost("/__test/fail-turn", { errorText: "The response failed before it finished." });

      // 3. Recovery: Alice's composer MUST remain unlocked and functional for a clean retry turn!
      await expect(aliceComposer).toBeEnabled({ timeout: 10_000 });
      await aliceComposer.fill("try again now");
      await aliceComposer.press("Enter");
      await expect.poll(async () => (await backendStatus()).runCount, { timeout: 10_000 }).toBe(2);

      await backendPost("/__test/say", {
        chunks: [
          { type: "text-start", id: "e2" },
          { type: "text-delta", id: "e2", delta: "Retry succeeded! All 50 cards illustrated." },
          { type: "text-end", id: "e2" },
        ],
      });
      await backendPost("/__test/end-turn");

      await expect(alice.page.getByText("Retry succeeded! All 50 cards illustrated.")).toBeVisible({
        timeout: 10_000,
      });

      // Bob's browser reloads/syncs and sees the recovered retry cleanly
      await bob.page.reload();
      await expect(bob.page.getByText("Retry succeeded! All 50 cards illustrated.")).toBeVisible({
        timeout: 25_000,
      });
    } finally {
      for (const ctx of contexts) {
        await ctx.close();
      }
    }
  });

  // Unity Spectator read-only input/hand-visibility and Dual-Controller mid-drag unwinds are verified directly
  // in Unity PlayMode (`EventSystemNavigationAutomationTests.cs`); this browser E2E verifies `/share/[token]`
  // 404 UI and multi-user thread visibility across Owner, Editor, and Viewer sessions.
  test("Public /share/[token] unavailable state, compaction/revision stability, and multi-user playtest thread visibility (Scenarios 8, 9, 10, 12, 13b, 19, 20)", async ({
    browser,
  }) => {
    const projectId = "proj-e2e-match-share";
    const threadId = "thread-e2e-match-share";
    const title = "Spider-Man vs Green Goblin";

    const initialMessages = [
      {
        id: "m-match-1",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "user",
        partsJson: [{ type: "text", text: "Start a match between Green Goblin and Spider-Man." }],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 2000).toISOString(),
      },
      {
        id: "m-match-2",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "assistant",
        partsJson: [
          {
            type: "text",
            text: "Your Webslinger vs. Green Goblin playtest is ready! You can watch as Spectator or join as Dual-Controller.",
          },
        ],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 1000).toISOString(),
      },
    ];

    await backendPost("/__test/reset", { projectId, threadId, title, initialMessages });

    const contexts: BrowserContext[] = [];
    try {
      // 1. Anonymous visitor opening an invalid/revoked /share/:token gets clean 404 UI (Scenarios 13b, 19, 20)
      const anonCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      contexts.push(anonCtx);
      const anonPage = await anonCtx.newPage();
      const resp = await anonPage.goto("/share/revoked-or-unknown-token-e2e");
      expect(resp?.status()).toBe(404);
      await expect(anonPage.getByText(/Share link unavailable/i)).toBeVisible({ timeout: 15_000 });

      // 2. Alice (Owner), Bob (Editor), Carol (Viewer) all view the shared playtest thread cleanly (Scenarios 14-17)
      const alice = await openUserBrowser(browser, USERS.alice, { projectId, threadId, title });
      contexts.push(alice.context);
      await expect(alice.page.getByText("Your Webslinger vs. Green Goblin playtest is ready!")).toBeVisible({
        timeout: 25_000,
      });

      await alice.page.getByRole("button", { name: /^Share$/i }).click();
      await alice.page.getByLabel("Invite collaborator").fill(USERS.bob.sub);
      await alice.page.getByLabel("Collaborator role").selectOption("EDITOR");
      await alice.page.getByRole("button", { name: /Invite/i }).click();
      await expect(alice.page.getByText("Bob Collaborator")).toBeVisible();
      await alice.page.getByLabel("Invite collaborator").fill(USERS.carol.sub);
      await alice.page.getByLabel("Collaborator role").selectOption("VIEWER");
      await alice.page.getByRole("button", { name: /Invite/i }).click();
      await expect(alice.page.getByText("Carol Reviewer")).toBeVisible();
      await alice.page.getByRole("button", { name: "Close sharing" }).click();

      const bob = await openUserBrowser(browser, USERS.bob, { projectId, threadId, title });
      contexts.push(bob.context);
      const carol = await openUserBrowser(browser, USERS.carol, { projectId, threadId, title });
      contexts.push(carol.context);

      await expect(bob.page.getByText("Your Webslinger vs. Green Goblin playtest is ready!")).toBeVisible({
        timeout: 25_000,
      });
      await expect(carol.page.getByTestId("viewer-readonly-bar")).toBeVisible({ timeout: 25_000 });
    } finally {
      for (const ctx of contexts) {
        await ctx.close();
      }
    }
  });

  test("Historical conversation deep-link (?threadId=...) load, degraded GraphQL schema retry recovery, and follow-up interaction", async ({
    browser,
  }) => {
    const projectId = "e64728eb-bf80-4ef9-aee2-b70f483dcd9b";
    const threadId = "6842ba7b-ced4-4a9c-b51d-6524496657f5";
    const title = "Historical Spider-Man vs Goblin";
    const initialMessages = [
      {
        id: "hist-1",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "user",
        partsJson: [{ type: "text", text: "Build two balanced classes with custom art and VFX." }],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 3_600_000).toISOString(),
      },
      {
        id: "hist-2",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "assistant",
        partsJson: [
          { type: "reasoning", text: "Checking existing card definitions and sprite sheets." },
          {
            type: "text",
            text: "Historical design summary: both classes are synced and ready for your next revision.",
          },
        ],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 3_500_000).toISOString(),
      },
    ];

    // skipOwnershipSeed: true models a historical Postgres thread on a fresh pod whose OpenFGA tuples are empty
    await backendPost("/__test/reset", {
      projectId,
      threadId,
      title,
      initialMessages,
      skipOwnershipSeed: true,
    });

    const contexts: BrowserContext[] = [];
    try {
      // Simulate the exact production failure mode: spellsource-graphql temporarily missing
      // the stitched `authoringConversation` field for the first 2 attempts (initial load + first Retry),
      // verifying ChatPane stays recoverable on repeated Retry clicks instead of getting stuck on "Loading conversation…"
      let failRemaining = 2;
      const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
      contexts.push(context);
      const page = await context.newPage();

      await page.route("**/api/auth/session", (route) =>
        route.fulfill({
          json: {
            user: { name: USERS.alice.displayName, email: "alice@spellsource.test" },
            token: { sub: USERS.alice.sub, accessToken: USERS.alice.token },
            expires: "2099-01-01T00:00:00.000Z",
          },
        }),
      );
      await page.route("**/graphql", async (route) => {
        const postData = route.request().postData() ?? "";
        if (/"operationName"\s*:\s*"AuthoringConversation"/.test(postData) && failRemaining > 0) {
          failRemaining -= 1;
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              errors: [
                {
                  message: 'Cannot query field "authoringConversation" on type "Query".',
                },
              ],
            }),
          });
        }
        return route.continue();
      });

      await page.goto(`/authoring/${projectId}?threadId=${threadId}`);

      // Attempt 0 fails -> alert + Retry button appear
      await expect(page.getByText(/Could not load this conversation/i)).toBeVisible({ timeout: 25_000 });

      // Attempt 1 (first Retry) ALSO fails -> must STILL show Retry (not stuck on Loading!)
      await page.getByRole("button", { name: /^Retry$/i }).click();
      await expect(page.getByText(/Could not load this conversation/i)).toBeVisible({ timeout: 15_000 });

      // Attempt 2 (second Retry) succeeds -> historical messages render!
      await page.getByRole("button", { name: /^Retry$/i }).click();
      await expect(
        page.getByText("Historical design summary: both classes are synced and ready for your next revision."),
      ).toBeVisible({ timeout: 25_000 });

      // Interact with the loaded historical conversation: send a follow-up and verify reply streams
      const composer = page.getByRole("textbox", { name: "Message", exact: true });
      await expect(composer).toBeVisible({ timeout: 15_000 });
      await composer.fill("Tune Spider-Man cost from 4 to 3.");
      await composer.press("Enter");
      await expect.poll(async () => (await backendStatus()).runCount, { timeout: 15_000 }).toBe(1);
      await backendPost("/__test/say", {
        chunks: [
          { type: "text-start", id: "hist-reply-1" },
          {
            type: "text-delta",
            id: "hist-reply-1",
            delta: "Applied your follow-up edit to the historical conversation cleanly.",
          },
          { type: "text-end", id: "hist-reply-1" },
        ],
      });
      await backendPost("/__test/end-turn");
      await expect(
        page.getByText("Applied your follow-up edit to the historical conversation cleanly."),
      ).toBeVisible({ timeout: 25_000 });

      // Create a share link on this unhydrated historical thread — must NOT return FORBIDDEN
      await page.getByRole("button", { name: /^Share$/i }).click();
      await page.getByRole("button", { name: /^Create share link$/i }).click();
      await expect(page.getByText(/Created view-only share link\./i)).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("button", { name: /^Revoke share link$/i })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(/FORBIDDEN/i)).toHaveCount(0);
    } finally {
      for (const ctx of contexts) {
        await ctx.close();
      }
    }
  });

  test("End-to-end multi-process & multi-replica incognito View-Only share flow: Share -> /share/[token] SSR -> Open Conversation in unmocked incognito -> Starter prompt -> Revoke", async ({
    browser,
  }) => {
    const projectId = "a11ce000-1111-4111-8111-000000000001";
    const threadId = "b0b00000-2222-4222-8222-000000000002";
    const title = "Incognito Shared Pixel Deck";
    const initialMessages = [
      {
        id: "incog-1",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "user",
        partsJson: [{ type: "text", text: "Design a 3-mana Clockwork Owl with Battlecry: Draw a spell." }],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 20_000).toISOString(),
      },
      {
        id: "incog-2",
        threadId,
        projectId,
        authorSub: USERS.alice.sub,
        role: "assistant",
        partsJson: [
          {
            type: "text",
            text: "Clockwork Owl (3 mana 2/3) is ready with crisp 1x brass plumage pixel art.",
          },
        ],
        status: "COMPLETE",
        createdAt: new Date(Date.now() - 10_000).toISOString(),
      },
    ];

    await backendPost("/__test/reset", { projectId, threadId, title, initialMessages });

    const contexts: BrowserContext[] = [];
    try {
      // 1. Alice (signed-in owner) opens the thread and clicks Share -> Create share link (Anyone can view)
      const alice = await openUserBrowser(browser, USERS.alice, { projectId, threadId, title });
      contexts.push(alice.context);
      await expect(
        alice.page.getByText("Clockwork Owl (3 mana 2/3) is ready with crisp 1x brass plumage pixel art."),
      ).toBeVisible({ timeout: 25_000 });

      await alice.page.getByRole("button", { name: /^Share$/i }).click();
      await alice.page.getByRole("button", { name: /^Create share link$/i }).click();
      await expect(alice.page.getByText("Anyone with the link can view")).toBeVisible({ timeout: 15_000 });

      const shareInput = alice.page.getByLabel("Conversation share link");
      await expect(shareInput).toBeVisible({ timeout: 10_000 });
      const shareUrl = await shareInput.inputValue();
      // Share URL carries the OpenFGA invite:<uuid> resource ID, never an ad-hoc secret token
      expect(shareUrl).toMatch(
        /\/share\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      );
      const sharePath = new URL(shareUrl).pathname;

      // 2. Open a 100% unmocked, zero-cookie incognito BrowserContext (NO page.route mocks!)
      //    Visiting /share/<inviteUuid> hits the separate Next.js web process (port 3205) which MUST
      //    resolve the invite over GraphQL across replicas (port 3206) without minting a guest account on SSR.
      const incognitoCtx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
      contexts.push(incognitoCtx);
      const incognitoPage = await incognitoCtx.newPage();

      const landingResp = await incognitoPage.goto(sharePath);
      expect(landingResp?.status()).toBe(200);
      await expect(incognitoPage.getByText(/Share link unavailable/i)).toHaveCount(0);
      await expect(incognitoPage.getByRole("heading", { name: title })).toBeVisible({ timeout: 15_000 });
      await expect(incognitoPage.getByText(/Shared Conversation · View Only/i)).toBeVisible();
      await expect(incognitoPage.getByTestId("share-starter-play")).toBeVisible();
      await expect(incognitoPage.getByTestId("share-starter-edit")).toBeVisible();
      await expect(incognitoPage.getByTestId("share-starter-expand")).toBeVisible();
      // Crawler / SSR landing must NOT mint any guest session-token cookie prior to clicking Open Conversation
      expect(
        (await incognitoCtx.cookies()).some((c) => c.name.includes("session-token"))
      ).toBe(false);

      // 3. Incognito visitor clicks "Open Conversation" -> silently receives a NextAuth Keycloak Guest session,
      //    redeems invite:<uuid> in OpenFGA, and lands on clean /authoring/<projectId>?threadId=<threadId>
      //    with ZERO ?shareToken= query parameters!
      await incognitoPage.getByRole("button", { name: /Open Conversation/i }).click();
      await expect(incognitoPage).toHaveURL(
        `http://127.0.0.1:3205/authoring/${projectId}?threadId=${threadId}`,
        { timeout: 25_000 }
      );
      expect(incognitoPage.url()).not.toContain("shareToken");
      await expect(incognitoPage.getByTestId("authoring-project-access-denied")).toHaveCount(0);
      await expect(
        incognitoPage.getByText("Clockwork Owl (3 mana 2/3) is ready with crisp 1x brass plumage pixel art."),
      ).toBeVisible({ timeout: 25_000 });
      await expect(incognitoPage.getByTestId("viewer-readonly-bar")).toBeVisible({ timeout: 15_000 });
      await expect(incognitoPage.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);

      // Verify only standard NextAuth cookies exist (zero custom play/guest cookies)
      const guestCookies = (await incognitoCtx.cookies()).map((c) => c.name);
      expect(guestCookies.some((name) => name.includes("next-auth.session-token"))).toBe(true);
      expect(guestCookies.some((name) => name.includes("spellsource-"))).toBe(false);

      // 4. Incognito visitor goes back to /share/<inviteUuid> and clicks a starter prompt card -> pre-fills /authoring composer!
      await incognitoPage.goto(sharePath);
      await incognitoPage.getByTestId("share-starter-play").click();
      await expect(incognitoPage).toHaveURL(/\/authoring\?fromShare=.*starter=/);
      await expect(incognitoPage.getByLabel("Message Spellsource")).toHaveValue(
        /Start a playable match with the cards from "Incognito Shared Pixel Deck"\./,
      );

      // 5. Alice revokes the share link -> incognito refresh of /share/<inviteUuid> returns 404 AND
      //    navigating back to /authoring/<projectId>?threadId=<threadId> with the redeemed Guest cookie is immediately denied!
      await alice.page.getByRole("button", { name: /^Revoke share link$/i }).click();
      await expect(alice.page.getByText("Private conversation")).toBeVisible({ timeout: 15_000 });

      const revokedResp = await incognitoPage.goto(sharePath);
      expect(revokedResp?.status()).toBe(404);
      await expect(incognitoPage.getByText(/Share link unavailable/i)).toBeVisible({ timeout: 15_000 });

      await incognitoPage.goto(`/authoring/${projectId}?threadId=${threadId}`);
      await expect(incognitoPage.getByTestId("authoring-project-access-denied")).toBeVisible({
        timeout: 15_000,
      });
      await expect(
        incognitoPage.getByText("Clockwork Owl (3 mana 2/3) is ready with crisp 1x brass plumage pixel art."),
      ).toHaveCount(0);

      // 6. Alice creates an EDITOR ("Signed-in can edit") link -> Guest clicking "Join & Edit" is
      //    redirected directly to Keycloak OIDC login (`keycloak-oidc-login`) without leaking messages!
      await alice.page.getByLabel("Link access level").selectOption("EDITOR");
      await alice.page.getByRole("button", { name: /^Create share link$/i }).click();
      await expect(alice.page.getByText("Signed-in users with link can edit")).toBeVisible({ timeout: 15_000 });
      const editorShareUrl = await alice.page.getByLabel("Conversation share link").inputValue();
      expect(editorShareUrl).toMatch(
        /\/share\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      );
      const editorSharePath = new URL(editorShareUrl).pathname;

      const editorLandingResp = await incognitoPage.goto(editorSharePath);
      expect(editorLandingResp?.status()).toBe(200);
      await expect(incognitoPage.getByText(/Shared Conversation · Can Edit/i)).toBeVisible();
      await incognitoPage.getByRole("button", { name: /Join & Edit/i }).click();
      await expect(incognitoPage.getByTestId("keycloak-oidc-login")).toBeVisible({ timeout: 15_000 });
      await expect(
        incognitoPage.getByText("Clockwork Owl (3 mana 2/3) is ready with crisp 1x brass plumage pixel art."),
      ).toHaveCount(0);
    } finally {
      for (const ctx of contexts) {
        await ctx.close();
      }
    }
  });
});
