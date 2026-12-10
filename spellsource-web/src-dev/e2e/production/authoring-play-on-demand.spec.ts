import { expect, test } from "@playwright/test";
import { queryUnityGameState, queryUnityUiTargets } from "./client";

test("a guest opens a shared card, then plays the inline Unity match", async ({ page }, testInfo) => {
  let launches = 0;
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/authoring/share-play"
      && request.postDataJSON()?.operation === "start_shared_match") launches++;
  });
  await page.goto("/try/minion_beruel");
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
        Math.abs(drawing.width * 9 / 16 - drawing.height));
    })).toBeLessThan(2);
  }
  await canvas.screenshot({ path: testInfo.outputPath("shared-card-battlefield.png") });
  const firstTurn = (await queryUnityGameState(page))!.turnNumber;
  await expect(async () => {
    // Unity anchors End Turn at the right-center of its 16:9 battlefield.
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
