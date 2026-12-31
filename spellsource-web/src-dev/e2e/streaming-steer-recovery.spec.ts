import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

const BACKEND_URL = "http://127.0.0.1:3206";
const COMPOSER_ALERT_SCREENSHOT_PATH =
  "/home/administrator/.gemini/antigravity-cli/brain/71038628-6a9d-4880-bceb-215c287fa6ca/scratch/composer_alert_e2e.png";

const ALICE = {
  sub: "owner-a",
  username: "alice",
  displayName: "Alice Designer",
  token: "tok-owner-a",
};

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

async function waitForRunCount(minRuns: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const res = await fetch(`${BACKEND_URL}/__test/status`);
        const json = (await res.json()) as { runCount: number };
        return json.runCount;
      },
      { timeout: 15_000 }
    )
    .toBeGreaterThanOrEqual(minRuns);
}

async function openWorkshopPage(
  browser: Browser,
  projectId: string,
  threadId: string
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: { width: 1360, height: 860 },
  });
  const page = await context.newPage();

  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        user: { name: ALICE.displayName, email: "alice@spellsource.test" },
        token: { sub: ALICE.sub, accessToken: ALICE.token },
        expires: "2099-01-01T00:00:00.000Z",
      },
    })
  );

  await page.goto(`/authoring/${projectId}?threadId=${threadId}`);
  await expect(page.locator("[data-workshop-composer]")).toBeVisible({ timeout: 20_000 });
  return { context, page };
}

