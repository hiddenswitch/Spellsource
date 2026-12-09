import { expect } from "@playwright/test";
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

test("desktop hand expands when it fits and tucks away after resizing", async ({ page, isMobile, driveGuestIntoMatch }, testInfo) => {
  test.skip(isMobile, "Mouse hand layout; touch keeps its existing tray");
  test.setTimeout(300_000);
  const graphql = await watchGraphQL(page);
  await page.goto("/game");
  await waitForClient(page);
  await driveGuestIntoMatch(page, graphql);
  // Keep the initial cards. The button sits 64 canvas units above the bottom edge.
  const canvas = page.locator("canvas");
  const size = await canvas.evaluate(c => ({ width: (c as HTMLCanvasElement).width, height: (c as HTMLCanvasElement).height }));
  const bounds = (await canvas.boundingBox())!;
  const scale = Math.min(2, size.width / 400, size.height / 400);

  const layout = () => page.evaluate(() => (window as unknown as {
    __spellsourceHandLayout?: { count: number; expanded: boolean; bottom: number; top: number;
      left: number; right: number; width: number; height: number; hovered: number; descriptions: number; largeFaces: number };
  }).__spellsourceHandLayout);
  await expect.poll(async () => {
    const count = (await layout())?.count ?? 0;
    if (count === 0) {
      // Unity processes input on rendered frames. Keep the pointer over the button
      // until the hand appears; moving it away immediately can lose the click.
      const targets = await queryUnityUiTargets(page);
      const confirmBtn = targets.find(t => /confirm|done|keep/i.test(t.label) || /confirm/i.test(t.name));
      const clickX = bounds.x + bounds.width * (confirmBtn ? confirmBtn.fx : 0.5);
      const clickY = bounds.y + bounds.height * (confirmBtn ? confirmBtn.fy : (1 - 64 * scale / size.height));
      await page.mouse.click(clickX, clickY, { delay: 100 });
    }
    return count;
  }, { timeout: 30_000, intervals: [1_000] }).toBeGreaterThan(0);
  await page.mouse.move(0, 0);

  // Cross the existing board's 1.25 aspect threshold, then portrait and compact layouts.
  for (const viewport of [
    { width: 2560, height: 1440, expanded: true },
    { width: 1600, height: 1279, expanded: true },
    { width: 1600, height: 1281, expanded: false },
    { width: 1600, height: 2560, expanded: true },
    { width: 960, height: 600, expanded: false },
    { width: 2560, height: 1440, expanded: true },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const { expanded } = viewport;
    await expect.poll(async () => {
      const value = await layout();
      return !!value && value.width === viewport.width && value.height === viewport.height &&
        value.largeFaces === (expanded ? value.count : 0) && value.expanded === expanded && (expanded
          ? value.descriptions === value.count && value.bottom >= 0 && value.top <= value.height && value.left >= 0 && value.right <= value.width
          : value.bottom < 0);
    }, { timeout: 20_000 }).toBe(true);
    if (expanded) {
      const value = (await layout())!;
      const box = (await canvas.boundingBox())!;
      // Aim at the upper half of the first card, well above the old tucked-away hit area.
      const x = value.left + (value.right - value.left) / value.count / 2;
      const y = value.bottom + (value.top - value.bottom) * 0.75;
      await page.mouse.move(box.x + x * box.width / value.width, box.y + (value.height - y) * box.height / value.height);
      await expect.poll(async () => (await layout())?.hovered ?? 0).toBeGreaterThan(0);
      await page.mouse.move(0, 0);
      await expect.poll(async () => (await layout())?.hovered).toBe(0);
    }
    await testInfo.attach(`hand-${viewport.width}x${viewport.height}`, {
      body: await page.screenshot(), contentType: "image/png",
    });
  }
});
