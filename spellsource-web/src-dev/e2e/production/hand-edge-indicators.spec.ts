import { expect } from "@playwright/test";
import { handLayout, queryUnityGameState, queryUnityUiTargets, test } from "./client";

for (const fullscreen of [false, true]) {
  const presentation = fullscreen ? "fullscreen" : "embedded";
  test(`both end cards and the graveyard accept clicks with four cards in the ${presentation} hand`, async ({ page }, info) => {
    await page.setViewportSize(fullscreen ? { width: 2560, height: 1440 } : { width: 1500, height: 990 });
    const build = process.env.SPELLSOURCE_EXPECTED_BUILD_ID;
    await page.goto("/try/spell_lightning_strike" + (build ? "?buildId=" + encodeURIComponent(build) : ""));
    const play = page.getByRole("button", { name: "Play this card" });
    await expect(play).toBeVisible();
    if (fullscreen) {
      // Start fullscreen before Unity subscribes so the real responsive hand can use the whole display.
      await page.evaluate(() => document.addEventListener("click", () => {
        document.querySelector<HTMLElement>('[aria-label="Playtest"]')!.requestFullscreen();
      }, { once: true, capture: true }));
    }
    await play.click();
    const localTurn = async () => {
      const state = await queryUnityGameState(page);
      if (!state?.isLocalPlayerTurn || !state.turnCommandsEnabled || state.turnState !== "TURN_IN_PROGRESS") return null;
      return { turn: state.turnNumber, cards: state.localPlayer.handCount };
    };
    await expect.poll(localTurn, { timeout: 90_000 }).toEqual({ turn: 1, cards: 3 });

    const canvas = page.locator("canvas").last();
    await canvas.scrollIntoViewIfNeeded();
    const click = async (x: number, y: number) => {
      const box = (await canvas.boundingBox())!;
      // Small cards reject presses over 180 ms. An artificial delay can span a slow WebGL frame.
      await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
    };

    // Commands can re-enable before the turn-three draw animation updates the hand.
    // End turn only once, then wait for the fourth card before measuring its layout.
    await click(.966, .502);
    await expect.poll(localTurn, { timeout: 15_000 }).toEqual({ turn: 3, cards: 4 });

    await page.mouse.move(0, 0);
    await expect.poll(async () => {
      const hand = await handLayout(page);
      return hand?.expanded && hand.count === 4 && hand.rows === 1 && hand.bottom >= 0 && hand.top > hand.bottom;
    }).toBe(true);
    const hand = (await handLayout(page))!;
    await canvas.screenshot({ path: info.outputPath(`hand-${presentation}.png`) });

    const entries = (await queryUnityUiTargets(page)).filter(item => item.parentName.endsWith("/Hand"))
        .sort((a, b) => a.fx - b.fx);
    expect(entries).toHaveLength(4);
    for (const entry of [entries[0], entries[3]]) {
      // Wait for Unity to clear the previous hover before measuring this card.
      await page.mouse.move(0, 0);
      await expect.poll(async () => (await handLayout(page))?.hovered).toBe(0);
      const entityId = Number(entry.name.match(/id=(\d+)/)![1]);
      const y = 1 - (hand.bottom + (hand.top - hand.bottom) * .65) / hand.height;
      const box = (await canvas.boundingBox())!;
      await page.mouse.move(box.x + box.width * entry.fx, box.y + box.height * y);
      // Unity raises the hovered card before the click and updates its native EventSystem raycast.
      await expect.poll(async () => (await handLayout(page))?.hovered).toBe(1);
      await click(entry.fx, y);
      await expect.poll(async () => (await queryUnityGameState(page))?.selectedCommandEntityId).toBe(entityId);
      // Move back onto the selected card and let Unity process the pointer
      // before releasing. Its click origin is always a cancellation point.
      await page.mouse.move(box.x + box.width * entry.fx, box.y + box.height * y);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await click(entry.fx, y);
      await expect.poll(async () => (await queryUnityGameState(page))?.selectedCommandEntityId).toBe(-1);
    }

    expect((await queryUnityGameState(page))!.opposingPlayer.graveyardCount).toBeGreaterThan(0);
    const graveyard = (await queryUnityUiTargets(page)).find(t => t.label === "Enemy Graveyard");
    expect(graveyard).toBeDefined();
    await click(graveyard!.fx, graveyard!.fy);
    await expect.poll(async () => (await queryUnityUiTargets(page)).some(item =>
      item.name.includes("Back") && item.parentName.includes("Dialog"))).toBe(true);
    await canvas.screenshot({ path: info.outputPath(`graveyard-${presentation}.png`) });
  });
}
