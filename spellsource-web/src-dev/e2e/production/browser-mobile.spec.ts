import { expect, type Page } from "@playwright/test";
import { currentGameId, queryUnityUiTargets, test, waitForClient, watchGraphQL } from "./client";

// Telemetry availability is independent of player startup and can emit WebKit
// page errors when the external analytics endpoint rejects cross-origin requests.
test.beforeEach(async ({ page }) => {
  await page.route("https://cdp.cloud.unity3d.com/**", route => route.fulfill({
    status: 204, headers: { "access-control-allow-origin": "*" },
  }));
});

test("the exact candidate starts at the device viewport", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/game");
  await waitForClient(page);
  await expect(page.getByText("Spellsource could not continue.")).toBeHidden();
  await expect(page.locator("canvas")).toBeVisible();
  if (process.env.SPELLSOURCE_EXPECTED_BUILD_ID) {
    await expect(page.locator("html")).toHaveAttribute("data-webgl-build", process.env.SPELLSOURCE_EXPECTED_BUILD_ID);
  }
  const canvas = await page.locator("canvas").evaluate(c => ({ width: (c as HTMLCanvasElement).width, css: c.clientWidth }));
  expect(canvas.width).toBeLessThanOrEqual(canvas.css * 2 + 1);
  expect(errors).toEqual([]);
});

const handLayout = (page: Page) => page.evaluate(() => (window as unknown as {
    __spellsourceHandLayout?: { count: number; expanded: boolean; bottom: number; top: number;
      left: number; right: number; width: number; height: number; hovered: number; descriptions: number; largeFaces: number; rows: number };
  }).__spellsourceHandLayout);

async function keepOpeningHand(page: Page, touch = false) {
  const canvas = page.locator("canvas");
  const bounds = (await canvas.boundingBox())!;

  await expect.poll(async () => {
    const targets = await queryUnityUiTargets(page);
    // The native touch tray exposes its card targets directly; the fine-pointer reporter is absent on phones.
    if (touch && targets.some(t => /Hand/i.test(t.parentName) && /^\d+ id=/.test(t.name))) return 1;
    const count = (await handLayout(page))?.count ?? 0;
    if (count === 0) {
      // Unity processes input on rendered frames. Keep the pointer over the button
      // until the hand appears; moving it away immediately can lose the click.
      const confirmBtn = targets.find(t => /^(mulligan|confirm|done|keep)$/i.test(t.label) || /mulligan button|confirm/i.test(t.name));
      if (!confirmBtn) return 0;
      const clickX = bounds.x + bounds.width * confirmBtn.fx;
      const clickY = bounds.y + bounds.height * confirmBtn.fy;
      if (touch) await page.touchscreen.tap(clickX, clickY);
      else await page.mouse.click(clickX, clickY, { delay: 100 });
    }
    return count;
  }, { timeout: 30_000, intervals: [1_000] }).toBeGreaterThan(0);
}

test("a touch session recovers offline and after closing the tab", async ({ page, context, request, isMobile, driveGuestIntoMatch }) => {
  test.skip(!isMobile, "Desktop recovery is covered separately");
  test.setTimeout(300_000);
  const graphql = await watchGraphQL(page);
  await page.goto("/game");
  await waitForClient(page);
  const { userId, token } = await driveGuestIntoMatch(page, graphql, true);
  const gameId = await currentGameId(request, graphql.origin, token);
  expect(gameId).toBeTruthy();
  await expect(page.locator("html")).toHaveAttribute("data-game-session", "live", { timeout: 30_000 });

  await keepOpeningHand(page, true);
  await expect.poll(async () => {
    const cards = (await queryUnityUiTargets(page)).filter(t => /Hand/i.test(t.parentName) && /^\d+ id=/.test(t.name));
    return cards.length > 0 && cards.every(t => t.fy > .75 && t.yMax > .99);
  }).toBe(true);

  await context.setOffline(true);
  await expect(page.getByTestId("game-recovery")).toBeVisible({ timeout: 12_000 });
  await expect(page.locator("html")).toHaveAttribute("data-game-session", "reconnecting");
  graphql.clear();
  await context.setOffline(false);
  await graphql.waitFor("connectToGame", 30_000, value => value === true);
  await expect(page.locator("html")).toHaveAttribute("data-game-session", "live", { timeout: 30_000 });
  expect(await currentGameId(request, graphql.origin, token)).toBe(gameId);

  await page.close();
  const reopened = await context.newPage();
  const restored = await watchGraphQL(reopened);
  await reopened.goto("/game");
  await waitForClient(reopened);
  expect((await restored.waitFor("account", 60_000, (a) => typeof a?.id === "string" && a.id.length > 0)).id).toBe(userId);
  expect(await restored.waitFor("isInMatch", 60_000, Boolean)).toBe(gameId);
  await expect(reopened.locator("html")).toHaveAttribute("data-game-session", "live", { timeout: 30_000 });
  expect(restored.seen.some(event => event.key === "createAccount")).toBe(false);
});

test("desktop hand stays visible and interactive across board layouts", async ({ page, isMobile, driveGuestIntoMatch }, testInfo) => {
  test.skip(isMobile, "Mouse hand layout; touch keeps its existing tray");
  test.setTimeout(300_000);
  const graphql = await watchGraphQL(page);
  await page.goto("/game");
  await waitForClient(page);
  await driveGuestIntoMatch(page, graphql);
  const canvas = page.locator("canvas");
  await keepOpeningHand(page);
  await page.mouse.move(0, 0);

  // Cross the existing board's 1.25 aspect threshold, then portrait and compact layouts.
  for (const viewport of [
    { width: 2560, height: 1440 },
    { width: 1600, height: 1279 },
    { width: 1600, height: 1281 },
    { width: 1600, height: 2560 },
    { width: 960, height: 600 },
    { width: 2560, height: 1440 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    // A draw can change the number and bounds of cards during a live turn.
    // Aim from the same one-row sample we validate and reacquire it if a draw intervenes.
    await expect(async () => {
      const value = await handLayout(page);
      if (!value) throw new Error("The desktop hand has not been measured");
      expect(value).toMatchObject({ ...viewport, rows: 1, largeFaces: 0, expanded: true, descriptions: value.count });
      expect(value.count).toBeGreaterThan(0);
      expect(value.bottom).toBeGreaterThanOrEqual(0);
      expect(value.top).toBeLessThanOrEqual(value.height);
      expect(value.left).toBeGreaterThanOrEqual(0);
      expect(value.right).toBeLessThanOrEqual(value.width);
      const box = (await canvas.boundingBox())!;
      const x = value.left + (value.right - value.left) / value.count / 2;
      const y = value.bottom + (value.top - value.bottom) * 0.75;
      await page.mouse.move(box.x + x * box.width / value.width, box.y + (value.height - y) * box.height / value.height);
      await expect.poll(async () => (await handLayout(page))?.hovered ?? 0, { timeout: 2_000 }).toBeGreaterThan(0);
    }).toPass({ timeout: 20_000 });
    await page.mouse.move(0, 0);
    await expect.poll(async () => (await handLayout(page))?.hovered).toBe(0);
    await testInfo.attach(`hand-${viewport.width}x${viewport.height}`, {
      body: await page.screenshot(), contentType: "image/png",
    });
  }
});
