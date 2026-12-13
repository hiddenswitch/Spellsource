import { expect } from "@playwright/test";
import { handLayout, queryUnityGameState, queryUnityUiTargets, test } from "./client";

test.use({ viewport: { width: 1402, height: 1092 }, deviceScaleFactor: 2 });

test("the desktop Workshop sizes its native HUD for its 734px canvas at DPR 2", async ({ page }, info) => {
  // A final snapshot can advance the turn and fill power history even if
  // the server omitted every animation. Inspect only live gameplay frames.
  const endedBy: string[] = [];
  page.on("websocket", socket => {
    if (new URL(socket.url()).pathname !== "/subscriptions") return;
    socket.on("framereceived", ({payload}) => {
      let message;
      try { message = JSON.parse(payload.toString()).payload?.data?.gameMessages; }
      catch { return; }
      if (message?.messageType === "ON_GAME_EVENT" && message.gameState &&
          message.event?.performedGameAction?.actionType === "END_TURN") {
        endedBy.push(message.event.isSourcePlayerLocal ? "local" : "opponent");
      }
    });
  });
  const build = process.env.SPELLSOURCE_EXPECTED_BUILD_ID;
  await page.goto("/try/spell_lightning_strike" + (build ? "?buildId=" + encodeURIComponent(build) : ""));
  await page.addStyleTag({ content: "div:has(>canvas) {width:734px!important;height:412px!important;} canvas {width:734px!important;height:412px!important;}" });
  await page.getByRole("button", { name: "Play this card" }).click();
  await expect.poll(async () => (await queryUnityGameState(page))?.turnCommandsEnabled, { timeout: 90_000 }).toBe(true);
  const canvas = page.locator("canvas").last();
  await canvas.scrollIntoViewIfNeeded();
  const bounds = (await canvas.boundingBox())!;
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => [c.clientWidth, c.clientHeight, c.width, c.height])).toEqual([734, 412, 1468, 824]);
  const click = (x: number, y: number) => page.mouse.click(bounds.x + x * bounds.width, bounds.y + y * bounds.height);
  const initialTurn = (await queryUnityGameState(page))!.turnNumber;
  endedBy.length = 0;
  await click(.966, .502);
  await expect.poll(async () => {
    const state = await queryUnityGameState(page);
    // Commands can re-enable before the draw updates the tray.
    return Boolean(state?.turnCommandsEnabled && state.isLocalPlayerTurn && state.turnState === "TURN_IN_PROGRESS" &&
      state.turnNumber === initialTurn + 2 && state.localPlayer.handCount === 4);
  }, { timeout: 20_000 }).toBe(true);
  expect(endedBy, "the client received both animated turn endings in order").toEqual(["local", "opponent"]);
  const count = (await queryUnityGameState(page))!.localPlayer.handCount;
  expect(count).toBeGreaterThan(0);
  await expect.poll(() => handLayout(page)).toMatchObject({
    count, descriptions: count, expanded: true, rows: 1, hovered: 0,
  });
  await expect.poll(async () => (await handLayout(page))?.bottom ?? -1, {
    message: "all card footers stay inside the canvas after End Turn",
  }).toBeGreaterThanOrEqual(0);
  // The friendly hero's armor begins at about 65% of this canvas.
  await expect.poll(async () => {
    const hand = (await handLayout(page))!;
    return hand.left >= 0 && hand.right < hand.width * .65;
  }, { message: "the four-card hand clears the friendly hero without clipping its first card" }).toBe(true);
  const hand = (await handLayout(page))!;
  expect(hand.top).toBeGreaterThan(hand.bottom);
  await canvas.screenshot({ path: info.outputPath("compact-history.png") });
  const targets = await queryUnityUiTargets(page);
  expect((await queryUnityGameState(page))!.powerHistoryCount).toBeGreaterThan(1);
  const boundCell = /^\d+ sourceLocal=(true|false) /i;
  const history = targets.filter(t => t.parentName.endsWith("/Power History - Landscape") && !boundCell.test(t.name));
  expect(history).toHaveLength(2);
  expect(Math.max(...history.map(t => t.fx))).toBeLessThan(.1);
  expect(Math.abs(history[0].fy - history[1].fy)).toBeGreaterThan(.025);
  const entry = targets.find(t => t.parentName.includes("Power History") && / EndTurn$/.test(t.name));
  expect(entry, "the End Turn history cell is present").toBeDefined();
  await page.mouse.move(bounds.x + entry!.fx * bounds.width, bounds.y + entry!.fy * bounds.height);
  await expect.poll(async () => (await queryUnityGameState(page))?.powerHistoryHoverSummary).toBeTruthy();
  const summary = (await queryUnityGameState(page))!.powerHistoryHoverSummary;
  for (let frame = 0; frame < 30; frame++) {
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    expect((await queryUnityGameState(page))?.powerHistoryHoverSummary).toBe(summary);
  }
  await canvas.screenshot({path: info.outputPath("end-turn-history-hover.png")});
  await page.mouse.move(bounds.x + bounds.width * .86, bounds.y + bounds.height * .26);
  await expect.poll(async () => (await queryUnityGameState(page))?.powerHistoryHoverSummary ?? "").toBe("");
  const menu = targets.find(t => t.name === "Button - Hamburger")!;
  await click(menu.fx, menu.fy);
  await expect.poll(async () => (await queryUnityUiTargets(page)).some(t => t.label === "Resume")).toBe(true);
  await canvas.screenshot({ path: info.outputPath("compact-menu.png") });
  const actions = (await queryUnityUiTargets(page)).filter(t => t.parentName.includes("Menu Drawer") && t.interactable)
    .sort((a, b) => a.fy - b.fy);
  expect(actions.map(action => action.name)).toEqual(["Slider", "Slider", "Fullscreen", "Concede Match", "Resume"]);
  const resume = actions[actions.length - 1];
  // The compact action area fits in 256 CSS pixels at this canvas size and DPR.
  expect((resume.xMax - resume.xMin) * bounds.width).toBeLessThanOrEqual(256);
  expect(resume.yMin).toBeGreaterThan(.10);
  await click(resume.fx, resume.fy);
  await expect.poll(async () => (await queryUnityUiTargets(page)).some(t => t.label === "Resume")).toBe(false);
});
