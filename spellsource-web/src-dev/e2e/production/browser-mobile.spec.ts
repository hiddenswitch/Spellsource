import {useGuestSession} from "./client";
import { expect, type Page } from "@playwright/test";
import { currentGameId, handLayout, queryUnityUiTargets, test, waitForClient, watchGraphQL } from "./client";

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
  await useGuestSession(page);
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
  await useGuestSession(page);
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
