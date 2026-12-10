import { expect, test } from "@playwright/test";
import { queryUnityGameState } from "./client";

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
