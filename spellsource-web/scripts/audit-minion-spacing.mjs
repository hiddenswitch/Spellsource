// Run with Storybook on port 6006. Each viewport uses its real CSS size and device pixel ratio.
import { chromium } from "playwright";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";

const fixture = async (name) => JSON.parse(await readFile(new URL("../src-dev/stories/" + name, import.meta.url)));
const screens = await fixture("viewports.json");
const combat = await fixture("fixtures/06_board_3v3_combat.json");
const full = await fixture("fixtures/09_board_7v7_overload_999plus.json");
const output = process.argv[2] ?? "build/minion-spacing";
await mkdir(output, { recursive: true });
const cases = Object.entries(screens).map(([key, { width, height, type }]) => [key, width, height, type === "desktop" ? "mouse" : "touch", type === "desktop" ? 1 : 2]);
cases.push(["oversize", 1040, 930, "mouse", 2], ["tucked", 734, 440, "mouse", 2], ["chatRetina", 734, 680, "mouse", 2], ["chatTouch", 734, 680, "touch", 2], ["tabletMouse", 1024, 768, "mouse", 1]);
const b = await chromium.launch({ args: ["--use-angle=vulkan", "--enable-features=Vulkan", "--disable-vulkan-surface", "--ignore-gpu-blocklist"] });
const results = [];
async function run() {
  while (cases.length) {
    const [key, width, height, pointer, dpr] = cases.shift();
    const page = await b.newPage({ viewport: { width, height }, deviceScaleFactor: dpr, hasTouch: pointer === "touch" });
    try {
      const base = process.env.STORYBOOK_URL ?? "http://127.0.0.1:6006";
      await page.goto(base + "/iframe.html?id=unity-hud--hidden-silhouettes&viewMode=story&args=pointerMode:" + pointer);
      await page.waitForFunction(() => window.__spellsourceInspectUnityGameState?.()?.localPlayer?.battlefield?.length === 3, null, { timeout: 120000 });
      await page.waitForTimeout(4000);
      for (const [row, message] of [
        ["three", null],
        ["two", combat],
        ["full", full],
      ]) {
        if (message) {
          const entities = message.gameState.entities.filter((e) => row !== "two" || e.location.zone !== "BATTLEFIELD" || e.location.index < 2).map((e) => (row === "two" && e.location.zone === "BATTLEFIELD" ? { ...e, taunt: e.owner !== message.localPlayerId && e.location.index === 1, stealth: true, frozen: false } : e));
          await page.evaluate((serverGameMessage) => window.__spellsourceUnityInstance.SendMessage("UnityWebComponentBridge", "ExecuteBridgeCommandJson", JSON.stringify({ action: "load_visual_snapshot", serverGameMessage })), { ...message, gameState: { ...message.gameState, entities } });
          await page.waitForTimeout(2100);
        }
        const bounds = await page.evaluate(() => {
          window.__spellsourceUnityInstance.SendMessage("UnityWebComponentBridge", "ExecuteBridgeCommandJson", JSON.stringify({ action: "get_battlefield_bounds" }));
          const v = window.__lastUnityWebComponentBridgeEvent;
          return (typeof v === "string" ? JSON.parse(v) : v).uiTargets.filter((t) => t.parentName === "Board");
        });
        const units = bounds.filter((t) => t.label === "Minion");
        const centers = units.map((t) => [Number(t.name), Math.round(t.fx * width * dpr), Math.round(t.fy * height * dpr)]).sort((a, b) => a[0] - b[0]);
        await page.screenshot({ path: join(output, key + "-" + row + ".png") });
        results.push({ key, width, height, dpr, pointer, row, centers, bounds });
        console.log(key, row, JSON.stringify(centers));
        assert.equal(units.length, row === "two" ? 4 : row === "three" ? 6 : 14);
        if (row === "three" && ["chatRetina", "oversize", "tucked", "desktop", "wide"].includes(key)) {
          const dx = (centers[2][1] - centers[0][1]) / 2;
          const pitch = { chatRetina: 4, oversize: 6, tucked: 3, desktop: 3, wide: 4 }[key];
          assert.ok(dx / pitch >= 52, key + " has only " + dx / pitch + " texels between opposing actors");
        }
      }
    } finally {
      await page.close();
    }
  }
}
try {
  await Promise.all([run(), run(), run()]);
} finally {
  await writeFile(join(output, "positions.json"), JSON.stringify(results, null, 2));
  await b.close();
}