test.describe("Long-running streaming resilience, Steer auto-recovery, and composer alert UI", () => {
  test("1. Mid-stream WebSocket drop & reconnect deduplicates replayed sequence chunks and completes without stuck progress bars", async ({
    browser,
  }) => {
    const projectId = "proj-stream-drop-e2e";
    const threadId = "thread-stream-drop-e2e";
    await backendPost("/__test/reset", {
      projectId,
      threadId,
      title: "Box of Donuts Art & VFX",
    });

    const { context, page } = await openWorkshopPage(browser, projectId, threadId);
    try {
      const composer = page.locator("[data-workshop-composer]");
      await composer.fill("Create card art and spell particle effects for Box of Donuts.");
      await composer.press("Enter");
      await waitForRunCount(1);

      // Stream step 1: ComfyUI card art tool starts + partial text before WS termination
      await backendPost("/__test/say", {
        chunks: [
          { type: "start", messageId: "asst-msg-1" },
          {
            type: "tool-input-available",
            toolCallId: "comfy-donuts-1",
            toolName: "run_comfy_workflow",
            input: { workflow: "krea2-pixel-ref" },
          },
          { type: "text-start", id: "txt-donuts-1" },
          {
            type: "text-delta",
            id: "txt-donuts-1",
            delta: "Painted the pink-frosted donut box sprite",
          },
        ],
      });

      const viewport = page.locator("[data-workshop-viewport]");
      await expect(viewport).toContainText("Painted the pink-frosted donut box sprite", {
        timeout: 15_000,
      });

      // Drop the live graphql-ws connection mid-turn; graphql-ws reconnects and replays seq 1..4
      const dropRes = await backendPost<{ dropped: number }>("/__test/drop-ws");
      expect(dropRes.dropped).toBeGreaterThanOrEqual(1);

      // Give graphql-ws a moment to reconnect and receive replayed events, then emit remaining chunks + finish
      await page.waitForTimeout(450);
      await backendPost("/__test/say", {
        chunks: [
          {
            type: "tool-output-available",
            toolCallId: "comfy-donuts-1",
            output: { items: [] },
          },
          {
            type: "text-delta",
            id: "txt-donuts-1",
            delta: " and wired the cast, arc, and crumb impact VFX.",
          },
          { type: "text-end", id: "txt-donuts-1" },
        ],
      });
      await backendPost("/__test/end-turn");

      await expect(viewport).toContainText(
        "Painted the pink-frosted donut box sprite and wired the cast, arc, and crumb impact VFX.",
        { timeout: 15_000 }
      );

      // Replayed sequence chunks must NOT duplicate the prefix text!
      const assistantText = await viewport.innerText();
      const occurrences = assistantText.split("Painted the pink-frosted donut box sprite").length - 1;
      expect(occurrences).toBe(1);

      // Run must settle cleanly (Stop/Steer buttons gone, Send button ready)
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Steer", exact: true })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("2. Wedged WebSocket stream when server has finished: clicking Steer auto-recovers, settles stuck progress, and sends follow-up as a new turn", async ({
    browser,
  }) => {
    const projectId = "proj-wedged-steer-e2e";
    const threadId = "thread-wedged-steer-e2e";
    await backendPost("/__test/reset", {
      projectId,
      threadId,
      title: "Sitcom Box of Doughnuts",
    });

    const { context, page } = await openWorkshopPage(browser, projectId, threadId);
    try {
      const composer = page.locator("[data-workshop-composer]");
      await composer.fill("Generate spell VFX for Sitcom Box of Doughnuts.");
      await composer.press("Enter");
      await waitForRunCount(1);

      await backendPost("/__test/say", {
        chunks: [
          { type: "start", messageId: "asst-msg-1" },
          {
            type: "tool-input-available",
            toolCallId: "vfx-donuts-1",
            toolName: "build_spell_vfx",
            input: { cardKey: "spell_sitcom_box_of_donuts" },
          },
          { type: "text-start", id: "txt-wedged-1" },
          { type: "text-delta", id: "txt-wedged-1", delta: "Building glazed donut projectile" },
        ],
      });

      const viewport = page.locator("[data-workshop-viewport]");
      await expect(viewport).toContainText("Building glazed donut projectile", {
        timeout: 15_000,
      });

      // Blackhole outbound WS frames so the browser never sees tool completion or finish over WS,
      // while the server finishes the turn in DB and clears activeMessageId!
      await backendPost("/__test/blackhole-ws", { enabled: true });
      await backendPost("/__test/say", {
        chunks: [
          {
            type: "tool-output-available",
            toolCallId: "vfx-donuts-1",
            output: { ok: true },
          },
          {
            type: "text-delta",
            id: "txt-wedged-1",
            delta: " — finished all three cast, missile, and impact previews!",
          },
          { type: "text-end", id: "txt-wedged-1" },
        ],
      });
      await backendPost("/__test/end-turn");
      // Wait briefly for server run.consume().then(...) to mark DB COMPLETE and clear activeMessageId
      await page.waitForTimeout(150);

      // Re-enable WS before clicking Steer so the recovered new turn streams normally!
      await backendPost("/__test/blackhole-ws", { enabled: false });

      // Type follow-up while the browser still thinks the previous turn is running, and click Steer!
      await composer.fill("Add rainbow sprinkles on impact.");
      const steerBtn = page.getByRole("button", { name: "Steer", exact: true });
      if (await steerBtn.isVisible()) {
        await steerBtn.click();
      } else {
        await composer.press("Enter");
      }

      // Instead of deadlocking with "The response has ended. Send your message again.",
      // ChatPane must settle the ended run, clear the composer, and launch run #2 automatically!
      await waitForRunCount(2);
      await expect(
        page.locator('form [role="alert"], [class*="composer"] [role="alert"]')
      ).toHaveCount(0);
      await expect(composer).toHaveValue("");
      await expect(viewport).toContainText("Add rainbow sprinkles on impact.");

      await backendPost("/__test/say", {
        chunks: [
          { type: "start", messageId: "asst-msg-2" },
          { type: "text-start", id: "txt-2" },
          {
            type: "text-delta",
            id: "txt-2",
            delta: "Added 6x6 pixel rainbow sprinkles on impact.",
          },
          { type: "text-end", id: "txt-2" },
        ],
      });
      await backendPost("/__test/end-turn");

      await expect(viewport).toContainText("Added 6x6 pixel rainbow sprinkles on impact.", {
        timeout: 15_000,
      });
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("3. Hands-off background self-healing reconciles a wedged stream via AuthoringFollowUps polling and loads the finished server turn", async ({
    browser,
  }) => {
    const projectId = "proj-hands-off-heal-e2e";
    const threadId = "thread-hands-off-heal-e2e";
    await backendPost("/__test/reset", {
      projectId,
      threadId,
      title: "Hands-Off Reconciliation",
    });

    const { context, page } = await openWorkshopPage(browser, projectId, threadId);
    try {
      const composer = page.locator("[data-workshop-composer]");
      await composer.fill("Audit spell VFX timing.");
      await composer.press("Enter");
      await waitForRunCount(1);

      await backendPost("/__test/say", {
        chunks: [
          { type: "start", messageId: "asst-msg-1" },
          {
            type: "tool-input-available",
            toolCallId: "py-study-1",
            toolName: "run_comfy_workflow",
            input: { workflow: "krea2-pixel-ref" },
          },
          { type: "text-start", id: "txt-heal-1" },
          { type: "text-delta", id: "txt-heal-1", delta: "Started timing pass" },
        ],
      });

      const viewport = page.locator("[data-workshop-viewport]");
      await expect(viewport).toContainText("Started timing pass", { timeout: 15_000 });

      // Wait for at least one AuthoringFollowUps poll to observe activeMessageId === "asst-msg-1"
      await page.waitForTimeout(2200);

      // Now blackhole WS and finish on server
      await backendPost("/__test/blackhole-ws", { enabled: true });
      await backendPost("/__test/say", {
        chunks: [
          {
            type: "tool-output-available",
            toolCallId: "py-study-1",
            output: { items: [] },
          },
          {
            type: "text-delta",
            id: "txt-heal-1",
            delta: " and completed server-side verification.",
          },
          { type: "text-end", id: "txt-heal-1" },
        ],
      });
      await backendPost("/__test/end-turn");

      // Without any user click, polling reconciliation must settle the run, remove Stop,
      // and sync the full server-saved message text!
      await expect(viewport).toContainText(
        "Started timing pass and completed server-side verification.",
        { timeout: 12_000 }
      );
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("4. Genuine follow-up error renders styled, flush-aligned composerAlert inside composer and clears on typing", async ({
    browser,
  }) => {
    const projectId = "proj-composer-alert-e2e";
    const threadId = "thread-composer-alert-e2e";
    await backendPost("/__test/reset", {
      projectId,
      threadId,
      title: "Composer Alert Layout",
    });

    const { context, page } = await openWorkshopPage(browser, projectId, threadId);
    try {
      const composer = page.locator("[data-workshop-composer]");
      await composer.fill("Start long art pass.");
      await composer.press("Enter");
      await waitForRunCount(1);

      await backendPost("/__test/say", {
        chunks: [
          { type: "start", messageId: "asst-msg-1" },
          { type: "text-start", id: "txt-alert-1" },
          { type: "text-delta", id: "txt-alert-1", delta: "Working on sprites..." },
        ],
      });
      await expect(page.locator("[data-workshop-viewport]")).toContainText(
        "Working on sprites...",
        { timeout: 15_000 }
      );

      await backendPost("/__test/fail-next-followup", {
        errorText: "Workshop queue service temporarily unavailable. Please try again.",
      });

      await composer.fill("Make the outline crisp 1px dark indigo.");
      await page.getByRole("button", { name: "Steer", exact: true }).click();

      const alert = page.locator('form [role="alert"], [class*="composer"] [role="alert"]').first();
      await expect(alert).toBeVisible({ timeout: 10_000 });
      await expect(alert).toContainText(
        "Workshop queue service temporarily unavailable. Please try again."
      );

      const composerRoot = alert.locator("xpath=ancestor::form[1]");
      const composerBox = await composerRoot.boundingBox();
      const alertBox = await alert.boundingBox();
      const inputBox = await composer.boundingBox();
      expect(composerBox).not.toBeNull();
      expect(alertBox).not.toBeNull();
      expect(inputBox).not.toBeNull();

      // Verify flush horizontal alignment inside .composer and vertical placement above textarea
      expect(alertBox!.x).toBeGreaterThanOrEqual(composerBox!.x + 8);
      expect(alertBox!.x + alertBox!.width).toBeLessThanOrEqual(
        composerBox!.x + composerBox!.width - 8
      );
      expect(alertBox!.y).toBeGreaterThanOrEqual(composerBox!.y + 4);
      expect(alertBox!.y + alertBox!.height).toBeLessThanOrEqual(inputBox!.y + 6);

      // Save pixel-accurate screenshot of the composer with the alert banner for visual inspection
      await composerRoot.screenshot({ path: COMPOSER_ALERT_SCREENSHOT_PATH });

      // Typing in composer automatically dismisses the alert banner
      await composer.type("!");
      await expect(alert).toHaveCount(0);

      await backendPost("/__test/end-turn");
    } finally {
      await context.close();
    }
  });
});
