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
      ["workshop","Workshop battlefield · 734 × 412","Mouse",734,412],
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
