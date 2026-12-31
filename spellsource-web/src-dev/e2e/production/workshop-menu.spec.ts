import {useGuestSession} from "./client";
import { expect, type Page } from "@playwright/test";
import { waitForBrowserAccount, queryUnityGameState, queryUnityUiTargets, test, waitForClient, watchGraphQL, type UnityUiTargetSpec } from "./client";

const staged = process.env.SPELLSOURCE_EXPECTED_BUILD_ID;
const pathFor = (url: string) => staged ? url + "?buildId=" + encodeURIComponent(staged) : url;

async function target(page: Page, predicate: (item: UnityUiTargetSpec) => boolean) {
  let match: UnityUiTargetSpec | undefined;
  await expect.poll(async () => {
    match = (await queryUnityUiTargets(page)).find(predicate);
    return Boolean(match);
  }, { timeout: 90_000, intervals: [300] }).toBe(true);
  return match!;
}

async function pointAt(page: Page, item: UnityUiTargetSpec) {
  const canvas = page.locator("canvas").last();
  await canvas.scrollIntoViewIfNeeded();
  const bounds = (await canvas.boundingBox())!;
  return { x: bounds.x + item.fx * bounds.width, y: bounds.y + item.fy * bounds.height };
}

async function click(page: Page, item: UnityUiTargetSpec) {
  const point = await pointAt(page, item);
  await page.mouse.click(point.x, point.y, {delay:80});
}

test("the Workshop menu keeps Escape and Replay inside the same Unity battlefield", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(pathFor("/try/spell_lightning_strike"));
  const startSeat = async (press: () => Promise<void>) => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/api/authoring/share-play") && r.ok()
        && r.request().postDataJSON()?.operation === "start_shared_match"),
      press(),
    ]);
    const payload = await response.json();
    const id = (payload.match ?? payload.session)?.sessionId;
    expect(id).toBeTruthy();
    return id;
  };
  const first = await startSeat(() => page.getByRole("button", { name: "Play this card" }).click());
  await expect.poll(async () => (await queryUnityGameState(page))?.turnCommandsEnabled, { timeout: 90_000 }).toBe(true);
  const hamburger = await target(page, item => item.name === "Button - Hamburger");
  await click(page, hamburger);
  await target(page, item => item.label === "Concede Match");
  const actions = await queryUnityUiTargets(page);
  const resume = actions.find(item => item.label === "Resume")!;
  const concede = actions.find(item => item.label === "Concede Match")!;
  const volume = actions.filter(item => item.name === "Slider" && item.parentName?.includes("Menu Drawer"));
  expect(volume).toHaveLength(2);
  for (const slider of volume) expect(slider.fy).toBeLessThan(concede.fy);
  expect(concede.fy).toBeLessThan(resume.fy);
  expect(actions.some(item => ["Friends and Chat", "Manage Account", "Return to Main Menu"].includes(item.label))).toBe(false);
  await page.locator("canvas").last().screenshot({ path: info.outputPath("workshop-menu.png") });
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await queryUnityUiTargets(page)).some(item => item.label === "Resume")).toBe(false);
  await page.keyboard.press("Escape");
  expect((await queryUnityGameState(page))?.currentRoute).toBe(12);
  await click(page, await target(page, item => item.label === "Concede Match"));
  await expect.poll(async () => {
    const state = await queryUnityGameState(page);
    return state?.isGameOver || state?.sessionPhase === "Ended";
  }, { timeout: 20_000 }).toBe(true);
  const canvas = page.locator("canvas").last();
  const originalCanvas = await canvas.elementHandle();
  const replay = await target(page, item => /^replay$/i.test(item.label));
  expect((await queryUnityUiTargets(page)).some(item => /^home$/i.test(item.label))).toBe(false);
  await canvas.screenshot({path: info.outputPath("workshop-end-game.png")});
  const next = await startSeat(() => click(page, replay));
  expect(next === first).toBe(false);
  await expect.poll(async () => {
    const state = await queryUnityGameState(page);
    return state?.sessionPhase === "Live" && !state.isGameOver && state.currentRoute === 12
      && state.turnNumber === 1 && state.turnCommandsEnabled;
  }, {timeout: 90_000}).toBe(true);
  expect(await canvas.evaluate((element, original) => element === original, originalCanvas)).toBe(true);
  await page.keyboard.press("Escape");
  expect((await queryUnityGameState(page))?.currentRoute).toBe(12);
  await canvas.screenshot({ path: info.outputPath("workshop-replayed.png") });
});

