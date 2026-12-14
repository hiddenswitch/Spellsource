// With Storybook running, execute:
// node scripts/audit-battlefield.mjs [http://127.0.0.1:6006] [build/battlefield-audit]
// Optional smoke run: HAND_SIZES=7,10 DPR=1 node scripts/audit-battlefield.mjs
// On a machine with Vulkan drivers, WEBGL_VULKAN=1 enables hardware WebGL.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { chromium } from "playwright";

const id = "unity-battlefield--full-board-with-graveyards";
const url = new URL("/iframe.html", process.argv[2] || "http://127.0.0.1:6006");
const directory = path.resolve(process.argv[3] || "build/battlefield-audit");
const dimensions = { width: 734, height: 680 };
const sizes = (process.env.HAND_SIZES || "0,1,2,3,4,5,6,7,8,9,10").split(",").map(Number);
const densities = (process.env.DPR || "1,2").split(",").map(Number);
if (sizes.some((n) => !Number.isInteger(n) || n < 0 || n > 10) || densities.some((d) => ![1, 2].includes(d))) throw Error("Invalid HAND_SIZES or DPR");
url.search = new URLSearchParams({ id, viewMode: "story", args: "pointerMode:mouse;handSize:" + sizes[0] });
const failures = [];
function check(condition, reason) {
  if (!condition) {
    failures.push(reason);
    console.error(reason);
  }
}

// Both commands are synchronous. Read the result of each before sending the next one.
async function sample(page) {
  return page.evaluate(() => {
    function targets(action) {
      window.__spellsourceUnityInstance.SendMessage("UnityWebComponentBridge", "ExecuteBridgeCommandJson", JSON.stringify({ action }));
      const raw = window.__lastUnityWebComponentBridgeEvent;
      const response = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (response?.action !== action || !response.ok || !response.uiTargets) throw Error(response?.message || "Missing " + action);
      return response.uiTargets;
    }
    const state = window.__spellsourceInspectUnityGameState();
    const ui = targets("get_ui_targets");
    const bounds = targets("get_battlefield_bounds");
    return {
      ui,
      layout: window.__spellsourceHandLayout,
      selected: state.selectedCommandEntityId,
      faces: bounds.filter((t) => t.parentName === "HandFace"),
      board: bounds.filter((t) => t.parentName === "Board"),
      actions: state.legalActions,
      local: state.localPlayer,
      opponent: state.opposingPlayer,
    };
  });
}

// Headless WebGL may spend several frames compiling a shader on first use.
// Sample again if the EventSystem has not processed the new pointer yet.
async function afterInput(page, ready) {
  const deadline = Date.now() + 3000;
  let result;
  do {
    await page.waitForTimeout(150);
    result = await sample(page);
  } while (!ready(result) && Date.now() < deadline);
  return result;
}

function clearance({ faces, board }, width, height, reason) {
  const gaps = [];
  for (const box of [...faces, ...board]) {
    const { xMin, xMax, yMin, yMax } = box;
    check(xMin < xMax && yMin < yMax && xMin * width >= -0.5 && yMin * height >= -0.5 && xMax * width <= width + 0.5 && yMax * height <= height + 0.5, reason + " clipped " + box.parentName + " " + box.name);
  }
  for (const card of faces)
    for (const sprite of board) {
      if (Math.min(sprite.xMax, card.xMax) > Math.max(sprite.xMin, card.xMin)) {
        gaps.push((card.yMin - sprite.yMax) * height);
      }
    }
  const gap = gaps.length ? Math.min(...gaps) : null;
  check(gap === null || gap >= -0.5, reason + " board clearance " + gap + " physical px");
  return gap;
}

function pointFor({ ui, faces }, card, width, reason) {
  const hand = ui.filter((t) => t.parentName.endsWith("/Hand"));
  const target = hand.find((t) => Number(/\bid=(\d+)\b/.exec(t.name)?.[1]) === card.id);
  const face = faces.find((t) => Number(t.name) === card.id);
  if (!face) throw Error(reason + " missing hand face " + card.id);
  if (!target) {
    check(false, reason + " missing hand target " + card.id);
    // Retain screenshots of the failed hit and continue auditing the other cards.
    return { fx: face.fx, fy: face.fy };
  }
  // The left card paints over the next card in the accordion. The hit target
  // is its layout slot, but the visible face rises away from the bottom strip.
  const left = Math.max(target.xMin, face.xMin, ...faces.filter((t) => t.fx < face.fx).map((t) => t.xMax));
  const right = Math.min(target.xMax, face.xMax);
  check(target.interactable && (right - left) * width >= 1, reason + " unreachable " + card.id);
  const fx = (left + right) / 2;
  const fy = face.fy;
  return { fx, fy };
}

