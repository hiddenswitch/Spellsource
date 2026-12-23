// Measure the actual portal, scroll container and Unity framebuffer, including the sidebar.
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
const out = process.argv[2] ?? "build/workshop-resize";
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ args: ["--use-angle=vulkan", "--enable-features=Vulkan", "--disable-vulkan-surface", "--ignore-gpu-blocklist"] });
const results = [];
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1112 }, deviceScaleFactor: Number(process.env.WORKSHOP_DPR ?? 2) });
  await page.goto((process.env.STORYBOOK_URL ?? "http://127.0.0.1:6006") + "/iframe.html?id=workshop-players--responsive-playtest&viewMode=story");
  await page.getByText("Play test match").click();
  await page.waitForFunction(() => window.__spellsourceHandLayout?.count === 5, null, { timeout: 120000 });
  const grip = page.getByRole("button", { name: "Resize match height" });
  const capture = async (key) => {
    await page.waitForTimeout(2300);
    const metrics = await page.evaluate(() => {
      const canvas = document.querySelector("canvas");
      const viewport = document.querySelector("[data-workshop-viewport]");
      const r = canvas.getBoundingClientRect();
      const layout = window.__spellsourceHandLayout;
      window.__spellsourceUnityInstance.SendMessage("UnityWebComponentBridge", "ExecuteBridgeCommandJson",
        JSON.stringify({ action: "get_battlefield_bounds" }));
      const event = window.__lastUnityWebComponentBridgeEvent;
      const targets = (typeof event === "string" ? JSON.parse(event) : event).uiTargets
        .filter(t => t.parentName === "HandFace").sort((a, b) => a.fx - b.fx);
      const centers = targets.map(t => Math.round(t.fx * canvas.width));
      const faces = targets.map(t => [Math.round((t.xMax - t.xMin) * canvas.width), Math.round((t.yMax - t.yMin) * canvas.height)]);
      for (const x of [r.left + 8, r.right - 8]) {
        if (document.elementFromPoint(x, r.top + r.height / 2) !== canvas) throw Error("A message ancestor clipped the canvas");
      }
      return { faces, centers, width: r.width, height: r.height, left: r.left, right: r.right, aside: document.querySelector("aside").getBoundingClientRect().left, overflow: viewport.scrollWidth - viewport.clientWidth, prose: document.querySelector("[data-reading-column]").clientWidth, buffer: [canvas.width, canvas.height], dpr: devicePixelRatio, layout, descriptionCss: layout.descriptionPixels / devicePixelRatio };
    });
    results.push({ key, ...metrics });
    console.log(key, JSON.stringify(metrics));
    await page.screenshot({ path: join(out, key + ".png") });
    assert.ok(metrics.overflow === 0 && metrics.left >= 0 && metrics.right <= metrics.aside && metrics.prose <= 736);
    assert.deepEqual(metrics.buffer, [Math.round(metrics.width * metrics.dpr), Math.round(metrics.height * metrics.dpr)]);
  };
  await capture("wide");
  const gestures = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const wheel = (ctrlKey = false) => canvas.dispatchEvent(new WheelEvent("wheel", {bubbles:true, cancelable:true, deltaY:12, ctrlKey}));
    const consume = event => event.preventDefault();
    canvas.addEventListener("wheel", consume, {passive:false});
    try {
      window.__unityPointerOverScrollView = false;
      const empty = wheel();
      window.__unityPointerOverScrollView = true;
      return [empty, wheel(), wheel(true)];
    } finally {
      window.__unityPointerOverScrollView = false;
      canvas.removeEventListener("wheel", consume);
    }
  });
  assert.deepEqual(gestures, [true, false, true]);
  await page.setViewportSize({ width: 1142, height: 860 });
  await capture("default");
  const normal = await page.locator("canvas").boundingBox();
  await page.mouse.move(normal.x + results.at(-1).centers[2] / results.at(-1).dpr, normal.y + normal.height - 62);
  await capture("defaultHover");
  await page.mouse.move(0, 0);
  for (let i = 0; i < 24; i++) await grip.press("ArrowUp");
  await capture("minimum");
  const r = await page.locator("canvas").boundingBox();
  await page.mouse.move(r.x + 60, r.y + r.height - 22);
  await capture("hover");
  await page.mouse.move(0, 0);
  await grip.press("Enter");
  await capture("reset");
  // Five native cards fit at default width. Force crowding without shortening the board.
  await page.setViewportSize({ width: 810, height: 900 });
  for (let i = 0; i < 18; i++) await grip.press("ArrowDown");
  await capture("crowded");
  const crowded = await page.locator("canvas").boundingBox();
  const resting = results.at(-1).centers;
  await page.mouse.move(crowded.x + resting[2] / results.at(-1).dpr, crowded.y + crowded.height - 62);
  await capture("crowdedHover");
  const hovered = results.find(s => s.key === "crowdedHover").centers;
  assert.ok(hovered[1] < resting[1] && hovered[3] > resting[3], "Both neighbours must move outward");
  assert.ok(Math.abs(hovered[2] - resting[2]) <= 1, "Keep the selected card under the pointer");
  for (const sample of results) {
    // 4.0.36 baseline at Retina density, independent of description font size.
    if (sample.dpr === 2) assert.deepEqual(sample.faces[0], [232, 336], sample.key);
    const pitch = Math.ceil(sample.dpr * 2 - .01);
    assert.equal(sample.faces.length, 5);
    for (const [width, height] of sample.faces) {
      assert.equal(width, 58 * pitch, sample.key);
      assert.equal(height, 84 * pitch, sample.key);
    }
    assert.equal(sample.layout.expanded, !["minimum", "hover"].includes(sample.key), sample.key);
    if (["hover", "defaultHover", "crowdedHover"].includes(sample.key)) assert.equal(sample.layout.hovered, 1);
    if (sample.key !== "minimum") assert.ok(sample.descriptionCss >= (11 * 96) / 72, sample.key);
  }
} finally {
  await writeFile(join(out, "results.json"), JSON.stringify(results, null, 2));
  await browser.close();
}
