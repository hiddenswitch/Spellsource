// Run with Storybook on localhost. The output directory can resume an interrupted sweep.
import {chromium} from "playwright";
import {appendFileSync,existsSync,mkdirSync,readFileSync} from "node:fs";
import {join} from "node:path";
import assert from "node:assert/strict";

const directory = process.argv[2] ?? "build/hand-pixels";
mkdirSync(directory,{recursive:true});
const report = join(directory,"measurements.jsonl");
const browser = await chromium.launch({executablePath:process.env.CHROME_BIN,
  args:["--enable-unsafe-swiftshader","--use-angle=swiftshader"]});
try {
  for (const [width,height,dpr,pitch] of [[1920,1080,1,4],[1040,930,2,6]]) {
    const preset = width+"x"+height+"@"+dpr;
    const done = new Set(existsSync(report) ? readFileSync(report,"utf8").trim().split("\n").filter(Boolean)
      .map(line=>JSON.parse(line)).filter(row=>row.preset===preset && row.ok).map(row=>row.size) : []);
    const page = await browser.newPage({viewport:{width,height},deviceScaleFactor:dpr});
    const storyId = "unity-hand--pixel-grid";
    const open = async () => {
      await page.goto((process.env.STORYBOOK_URL ?? "http://localhost:6006")+"/iframe.html?id="+storyId+"&viewMode=story");
      await page.waitForFunction(()=>document.querySelector("output")?.innerText.includes("framebuffer"),null,{timeout:90000});
    };
    for (let size=2; size<=1024; size+=2) {
      if (done.has(size)) continue;
      if (!done.size || done.size%64===0 || page.url()==="about:blank") await open();
      await page.evaluate(({storyId,size})=>window.__STORYBOOK_ADDONS_CHANNEL__.emit("updateStoryArgs",
        {storyId,updatedArgs:{sourceSize:size}}),{storyId,size});
      const reading = await page.waitForFunction(size=>{
        const out = document.querySelector("output");
        const cards = window.__spellsourceInspectUnityGameState?.()?.localPlayer?.hand || [];
        if (Number(out?.dataset.sourceSize)!==size || cards.length!==4 ||
            cards.some((card,i)=>card.cardId!=="spell_story_grid_"+i+"_"+size)) return;
        const match = out.innerText.match(/Illustration (\d+) × (\d+) px · Particle (\d+) × (\d+) px/);
        if (!match) return;
        const canvas = document.querySelector("canvas");
        const box = canvas.getBoundingClientRect();
        return {marker:match.slice(1).map(Number),buffer:[canvas.width,canvas.height],
          physical:[Math.round(box.width*devicePixelRatio),Math.round(box.height*devicePixelRatio)]};
      },size,{timeout:18000,polling:120});
      const data = await reading.jsonValue();
      await reading.dispose();
      const ok = data.marker.every(m=>m===2*pitch) && data.buffer.every((n,i)=>n===data.physical[i]);
      if (!ok || [2,32,64,256,512,1024].includes(size))
        await page.screenshot({path:join(directory,preset+"-"+size+".png")});
      appendFileSync(report,JSON.stringify({preset,size,...data,ok})+"\n");
      assert.ok(ok,JSON.stringify({preset,size,...data}));
      done.add(size);
    }
    await page.close();
  }
} finally { await browser.close(); }