async function audit(page, dpr) {
  const folder = path.join(directory, dpr + "x");
  await mkdir(folder, { recursive: true });
  const screenshot = async (name) => page.screenshot({ path: path.join(folder, name + ".png") });
  const log = async (name, details) => writeFile(path.join(folder, name + ".json"), JSON.stringify(details, null, 2));
  const move = ({ fx, fy }, steps = 1) => page.mouse.move(fx * dimensions.width, fy * dimensions.height, { steps });
  const click = async (t) => {
    await move(t);
    await page.mouse.down();
    await page.waitForTimeout(130);
    await page.mouse.up();
  };
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  const ready = async (n) => page.locator('[data-hand-size="' + n + '"] [data-native-ready="true"]').waitFor({ timeout: 120000 });
  await ready(sizes[0]);
  const { width, height } = await page.locator("canvas").evaluate((c) => ({ width: c.width, height: c.height }));
  check(width === dimensions.width * dpr && height === dimensions.height * dpr, dpr + "x wrong framebuffer " + width + "×" + height);
  let rest;
  for (const [index, n] of sizes.entries()) {
    const name = "hand-" + n;
    const reason = dpr + "x " + name;
    await page.mouse.move(1, 1);
    if (index) {
      await page.evaluate(({ id, n }) => window.__STORYBOOK_ADDONS_CHANNEL__.emit("updateStoryArgs", { storyId: id, updatedArgs: { handSize: n } }), { id, n });
      await ready(n);
    }
    await screenshot(name);
    rest = await sample(page);
    const { local, opponent, faces, board, ui } = rest;
    const hand = ui.filter((t) => t.parentName.endsWith("/Hand"));
    const gap = clearance(rest, width, height, reason);
    await log(name, { ...rest, gap });
    console.log(reason, "resting clearance (physical pixels)", gap);
    check(local.handCount === n && hand.length === n && faces.length === n, reason + " wrong hand count");
    check(opponent.handCount === 10, reason + " missing opponent hand");
    for (const player of [local, opponent]) {
      check(player.battlefieldCount === 7 && player.graveyardCount === 10 && player.tombstoneStage > 0, reason + " incomplete board or graveyard");
      for (const entity of player.battlefield)
        check(
          board.some((t) => Number(t.name) === entity.id),
          reason + " missing minion " + entity.id
        );
    }
    if (!n) continue;
    check(rest.layout?.bottom >= -0.5, reason + " hand footer clipped");
    check(rest.layout?.hovered === 0, reason + " unexpected initial hover");
    const lunstone = local.hand.find((card) => card.cardId === "spell_lunstone");
    check(lunstone?.playable && rest.actions.some((a) => a.sourceEntityId === lunstone.id && a.actionType === "Spell"), reason + " unavailable Lunstone");
    let visible = rest;
    for (const card of local.hand) {
      const hover = name + "-hover-" + card.zoneIndex;
      const point = pointFor(visible, card, width, reason);
      await move(point);
      await page.waitForTimeout(650);
      const current = await afterInput(page, (s) => s.faces.some((t) => t.label === "hovered" && Number(t.name) === card.id));
      visible = current;
      await screenshot(hover);
      const active = current.faces.filter((t) => t.label === "hovered");
      check(active.length === 1 && Number(active[0].name) === card.id, reason + " hover expected " + card.id + " got " + active.map((t) => t.name));
      const anchor = faces.find(t => Number(t.name) === card.id);
      for (const face of current.faces) {
        const before = faces.find(t => t.name === face.name);
        const dx = (face.fx - before.fx) * width;
        const direction = Math.sign(before.fx - anchor.fx);
        check(direction ? dx * direction >= -1 : Math.abs(dx) <= 1, hover + " wrong horizontal motion for " + face.name + ": " + dx);
      }
      const gap = clearance(current, width, height, dpr + "x " + hover);
      await log(hover, { point, active, faces: current.faces, board: current.board, gap });
    }
    if (lunstone && (n === 7 || n === 10)) {
      const origin = pointFor(visible, lunstone, width, reason);
      await move(origin);
      await page.waitForTimeout(650);
      await page.mouse.down();
      await page.waitForTimeout(220);
      try {
        for (const [step, point] of [
          { fx: 0.35, fy: 0.53 },
          { fx: 0.62, fy: 0.42 },
        ].entries()) {
          await move(point, 10);
          await page.waitForTimeout(450);
          const drag = await afterInput(page, (s) => s.selected === lunstone.id);
          await screenshot(name + "-drag-" + step);
          await log(name + "-drag-" + step, { point, selected: drag.selected, faces: drag.faces });
          const face = drag.faces.find((t) => Number(t.name) === lunstone.id);
          check(drag.selected === lunstone.id, reason + " drag lost selection at " + step);
          check(face && Math.abs(face.fx - point.fx) * width <= 2 * dpr && Math.abs(face.fy - point.fy) * height <= 2 * dpr, reason + " drag is not centered on the mouse at " + step);
        }
      } finally {
        // Releasing over the starting face must cancel even when that face
        // sits above the layout slot used for the folded tray.
        await move(origin, 8);
        await page.mouse.up();
      }
      await page.mouse.move(1, 1);
      await page.waitForTimeout(650);
      const returned = (s) => s.ui.some((t) => t.parentName.endsWith("/Hand") && t.name.includes("id=" + lunstone.id + " "));
      const released = await afterInput(page, (s) => s.selected === -1 && returned(s));
      check(released.selected === -1, reason + " stuck drag");
      check(returned(released), reason + " missing Lunstone target after cancel");
      await move(origin);
      const reactivated = (s) => s.faces.some((t) => t.name === String(lunstone.id) && t.label === "hovered");
      const rehover = await afterInput(page, reactivated);
      check(reactivated(rehover), reason + " cannot hover Lunstone after cancel");
      await log(name + "-rehover", { origin, selected: released.selected, ui: released.ui, faces: rehover.faces });
      await screenshot(name + "-rehover");
    }
  }
  await page.mouse.move(1, 1);
  await page.waitForTimeout(650);
  for (const [label, player] of [
    ["Enemy Graveyard", rest.opponent],
    ["Your Graveyard", rest.local],
  ]) {
    const name = label.split(" ")[0].toLowerCase() + "-graveyard";
    const stone = (await sample(page)).ui.find((t) => t.label === label);
    if (!stone) {
      check(false, dpr + "x missing " + label);
      continue;
    }
    await move(stone);
    await page.waitForTimeout(450);
    await screenshot(name + "-stone");
    await click(stone);
    await page.waitForTimeout(900);
    await page.mouse.move(1, 1);
    await page.waitForTimeout(500);
    const { ui } = await afterInput(page, (s) => s.ui.some((t) => t.name.startsWith("Graveyard Card ")));
    const grid = await screenshot(name);
    await log(name, ui);
    const back = ui.find((t) => t.name.includes("Back") && t.parentName.includes("Dialog"));
    const item = ui.find((t) => t.fx > 0 && t.fx < 1 && t.fy > 0 && t.fy < 1 && player.graveyard.some((card) => t.name === "Graveyard Card " + card.id));
    check(back && item, dpr + "x " + label + " did not show its cards");
    if (item) {
      await move(item);
      await page.waitForTimeout(850);
      const inspected = await screenshot(name + "-inspect");
      // A tile highlight alone must not count as a successful inspection.
      // Look for an additional rendered card outside the hovered tile.
      const [before, after] = await Promise.all([grid, inspected].map((image) => sharp(image).greyscale().raw().toBuffer()));
      let changed = 0;
      for (let i = 0; i < before.length; i++) {
        const x = (i % width) / width,
          y = Math.floor(i / width) / height;
        if (x >= item.xMin && x <= item.xMax && y >= item.yMin && y <= item.yMax) continue;
        if (Math.abs(before[i] - after[i]) > 45) changed++;
      }
      check(changed > width * height * 0.01, dpr + "x " + label + " card inspection did not appear");
      await log(name + "-inspect", { item, changed, ui: (await sample(page)).ui });
    }
    if (back) {
      await click(back);
      const closed = await afterInput(page, (s) => !s.ui.some((t) => t.name.startsWith("Graveyard Card ")));
      check(!closed.ui.some((t) => t.name.startsWith("Graveyard Card ")), dpr + "x did not close " + label);
    }
  }
}

