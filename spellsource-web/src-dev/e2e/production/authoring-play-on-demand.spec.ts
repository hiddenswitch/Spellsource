import { expect, test } from "@playwright/test";
import { handLayout, queryUnityGameState, queryUnityUiTargets } from "./client";
import { countLaunches, waitForSeat } from "./share-play";

test("a guest opens a shared card, then plays the inline Unity match", async ({ page }, testInfo) => {
  const candidate = process.env.SPELLSOURCE_EXPECTED_BUILD_ID;
  const suspension = process.env.SPELLSOURCE_LONG_INVITE_TEST ? 100_000 : 2_000;
  test.setTimeout(240_000 + suspension);
  const launches = countLaunches(page);
  let exposedToken = false;
  let resizeLoop = false;
  page.on("websocket", socket => {
    const url = new URL(socket.url());
    if (url.pathname === "/subscriptions" && url.searchParams.has("accessToken")) exposedToken = true;
  });
  page.on("pageerror", error => {
    if (/ResizeObserver loop/.test(error.message)) resizeLoop = true;
  });
  await page.goto("/try/minion_beruel" + (candidate ? "?buildId=" + encodeURIComponent(candidate) : ""));
  const play = page.getByRole("button", { name: "Play this card" });
  await expect(play).toBeVisible();
  expect(launches()).toBe(0);
  await expect(page.getByTestId("spellsource-webgl-embedded-root").locator("canvas")).toHaveCount(0);
  const [original] = await Promise.all([waitForSeat(page, "start_shared_match"), play.click()]);
  await expect.poll(async () => {
    const state = await queryUnityGameState(page);
    return Boolean(state?.authenticated && state.sessionPhase === "Live" && state.totalEntityCount > 4
      && state.localPlayer.hp > 0 && state.legalActions.length > 0);
  }, { timeout: 90_000, intervals: [500] }).toBe(true);
  expect(launches()).toBe(1);
  const canvas = page.getByTestId("spellsource-webgl-embedded-root").locator("canvas");
  const frame = page.getByTestId("spellsource-webgl-embedded-root");
  for (const width of [480, 1100]) {
    await page.setViewportSize({ width, height: 850 });
    await expect.poll(() => frame.evaluate(node => {
      const drawing = node.querySelector("canvas")!.getBoundingClientRect();
      return Math.max(Math.abs(node.clientHeight - drawing.height), Math.abs(node.clientWidth - drawing.width),
        Math.abs(drawing.width * 2 / 3 - drawing.height));
    })).toBeLessThan(2);
  }
  await canvas.screenshot({ path: testInfo.outputPath("shared-card-battlefield.png") });
  if (candidate) {
    const loaders = await page.evaluate(() => Array.from(document.scripts, script => new URL(script.src || location.href).pathname));
    expect(loaders.some(path => path.includes("/" + candidate + "/") && path.endsWith(".loader.js"))).toBe(true);
    // Change the simulated display on the same live hand. Its CSS box stays
    // inside the page even when Unity renders a full desktop framebuffer.
    const size = page.getByRole("combobox", { name: "Preview size" });
    for (const profile of ["desktop", "portrait", ""]) {
      await size.selectOption(profile);
      await expect.poll(async () => {
        const hand = await handLayout(page);
        if (!hand?.count || hand.rows !== 1) return false;
        if (profile === "desktop") {
          return Math.abs(hand.width - 1920) <= 1 && Math.abs(hand.height - 1080) <= 1 &&
            hand.largeFaces === hand.count && hand.bottom >= 0;
        }
        return hand.largeFaces === 0 && (profile === "portrait"
          ? Math.abs(hand.width - 1170) <= 1 && hand.height > hand.width
          : hand.width <= 1100 && hand.width > hand.height);
      }, { timeout: 20_000, message: `Hand layout in ${profile || "fit"} preview` }).toBe(true);
    }
    expect(launches()).toBe(1);
  }
  // Provide scroll room even on the short standalone share page.
  const spacer = await canvas.evaluateHandle(node => {
    const space = document.createElement("div");
    space.style.height = "200vh";
    document.body.append(space);
    space.scrollIntoView({block: "end", behavior: "instant"});
    return space;
  });
  await expect(canvas).not.toBeInViewport();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Page.setWebLifecycleState", {state: "frozen"});
    await new Promise(resolve => setTimeout(resolve, suspension));
  } finally {
    await cdp.send("Page.setWebLifecycleState", {state: "active"});
    await cdp.detach();
    await spacer.evaluate(node => node.remove());
  }
  await canvas.scrollIntoViewIfNeeded();
  await expect.poll(async () => (await queryUnityGameState(page))?.sessionPhase,
    {timeout: 45_000}).toBe("Live");
  expect(launches()).toBe(1);
  expect(resizeLoop).toBe(false);
  if (candidate) expect(exposedToken).toBe(false);
  const firstTurn = (await queryUnityGameState(page))!.turnNumber;
  await expect(async () => {
    // The website and player roll out independently. Click the rendered button
    // on this canvas, including the safe-area offset of the running player.
    const endTurn = (await queryUnityUiTargets(page)).find(target => target.name === "End Turn");
    if (!endTurn) throw new Error("Unity has no interactable End Turn button");
    const bounds = (await canvas.boundingBox())!;
    await canvas.click({ position: { x: bounds.width * endTurn.fx, y: bounds.height * endTurn.fy } });
    await expect.poll(async () => (await queryUnityGameState(page))?.turnNumber,
      { timeout: 3500, intervals: [300] }).toBeGreaterThan(firstTurn);
  }).toPass({ timeout: 15_000 });

  const playingTurn = (await queryUnityGameState(page))!.turnNumber;
  const [session] = await Promise.all([waitForSeat(page, "resume_match"), page.reload()]);
  expect(session.playerKey === original.playerKey).toBe(true);
  await expect.poll(async () => (await queryUnityGameState(page))?.turnNumber ?? 0,
    { timeout: 90_000 }).toBeGreaterThanOrEqual(playingTurn);
  expect(launches()).toBe(1);

  const [newSeat] = await Promise.all([
    waitForSeat(page, "start_shared_match"),
    page.getByRole("button", { name: "Restart match" }).click(),
  ]);
  expect(newSeat.playerKey === session.playerKey).toBe(false);
  await expect.poll(async () => (await queryUnityGameState(page))?.turnNumber ?? 0,
    { timeout: 90_000 }).toBeGreaterThan(0);
  expect(launches()).toBe(2);
});
