import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import sharp from "sharp";

const BACKEND_URL = "http://127.0.0.1:3206";

const ALICE = {
  sub: "owner-a",
  username: "alice",
  displayName: "Alice Designer",
  token: "tok-owner-a",
};

async function backendPost(path: string, body: Record<string, unknown> = {}): Promise<void> {
  const res = await fetch(`${BACKEND_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Backend ${path} failed (${res.status})`);
  }
}

async function waitForRunCount(minRuns: number): Promise<void> {
  await expect
    .poll(async () => {
      const res = await fetch(`${BACKEND_URL}/__test/status`);
      const json = (await res.json()) as { runCount: number };
      return json.runCount;
    })
    .toBeGreaterThanOrEqual(minRuns);
}

function buildLongProductionLikeMessages(projectId: string, threadId: string) {
  // 26 messages modeled on production thread 75b0b6e5-ffaf-4d32-b911-b799e94e5073:
  // long design prose, artwork previews, StudyPresentation animations, and multi-step tool turns.
  const messages: Array<Record<string, unknown>> = [];
  for (let turn = 1; turn <= 13; turn++) {
    messages.push({
      id: `hist-u-${turn}`,
      threadId,
      projectId,
      authorSub: ALICE.sub,
      role: "user",
      status: "COMPLETE",
      partsJson: [
        {
          type: "text",
          text: `Turn ${turn}: Refine Chrono Lancer's cast silhouette, projectile arc, and impact timing so every pixel aligns cleanly on the battlefield grid.`,
        },
      ],
    });

    const hasDelayedUpperArtwork = turn === 3 || turn === 5;
    const hasStudyPreview = turn === 8 || turn === 12;
    const assistantParts: Array<Record<string, unknown>> = [
      {
        type: "reasoning",
        text: `**Evaluating pass ${turn}**\n\nChecking frame cadence and silhouette contrast across caster and defender seats.`,
      },
      {
        type: "text",
        text:
          `Pass ${turn} notes: Adjusted the emerald spear trail spacing, tightened the 12 FPS burst cels, and verified crisp pixel borders against dark and bright boards.\n\n` +
          (hasDelayedUpperArtwork
            ? `![Concept pass ${turn}](/api/authoring/uploads?delayed=turn${turn}&name=concept-${turn}.png)\n\n`
            : "") +
          (hasStudyPreview
            ? `[Cast](/workspace/artifacts/pass${turn}/effect-preview.webp)\n\n`
            : "") +
          ` Verified frame hold and hit-stop readability across four consecutive combat beats for pass ${turn}.`,
      },
    ];

    messages.push({
      id: `hist-a-${turn}`,
      threadId,
      projectId,
      authorSub: "assistant",
      role: "assistant",
      status: "COMPLETE",
      partsJson: assistantParts,
    });
  }
  return messages;
}

async function openAuthoringSession(
  browser: Browser,
  options: {
    projectId: string;
    threadId: string;
    hasTouch?: boolean;
    releaseDelayedArtwork: () => boolean;
    pngTallBuffer: Buffer;
    webpClipBuffer: Buffer;
  },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: { width: 1360, height: 840 },
    hasTouch: options.hasTouch ?? false,
  });
  const page = await context.newPage();

  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        user: { name: ALICE.displayName, email: "alice@spellsource.test" },
        token: { sub: ALICE.sub, accessToken: ALICE.token },
        expires: "2099-01-01T00:00:00.000Z",
      },
    }),
  );

  const summary = {
    id: options.threadId,
    projectId: options.projectId,
    projectTitle: "Chrono Lancer VFX",
    title: "Chrono Lancer VFX",
    isArchived: false,
  };

  await page.route("**/api/authoring/projects*", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("view") === "conversations") {
      return route.fulfill({ json: { threads: [summary] } });
    }
    return route.fulfill({
      json: {
        project: {
          id: options.projectId,
          title: summary.title,
          ownerSub: ALICE.sub,
          threads: [summary],
          chatThread: summary,
          headRevision: { id: "rev-1", cardsMap: {} },
        },
        snapshots: [],
      },
    });
  });

  await page.route("**/api/authoring/uploads*", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("delayed")) {
      // Hold upper-thread images until the reader is scrolled up mid-thread!
      const deadline = Date.now() + 15_000;
      while (!options.releaseDelayedArtwork() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 30));
      }
      return route.fulfill({
        body: options.pngTallBuffer,
        contentType: "image/png",
      });
    }
    return route.fulfill({
      body: options.webpClipBuffer,
      contentType: "image/webp",
    });
  });

  await page.goto(`/authoring/${options.projectId}?threadId=${options.threadId}`);
  return { context, page };
}