async function checkWorkshop(page, dpr) {
  const story = new URL(url);
  story.search = new URLSearchParams({ id: "workshop-players--play-full-board", viewMode: "story" });
  await page.setViewportSize({ width: dimensions.width, height: 720 });
  await page.goto(story.href, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Play with seven cards and a full board" }).click();
  await page.waitForFunction(() => window.__spellsourceInspectUnityGameState?.()?.localPlayer?.handCount === 7 && window.__spellsourceHandLayout?.count === 7, undefined, { timeout: 120000 });
  await page.waitForTimeout(2500);
  const canvas = page.locator("canvas");
  const bounds = await canvas.boundingBox();
  const { width, height } = await canvas.evaluate((c) => ({ width: c.width, height: c.height }));
  const reason = dpr + "x Workshop";
  check(bounds && Math.abs(bounds.height - (bounds.width * dimensions.height) / dimensions.width) < 1, reason + " incorrect canvas aspect");
  check(Math.abs(width - bounds.width * dpr) <= 1 && Math.abs(height - bounds.height * dpr) <= 1, reason + " wrong framebuffer");
  async function capture(name, state) {
    const base = path.join(directory, dpr + "x", name);
    const gap = clearance(state, width, height, dpr + "x " + name);
    check(state.faces.length === 7 && state.board.length >= 14, reason + " missing hand or board");
    console.log(dpr + "x", name, width + "×" + height, "clearance (physical pixels)", gap);
    await writeFile(base + ".json", JSON.stringify({ bounds, width, height, gap, ...state }, null, 2));
    await page.screenshot({ path: base + ".png", fullPage: true });
  }
  const rest = await sample(page);
  await capture("workshop", rest);
  const card = rest.local.hand.find((c) => c.zoneIndex === 3);
  const { fx, fy } = pointFor(rest, card, width, reason);
  await page.mouse.move(bounds.x + fx * bounds.width, bounds.y + fy * bounds.height);
  await page.waitForTimeout(650);
  const hover = await afterInput(page, (s) => s.faces.some((t) => t.label === "hovered" && Number(t.name) === card.id));
  check(
    hover.faces.some((t) => t.label === "hovered" && Number(t.name) === card.id),
    reason + " middle card did not activate"
  );
  await capture("workshop-hover", hover);

  const handle = page.getByRole("button", { name: "Resize match height" });
  const original = await canvas.elementHandle();
  await page.setViewportSize({ width: dimensions.width, height: 980 });
  await handle.scrollIntoViewIfNeeded();
  const corner = await handle.boundingBox();
  const x = corner.x + corner.width / 2, y = corner.y + corner.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 128, { steps: 8 });
  await page.mouse.up();
  async function verifyResize(name, expected) {
    await page.waitForTimeout(1400);
    const resized = await canvas.boundingBox();
    const pixels = await canvas.evaluate(c => ({ width: c.width, height: c.height }));
    check(Math.abs(resized.height - expected) < 1 && resized.width === bounds.width, reason + " " + name + " height " + resized.height);
    check(Math.abs(pixels.height - resized.height * dpr) <= 1, reason + " stale framebuffer");
    check(await canvas.evaluate((c, first) => c === first, original), reason + " player remounted");
    const state = await sample(page);
    check(state.faces.length === 7 && state.board.length >= 14, reason + " lost board during resize");
    clearance(state, pixels.width, pixels.height, reason + " " + name);
    await page.screenshot({ path: path.join(directory, dpr + "x", name + ".png"), fullPage: true });
  }
  await verifyResize("workshop-taller", Math.round(bounds.height + 128));
  await handle.dblclick();
  await verifyResize("workshop-default", bounds.height);
  await handle.press("ArrowUp");
  await verifyResize("workshop-shorter", Math.round(bounds.height - 16));
  await handle.press("Enter");
  await verifyResize("workshop-reset", bounds.height);
}

const args = process.env.WEBGL_VULKAN === "1" ? ["--use-angle=vulkan", "--enable-features=Vulkan", "--disable-vulkan-surface", "--ignore-gpu-blocklist"] : ["--enable-unsafe-swiftshader"];
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, args });
try {
  for (const dpr of densities) {
    for (const run of [audit, checkWorkshop]) {
      const page = await browser.newPage({ viewport: dimensions, deviceScaleFactor: dpr });
      page.on("pageerror", (e) => check(false, dpr + "x " + e.message));
      try {
        await run(page, dpr);
      } catch (error) {
        check(false, dpr + "x " + error.stack);
      } finally {
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
}
await writeFile(path.join(directory, "failures.json"), JSON.stringify(failures, null, 2));
if (failures.length) process.exitCode = 1;
