import { expect, test } from "@playwright/test";
import { queryUnityGameState } from "./client";

test("a guest opens a shared card, then plays the inline Unity match", async ({ page }, testInfo) => {
  let launches = 0;
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/authoring/share-play") launches++;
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
  await canvas.screenshot({ path: testInfo.outputPath("shared-card-battlefield.png") });
});
