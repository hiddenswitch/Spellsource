import assert from "node:assert/strict";

// Exercise the actual Storybook manager. Updating globals during a controls change once tore down its canvas.
export async function checkHandControls(browser, origin, output) {
  const page = await browser.newPage({viewport:{width:1540,height:1050}});
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(new URL("/?path=/story/unity-hand--ten-cards-with-spells-and-minions",origin).href);
    const frame = page.frameLocator("#storybook-preview-iframe");
    await frame.locator("[data-screen-size]").waitFor();
    await page.getByRole("tab",{name:/Controls/}).click();
    const size = page.locator("#control-screenSize");
    for (const [screen,label,input,width,height] of [
      ["wide","Desktop wide · 1920 × 1080","Touch",1920,1080],
      ["pixel7","Pixel 7 · 412 × 915","Touch",412,915],
      ["workshop","Workshop battlefield · 734 × 489","Mouse",734,489],
    ]) {
      await size.selectOption({label});
      await page.getByLabel(input,{exact:true}).click();
      const rig = frame.locator(`[data-screen-size="${screen}"][data-pointer-mode="${input.toLowerCase()}"][data-native-ready="true"]`);
      await rig.waitFor({timeout:120000});
      assert.deepEqual(await rig.evaluate(node=>[node.clientWidth,node.clientHeight]),[width,height]);
      const canvas = rig.locator("canvas");
      await page.waitForFunction(() => {
        const frame = document.getElementById("storybook-preview-iframe");
        const canvas = frame.contentDocument.querySelector("[data-native-ready] canvas");
        return canvas && canvas.width === frame.contentWindow.innerWidth && canvas.height === frame.contentWindow.innerHeight;
      });
      assert.deepEqual(await canvas.evaluate(node => [node.width,node.height]),[width,height]);
      const fits = await page.locator("#storybook-preview-iframe").evaluate(node => {
        const device = node.getBoundingClientRect();
        const pane = node.parentElement.getBoundingClientRect();
        return Math.abs(device.left + device.right - pane.left - pane.right) <= 2 && device.left >= pane.left-1 && device.top >= pane.top-1 && device.right <= pane.right+1 && device.bottom <= pane.bottom+1;
      });
      assert.ok(fits, `entire ${screen} battlefield is visible with Controls open`);
      if (screen === "wide") await page.screenshot({path:output});
    }
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
}

// Measure the live native framebuffer. A one-texel grid stays four pixels wide on
// the 1920×1080 fixture even when the sprite gets much wider than its art window.
export async function checkHandPixelGrid(page) {
  for (const sourceSize of [2, 1024, 32]) {
    await page.evaluate(size => window.__STORYBOOK_ADDONS_CHANNEL__.emit("updateStoryArgs", {
      storyId:"unity-hand--pixel-grid", updatedArgs:{sourceSize:size},
    }), sourceSize);
    const readout = page.locator(`output[data-source-size="${sourceSize}"]`);
    await page.waitForFunction(size => {
      const caption = document.querySelector(`output[data-source-size="${size}"]`);
      const hand = window.__spellsourceInspectUnityGameState()?.localPlayer?.hand;
      return hand?.some(c => c.cardId === "spell_story_grid_0_"+size) &&
        caption?.textContent.includes("Illustration 8 × 8 px · Particle 8 × 8 px");
    },sourceSize,{timeout:45000});
    assert.match(await readout.innerText(), /1920 × 1080 framebuffer px/);
    if (sourceSize === 1024) await checkOversizedGridClipping(page);
  }
}

async function checkOversizedGridClipping(page) {
  const targets = await page.evaluate(() => {
    window.__spellsourceUnityInstance.SendMessage("UnityWebComponentBridge","ExecuteBridgeCommandJson",'{"action":"get_ui_targets"}');
    const raw = window.__lastUnityWebComponentBridgeEvent;
    return (typeof raw === "string" ? JSON.parse(raw) : raw).uiTargets
      .filter(t => t.parentName.endsWith("/Hand") && t.label.startsWith("Grid "));
  });
  assert.equal(targets.length,2);
  const {default:sharp} = await import("sharp");
  // Unity loads assigned textures asynchronously. A previous frame can still
  // be visible for a moment after the state reply acknowledges a size change.
  const deadline = Date.now()+8000;
  let missing;
  do {
    missing = await findUnpaintedGridCard(page,targets,sharp);
    if (!missing) return;
    await page.waitForTimeout(200);
  } while (Date.now()<deadline);
  assert.fail(missing);
}

async function findUnpaintedGridCard(page, targets, sharp) {
  const {data,info:{width,height,channels}} = await sharp(await page.locator("canvas").screenshot()).raw().toBuffer({resolveWithObject:true});
  const top = Math.floor(height - await page.evaluate(()=>window.__spellsourceHandLayout.top));
  for (const card of targets) {
    // Exclude the gem and footer. The two remaining clusters of white glyphs
    // belong to the title and rules, which have to remain outside the artwork.
    const left=Math.ceil(card.xMin*width), right=Math.floor(card.xMax*width);
    let artRows=0, glyphRows=0;
    for (let y=top; y<top+(height-top)*.89; y++) {
      let ink=false, art=false;
      for(let x=left+Math.ceil((right-left)*.08);x<left+(right-left)*.75;x++){
        const i=(x+y*width)*channels;
        const r=data[i],g=data[i+1],b=data[i+2];
        ink ||= r>247 && g>247 && b>247;
        art ||= r===36&&g===46&&b===75 || r===92&&g===144&&b===179;
      }
      assert.ok(!(art && ink),card.label+" covers its title or rules on row "+y);
      if (art) artRows++;
      if (ink) glyphRows++;
    }
    if (artRows<=20 || glyphRows<=10) return card.label+" has "+artRows+" artwork rows and "+glyphRows+" text rows";
  }
  return undefined;
}