function startActiveStreamingStorm(opts: { stepPrefix: string }) {
  let stopped = false;
  let tick = 0;

  const loop = (async () => {
    await backendPost("/__test/say", {
      chunks: [
        { type: "start" },
        { type: "reasoning-start", id: `${opts.stepPrefix}-r1` },
        {
          type: "reasoning-delta",
          id: `${opts.stepPrefix}-r1`,
          delta: "**Inspecting trajectory & sort layers**\n\nMeasuring caster-to-defender missile arc.",
        },
      ],
    });

    while (!stopped) {
      tick++;
      const chunks: Array<Record<string, unknown>> = [];

      if (tick === 2) {
        // Complete reasoning and start a behind-the-scenes tool + visible ComfyUI tool progress bar
        chunks.push(
          { type: "reasoning-end", id: `${opts.stepPrefix}-r1` },
          {
            type: "tool-input-available",
            toolCallId: `${opts.stepPrefix}-py`,
            toolName: "run_workspace_python",
            input: { code: "print('study')" },
          },
          {
            type: "tool-output-available",
            toolCallId: `${opts.stepPrefix}-py`,
            output: { stdout: "ok" },
          },
          {
            type: "tool-input-available",
            toolCallId: `${opts.stepPrefix}-comfy`,
            toolName: "run_comfy_workflow",
            input: { workflow: "krea2-pixel-ref" },
          },
          { type: "text-start", id: `${opts.stepPrefix}-txt` },
        );
      } else if (tick > 2) {
        // Alternate progress updates, collapses, and multi-line text growth every 30ms
        if (tick === 8) {
          // Collapse the running ComfyUI progress bar (causes scrollHeight shrinkage mid-stream!)
          chunks.push({
            type: "tool-output-available",
            toolCallId: `${opts.stepPrefix}-comfy`,
            output: { items: [] },
          });
        } else if (tick < 8) {
          chunks.push({
            type: "message-metadata",
            messageMetadata: {
              activity: {
                [`${opts.stepPrefix}-comfy`]: {
                  startedAt: Date.now() - tick * 1000,
                  progress: { stage: "drawing", step: tick, steps: 12 },
                },
              },
            },
          });
        }
        chunks.push({
          type: "text-delta",
          id: `${opts.stepPrefix}-txt`,
          delta: `Frame ${tick}: calibrating 50-PPU shard velocity and defender hit-flash timing.\n`,
        });
      }

      if (chunks.length > 0 && !stopped) {
        await backendPost("/__test/say", { chunks }).catch(() => undefined);
      }
      await new Promise((r) => setTimeout(r, 30));
    }
  })();

  return {
    stop: async () => {
      stopped = true;
      await loop;
      await backendPost("/__test/say", {
        chunks: [{ type: "text-end", id: `${opts.stepPrefix}-txt` }],
      }).catch(() => undefined);
      await backendPost("/__test/end-turn").catch(() => undefined);
    },
  };
}

