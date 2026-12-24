import { expect, test } from "@playwright/test";
import { queryUnityGameState, queryUnityUiTargets } from "./client";

test("a guest opens a shared card, then plays the inline Unity match", async ({ page }, testInfo) => {
  const candidate = process.env.SPELLSOURCE_EXPECTED_BUILD_ID;
  const suspension = process.env.SPELLSOURCE_LONG_INVITE_TEST ? 100_000 : 2_000;
  test.setTimeout(240_000 + suspension);
  let launches = 0;
  let exposedToken = false;
  let resizeLoop = false;
  page.on("websocket", socket => {
    const url = new URL(socket.url());
    if (url.pathname === "/subscriptions" && url.searchParams.has("accessToken")) exposedToken = true;
  });
  page.on("pageerror", error => {
    if (/ResizeObserver loop/.test(error.message)) resizeLoop = true;
  });
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/authoring/share-play"
      && request.postDataJSON()?.operation === "start_shared_match") launches++;
  });
  await page.goto("/try/minion_beruel" + (candidate ? "?buildId=" + encodeURIComponent(candidate) : ""));
  const play = page.getByRole("button", { name: "Play this card" });
  await expect(play).toBeVisible();
  expect(launches).toBe(0);
  await expect(page.getByTestId("spellsource-webgl-embedded-root").locator("canvas")).toHaveCount(0);
  await play.click();
  await expect.poll(async () => {
    const state = await queryUnityGameState(page);
    return Boolean(state?.authenticated && state.sessionPhase === "Live" && state.totalEntityCount > 4
      && state.localPlayer.hp > 0 && state.legalActions.length > 0);
  }, { timeout: 90_000, intervals: [500] }).toBe(true);
  expect(launches).toBe(1);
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
  expect(launches).toBe(1);
  expect(resizeLoop).toBe(false);
  if (candidate) expect(exposedToken).toBe(false);
  const firstTurn = (await queryUnityGameState(page))!.turnNumber;
  await expect(async () => {
    // Unity anchors End Turn at the right-center of its battlefield.
    const bounds = (await canvas.boundingBox())!;
    await canvas.click({ position: { x: bounds.width * 0.966, y: bounds.height * 0.502 } });
    await expect.poll(async () => (await queryUnityGameState(page))?.turnNumber,
      { timeout: 3500, intervals: [300] }).toBeGreaterThan(firstTurn);
  }).toPass({ timeout: 15_000 });

  const playingTurn = (await queryUnityGameState(page))!.turnNumber;
  const resumed = page.waitForResponse(response => response.url().endsWith("/api/authoring/share-play")
    && response.request().postDataJSON()?.operation === "resume_match" && response.ok());
  await page.reload();
  const session = (await (await resumed).json()).session;
  await expect.poll(async () => (await queryUnityGameState(page))?.turnNumber ?? 0,
    { timeout: 90_000 }).toBeGreaterThanOrEqual(playingTurn);
  expect(launches).toBe(1);

  const restarted = page.waitForResponse(response => response.url().endsWith("/api/authoring/share-play")
    && response.request().postDataJSON()?.operation === "start_shared_match" && response.ok());
  await page.getByRole("button", { name: "Restart match" }).click();
  const fresh = await (await restarted).json();
  const newSeat = fresh.session ?? fresh.match;
  expect(newSeat.playerKey).toBeTruthy();
  expect(newSeat.playerKey).not.toEqual(session.playerKey);
  await expect.poll(async () => (await queryUnityGameState(page))?.turnNumber ?? 0,
    { timeout: 90_000 }).toBeGreaterThan(0);
  expect(launches).toBe(2);
});

test("the native battlefield menu opens and a second click in hand cancels the selected spell", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/try/spell_lightning_strike");
  await page.getByRole("button", { name: "Play this card" }).click();
  await expect.poll(async () => (await queryUnityGameState(page))?.turnCommandsEnabled,
    { timeout: 90_000 }).toBe(true);
  const canvas = page.getByTestId("spellsource-webgl-embedded-root").locator("canvas");
  const click = async (fx: number, fy: number) => {
    const bounds = (await canvas.boundingBox())!;
    await canvas.click({ position: { x: fx * bounds.width, y: fy * bounds.height } });
  };
  const target = async (predicate: (entry: Awaited<ReturnType<typeof queryUnityUiTargets>>[number]) => boolean) => {
    await expect.poll(async () => (await queryUnityUiTargets(page)).some(predicate)).toBe(true);
    return (await queryUnityUiTargets(page)).find(predicate)!;
  };
  const hamburger = await target(entry => entry.name === "Button - Hamburger");
  expect((await queryUnityUiTargets(page)).filter(entry => /^Edit (Portrait|Landscape)$/.test(entry.name))).toEqual([]);
  await click(hamburger.fx, hamburger.fy);
  const resume = await target(entry => entry.label.toUpperCase() === "RESUME");
  await click(resume.fx, resume.fy);
  const spell = await target(entry => entry.parentName.endsWith("/Hand") && entry.name.includes("Lightning Strike"));
  const before = (await queryUnityGameState(page))!;
  const id = before.localPlayer.hand.find(card => card.cardId === "spell_lightning_strike")!.id;
  await click(spell.fx, spell.fy);
  await expect.poll(async () => (await queryUnityGameState(page))?.selectedCommandEntityId).toBe(id);
  await click(0.51, 0.98);
  await expect.poll(async () => (await queryUnityGameState(page))?.selectedCommandEntityId).toBe(-1);
  const after = (await queryUnityGameState(page))!;
  expect(after.lastRequestId).toBe(before.lastRequestId);
  expect(after.localPlayer.hand.some(card => card.id === id)).toBe(true);
  const end = await target(entry => entry.name === "End Turn");
  await click(end.fx, end.fy);
  await expect.poll(async () => (await queryUnityGameState(page))?.turnNumber ?? 0).toBeGreaterThan(before.turnNumber);
  await expect.poll(async () => (await queryUnityGameState(page))?.powerHistoryCount ?? 0).toBeGreaterThan(before.powerHistoryCount);
  await canvas.screenshot({ path: testInfo.outputPath("battlefield-menu-history-and-hand.png") });
});
