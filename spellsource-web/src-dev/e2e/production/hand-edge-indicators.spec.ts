import { expect, test } from "@playwright/test";
import { queryUnityGameState, queryUnityUiTargets } from "./client";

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
    await expect.poll(async () => (await queryUnityGameState(page))?.turnCommandsEnabled, { timeout: 90_000 }).toBe(true);

    const canvas = page.locator("canvas").last();
    await canvas.scrollIntoViewIfNeeded();
    const click = async (x: number, y: number) => {
      const box = (await canvas.boundingBox())!;
      await page.mouse.click(box.x + box.width * x, box.y + box.height * y, { delay: 80 });
    };

    // The shared Lightning Strike scenario reaches four cards on turn three.
    for (let attempts = 0; attempts < 5; attempts++) {
      const state = (await queryUnityGameState(page))!;
      if (state.localPlayer.handCount >= 4) break;
      await click(.966, .502);
      await expect.poll(async () => {
        const next = await queryUnityGameState(page);
        return Boolean(next && next.turnNumber > state.turnNumber && next.turnCommandsEnabled);
      }, { timeout: 15_000 }).toBe(true);
    }

    await page.mouse.move(0, 0);
    type HandLayout = { expanded: boolean; hovered: number; count: number; bottom: number; top: number; height: number };
    const layout = () => page.evaluate(() =>
      (window as typeof window & { __spellsourceHandLayout?: HandLayout }).__spellsourceHandLayout);
    await expect.poll(async () => {
      const hand = await layout();
      return hand?.expanded && hand.count === 4 && hand.bottom >= 0 && hand.top > hand.bottom;
    }).toBe(true);
    const hand = (await layout())!;
    await canvas.screenshot({ path: info.outputPath(`hand-${presentation}.png`) });

    const entries = (await queryUnityUiTargets(page)).filter(item => item.parentName.endsWith("/Hand"))
        .sort((a, b) => a.fx - b.fx);
    expect(entries).toHaveLength(4);
    for (const entry of [entries[0], entries[3]]) {
      // Wait for Unity to clear the previous hover before measuring this card.
      await page.mouse.move(0, 0);
      await expect.poll(async () => (await layout())?.hovered).toBe(0);
      const entityId = Number(entry.name.match(/id=(\d+)/)![1]);
      const y = 1 - (hand.bottom + (hand.top - hand.bottom) * .65) / hand.height;
      const box = (await canvas.boundingBox())!;
      await page.mouse.move(box.x + box.width * entry.fx, box.y + box.height * y);
      // Unity raises the hovered card before the click and updates its native EventSystem raycast.
      await expect.poll(async () => (await layout())?.hovered).toBe(1);
      await click(entry.fx, y);
      await expect.poll(async () => (await queryUnityGameState(page))?.selectedCommandEntityId).toBe(entityId);
      await click(.51, .98);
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