test.describe("Authoring Chat Scroll-Up & Reader Anchor Preservation During Live Streaming", () => {
  let pngTallBuffer: Buffer;
  let webpClipBuffer: Buffer;

  test.beforeAll(async () => {
    pngTallBuffer = await sharp({
      create: {
        width: 320,
        height: 280,
        channels: 4,
        background: { r: 44, g: 128, b: 108, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const rawWebp = Buffer.alloc(256 * 384 * 3, 40);
    rawWebp.fill(180, rawWebp.length / 2);
    webpClipBuffer = await sharp(rawWebp, {
      raw: { width: 256, height: 384, channels: 3, pageHeight: 192 },
    })
      .webp({ delay: [80, 80] })
      .toBuffer();
  });

  test("wheel, embedded Unity canvas wheel, keyboard, older media resize anchor preservation, and own-send re-pin all work reliably during active streaming", async ({
    browser,
  }) => {
    const projectId = "proj-scroll-e2e";
    const threadId = "thread-scroll-e2e";
    let releaseDelayed = false;

    await backendPost("/__test/reset", {
      projectId,
      threadId,
      title: "Chrono Lancer VFX",
      initialMessages: buildLongProductionLikeMessages(projectId, threadId),
    });

    const { context, page } = await openAuthoringSession(browser, {
      projectId,
      threadId,
      releaseDelayedArtwork: () => releaseDelayed,
      pngTallBuffer,
      webpClipBuffer,
    });

    try {
      const viewport = page.locator("[data-workshop-viewport]");
      await expect(page.locator("[data-message-id='hist-a-13']")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);

      // 1. Initial load starts pinned at the bottom
      await expect
        .poll(() =>
          viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
        )
        .toBeLessThan(8);

      // Start an active streaming response with tool progress, thinking collapses, and 30ms token deltas
      const composer = page.getByRole("textbox", { name: "Message", exact: true });
      await composer.fill("Stream the full cast, missile, and impact analysis.");
      await page.getByRole("button", { name: "Send message" }).click();
      await waitForRunCount(1);

      const storm = startActiveStreamingStorm({ stepPrefix: "run1" });
      try {
        await expect(page.getByText(/Frame 3: calibrating/)).toBeVisible();

        // While untouched, viewport continues following the bottom as streaming grows
        await expect
          .poll(() =>
            viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
          )
          .toBeLessThan(16);

        // 2. Small explicit upward mouse wheel tick (-55px) immediately unpins and NEVER snaps back!
        const box = (await viewport.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.wheel(0, -55);
        await page.mouse.wheel(0, -240);

        await expect
          .poll(() =>
            viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
          )
          .toBeGreaterThan(200);

        const topAfterWheel = await viewport.evaluate((el) => el.scrollTop);
        const heightBeforeMoreChunks = await viewport.evaluate((el) => el.scrollHeight);

        // Wait for additional streaming chunks + ComfyUI progress collapse to mutate scrollHeight
        await expect
          .poll(() => viewport.evaluate((el) => el.scrollHeight))
          .toBeGreaterThan(heightBeforeMoreChunks + 80);

        // Reader must NOT have been yanked downward toward the growing bottom!
        const topDuringContinuedStream = await viewport.evaluate((el) => el.scrollTop);
        expect(Math.abs(topDuringContinuedStream - topAfterWheel)).toBeLessThanOrEqual(4);

        // 3. Scroll up mid-thread to read hist-a-7, then release delayed 280px images in hist-a-3 & hist-a-5 ABOVE!
        await page.mouse.wheel(0, -1400);
        const targetReaderMsg = page.locator("[data-message-id='hist-a-8']");
        await targetReaderMsg.scrollIntoViewIfNeeded();
        // Nudge wheel slightly so hist-a-8 sits cleanly inside the upper half of the viewport
        await page.mouse.wheel(0, -80);
        await page.waitForTimeout(60);

        const offsetBeforeUpperMediaLoad = await page.evaluate(() => {
          const vp = document.querySelector<HTMLElement>("[data-workshop-viewport]")!;
          const msg = document.querySelector<HTMLElement>("[data-message-id='hist-a-8']")!;
          return msg.getBoundingClientRect().top - vp.getBoundingClientRect().top;
        });

        // Force upper lazy images to load and also inject a 320px dynamic Unity/media resize in hist-a-4 above!
        releaseDelayed = true;
        await page.evaluate(() => {
          for (const img of document.querySelectorAll<HTMLImageElement>(
            "[data-workshop-viewport] img[loading='lazy']",
          )) {
            img.loading = "eager";
          }
          const upperMsg = document.querySelector<HTMLElement>("[data-message-id='hist-a-4']")!;
          const mediaBox = document.createElement("div");
          mediaBox.style.height = "320px";
          mediaBox.textContent = "Loaded upper Unity preview";
          upperMsg.appendChild(mediaBox);
        });

        await expect
          .poll(() =>
            page.evaluate(() => {
              const imgs = Array.from(
                document.querySelectorAll<HTMLImageElement>(
                  "[data-message-id='hist-a-3'] img, [data-message-id='hist-a-5'] img",
                ),
              );
              return imgs.length === 2 && imgs.every((i) => i.complete && i.naturalHeight > 200);
            }),
          )
          .toBe(true);

        // Wait a few more streaming frames at the bottom at the same time
        await page.waitForTimeout(150);

        const offsetAfterUpperMediaLoad = await page.evaluate(() => {
          const vp = document.querySelector<HTMLElement>("[data-workshop-viewport]")!;
          const msg = document.querySelector<HTMLElement>("[data-message-id='hist-a-8']")!;
          return msg.getBoundingClientRect().top - vp.getBoundingClientRect().top;
        });

        // Reader's visual line must stay stationary within <= 2px despite >800px of upper growth + bottom streaming!
        expect(Math.abs(offsetAfterUpperMediaLoad - offsetBeforeUpperMediaLoad)).toBeLessThanOrEqual(
          2,
        );

        // 4. Scroll back down to the bottom manually -> bottom-following resumes automatically!
        await page.keyboard.press("End");
        await expect
          .poll(() =>
            viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
          )
          .toBeLessThan(16);
        const heightAtRepin = await viewport.evaluate((el) => el.scrollHeight);
        await expect
          .poll(() => viewport.evaluate((el) => el.scrollHeight))
          .toBeGreaterThan(heightAtRepin + 40);
        await expect
          .poll(() =>
            viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
          )
          .toBeLessThan(16);

        // 5. Keyboard PageUp (from document.body focus!) unpins and scrolls upward during active streaming!
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
        await page.keyboard.press("PageUp");
        await expect
          .poll(() =>
            viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
          )
          .toBeGreaterThan(300);

        // 6. Mount an embedded Unity-style canvas at the bottom with window-capture wheel guard,
        // re-pin to bottom, hover the canvas, and wheel up directly over the canvas while streaming!
        await page.evaluate(() => {
          const vp = document.querySelector<HTMLElement>("[data-workshop-viewport]")!;
          const lastMsg = vp.querySelector<HTMLElement>("[data-message-id]:last-of-type")!;
          const canvas = document.createElement("canvas");
          canvas.setAttribute("data-testid", "embedded-unity-scroll-probe");
          canvas.style.display = "block";
          canvas.style.width = "640px";
          canvas.style.height = "360px";
          canvas.style.background = "#1d2230";
          lastMsg.appendChild(canvas);
        });
        await page.keyboard.press("End");
        await expect
          .poll(() =>
            viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
          )
          .toBeLessThan(16);
        const probeCanvas = page.getByTestId("embedded-unity-scroll-probe");
        await expect(probeCanvas).toBeVisible();
        await probeCanvas.hover();
        await page.mouse.wheel(0, -180);

        await expect
          .poll(() =>
            viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
          )
          .toBeGreaterThan(120);

        // 7. Explicit own-user Steer send while scrolled up scrolls back to bottom!
        await composer.fill("Keep the emerald core bright on impact.");
        await composer.press("Enter");
        await expect
          .poll(() =>
            viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
          )
          .toBeLessThan(24);
      } finally {
        await storm.stop();
      }
    } finally {
      await context.close();
    }
  });

  test("touch upward swipe unpins reliably during active streaming without snapping back", async ({
    browser,
  }) => {
    const projectId = "proj-scroll-touch";
    const threadId = "thread-scroll-touch";

    await backendPost("/__test/reset", {
      projectId,
      threadId,
      title: "Chrono Lancer Touch Scroll",
      initialMessages: buildLongProductionLikeMessages(projectId, threadId),
    });

    const { context, page } = await openAuthoringSession(browser, {
      projectId,
      threadId,
      hasTouch: true,
      releaseDelayedArtwork: () => true,
      pngTallBuffer,
      webpClipBuffer,
    });

    try {
      const viewport = page.locator("[data-workshop-viewport]");
      await expect(page.locator("[data-message-id='hist-a-13']")).toBeVisible();

      const composer = page.getByRole("textbox", { name: "Message", exact: true });
      await composer.fill("Stream mobile preview adjustments.");
      await page.getByRole("button", { name: "Send message" }).click();
      await waitForRunCount(1);

      const storm = startActiveStreamingStorm({ stepPrefix: "touch1" });
      try {
        await expect(page.getByText(/Frame 3: calibrating/)).toBeVisible();

        // Dispatch a real CDP touch gesture dragging finger downward (scrolling UP into history)
        const box = (await viewport.boundingBox())!;
        const cx = Math.round(box.x + box.width / 2);
        const startY = Math.round(box.y + box.height * 0.35);
        const endY = Math.round(box.y + box.height * 0.78);
        const cdp = await context.newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: cx, y: startY, id: 1 }],
        });
        for (let step = 1; step <= 6; step++) {
          const y = Math.round(startY + ((endY - startY) * step) / 6);
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: cx, y, id: 1 }],
          });
          await page.waitForTimeout(16);
        }
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });

        await expect
          .poll(() =>
            viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
          )
          .toBeGreaterThan(150);

        const topAfterSwipe = await viewport.evaluate((el) => el.scrollTop);
        const heightAfterSwipe = await viewport.evaluate((el) => el.scrollHeight);

        // Wait for continued streaming growth and verify zero snap-back
        await expect
          .poll(() => viewport.evaluate((el) => el.scrollHeight))
          .toBeGreaterThan(heightAfterSwipe + 80);

        const topLater = await viewport.evaluate((el) => el.scrollTop);
        expect(Math.abs(topLater - topAfterSwipe)).toBeLessThanOrEqual(8);
      } finally {
        await storm.stop();
      }
    } finally {
      await context.close();
    }
  });
});