test("the standalone main menu retains its Friends action and native button faces", async ({ page }, info) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  await useGuestSession(page);
  await page.goto(pathFor("/game"));
  await waitForBrowserAccount(page);
  const friends = await target(page, item => /^Friends$/i.test(item.name) && /Friends/i.test(item.label));
  expect((await queryUnityGameState(page))?.currentRoute).toBe(2);
  const point = await pointAt(page, friends);
  await page.mouse.move(point.x, point.y);
  await page.locator("canvas").last().screenshot({ path: info.outputPath("standalone-menu-hover.png") });
  await page.mouse.down();
  try {
    await page.locator("canvas").last().screenshot({ path: info.outputPath("standalone-menu-pressed.png") });
  } finally {
    await page.mouse.up();
  }
  await expect.poll(async () => (await queryUnityGameState(page))?.currentRoute).toBe(11);
  await click(page, await target(page, item => /Button - Back/.test(item.name)));
  await expect.poll(async () => (await queryUnityGameState(page))?.currentRoute).toBe(2);
});

test("Friends and Chat opens from a standalone match and Back returns to the same battlefield", async ({page, driveGuestIntoMatch}) => {
  test.setTimeout(240_000);
  const graphql = await watchGraphQL(page);
  await useGuestSession(page);
  await page.goto(pathFor("/game"));
  await waitForClient(page);
  await driveGuestIntoMatch(page, graphql);
  await expect.poll(async () => (await queryUnityGameState(page))?.currentRoute).toBe(12);
  await click(page, await target(page, item => item.name === "Button - Hamburger"));
  await click(page, await target(page, item => item.interactable && /^Friends and Chat/.test(item.label)));
  await expect.poll(async () => (await queryUnityGameState(page))?.currentRoute).toBe(11);
  await click(page, await target(page, item => /Button - Back/.test(item.name)));
  await expect.poll(async () => (await queryUnityGameState(page))?.currentRoute).toBe(12);
});

for (const loss of [
  { code: 1006, reason: "", message: "The connection to the game was interrupted." },
  { code: 1012, reason: "maintenance", message: "The game service is undergoing maintenance." },
]) {
  test(`a game transport close (${loss.code}) explains the interruption and recovers the same seat`, async ({ page }) => {
    let breakTransport: (() => Promise<void>) | undefined;
    let gameSubscriptions = 0;
    let suspended = false;
    await page.routeWebSocket(/\/subscriptions(?:\?|$)/, socket => {
      const server = socket.connectToServer();
      server.onMessage(message => { if (!suspended) socket.send(message); });
      socket.onMessage(message => {
        const frame = JSON.parse(message.toString());
        if (frame.type === "subscribe" && /\bgameMessages\s*\(/.test(frame.payload?.query || "")) {
          gameSubscriptions++;
          breakTransport = () => socket.close({ code: loss.code, reason: loss.reason });
        }
        server.send(message);
      });
    });
    let launches = 0;
    page.on("request", req => {
      if (req.url().endsWith("/api/authoring/share-play") && req.postDataJSON()?.operation === "start_shared_match") launches++;
    });
    const responseFor = (operation: string) => page.waitForResponse(res =>
      res.url().endsWith("/api/authoring/share-play") && res.request().postDataJSON()?.operation === operation && res.ok());
    await page.goto(pathFor("/try/spell_lightning_strike"));
    const first = responseFor("start_shared_match");
    await page.getByRole("button", { name: "Play this card" }).click();
    const original = (await (await first).json()).match;
    await expect.poll(async () => (await queryUnityGameState(page))?.turnCommandsEnabled, { timeout: 90_000 }).toBe(true);
    const turn = (await queryUnityGameState(page))!.turnNumber;
    expect(breakTransport).toBeDefined();
    const subscriptionsBeforeClose = gameSubscriptions;
    const canvas = page.locator("canvas").last();
    const originalCanvas = await canvas.elementHandle();
    // Simulate a background tab without incoming frames for longer than the 8s
    // liveness timeout. Returning to a healthy socket must not replace the seat.
    if (loss.code === 1006) {
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      suspended = true;
      await page.waitForTimeout(9500);
      suspended = false;
      await expect(page.getByTestId("game-recovery")).toHaveCount(0);
    }
    await page.evaluate(() => {
      Reflect.deleteProperty(document, "visibilityState");
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await page.waitForTimeout(3500);
    expect(gameSubscriptions).toBe(subscriptionsBeforeClose);
    await expect(page.getByTestId("game-recovery")).toHaveCount(0);
    const restored = responseFor("resume_match");
    await breakTransport!();
    await expect(page.getByText(loss.message, { exact: true })).toBeVisible();
    const reconnect = page.getByRole("button", { name: "Reconnect to match" });
    await expect(reconnect).toBeVisible();
    if (loss.code === 1006) await reconnect.click();
    const seat = (await (await restored).json()).session;
    expect(seat.playerKey).toBe(original.playerKey);
    await expect.poll(() => gameSubscriptions, { timeout: 90_000 }).toBeGreaterThan(subscriptionsBeforeClose);
    await expect.poll(async () => (await queryUnityGameState(page))?.sessionPhase, { timeout: 90_000 }).toBe("Live");
    expect((await queryUnityGameState(page))!.turnNumber).toBe(turn);
    expect(await canvas.evaluate((element, original) => element === original, originalCanvas)).toBe(true);
    await expect(page.getByTestId("game-recovery")).toHaveCount(0);
    expect(launches).toBe(1);
  });
}
