import {checkHandControls, checkHandPixelGrid} from "./check-story-controls.mjs";
import {chromium} from "playwright";
import AxeBuilder from "@axe-core/playwright";
import {mkdir, readFile, writeFile} from "node:fs/promises";
import path from "node:path";

const origin=new URL(process.argv[2] || "http://localhost:6006");
const directory=path.resolve(process.argv[3] || "build/widget-audit");
await mkdir(directory,{recursive:true});
const index=await fetch(new URL("/index.json",origin));
if (!index.ok) throw Error("Could not load the Storybook index.");
const pattern=process.env.STORY_FILTER && new RegExp(process.env.STORY_FILTER);
const stories=Object.values((await index.json()).entries).filter(item=>item.type==="story" && (!pattern || pattern.test(item.id)));
if (!stories.length) throw Error("The Storybook index is empty.");
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,args:["--enable-unsafe-swiftshader"]});
const reports=[];
const sizes=JSON.parse(await readFile(new URL("../src-dev/stories/viewports.json",import.meta.url),"utf8"));
try {
  const matrix = Object.entries(sizes).flatMap(([id,size]) => [
    {id,size,pointer:size.type === "mobile" ? "touch" : "mouse",primary:true},
    {id,size,pointer:size.type === "mobile" ? "mouse" : "touch",primary:false},
  ]);
  for (const {id,size:{width,height},pointer,primary} of matrix) {
    const mode = primary ? id : id+"-"+pointer;
    const nativeOnly = !["phone","desktop"].includes(id);
    const viewport={width,height};
    const context=await browser.newContext({viewport,hasTouch:pointer==="touch",colorScheme:"dark"});
    await context.addInitScript(()=>{
      const observe=()=>{
        const channel=window.__STORYBOOK_ADDONS_CHANNEL__;
        if (!channel) { setTimeout(observe,10); return; }
        channel.on("storyRendered",()=>{window.storyAuditReady=true;});
        for (const event of ["storyErrored","storyThrewException","playFunctionThrewException"])
          channel.on(event,e=>{window.storyAuditError=e?.message || e?.title || event;});
      };
      observe();
    });
    for(const story of stories) {
      if (nativeOnly && !story.title.startsWith("Unity/")) continue;
      if (!primary && !story.title.startsWith("Unity/Hand")) continue;
      const page=await context.newPage();
      const problems=[];
      page.on("pageerror",e=>problems.push(e.stack || e.message));
      try {
        const url=new URL("/iframe.html",origin);
        url.search=new URLSearchParams({id:story.id,viewMode:"story"});
        if (story.title.startsWith("Unity/")) url.searchParams.set("args","screenSize:"+id+";pointerMode:"+pointer);
        await page.goto(url.href,{waitUntil:"domcontentloaded"});
        await page.waitForFunction(()=>window.storyAuditReady || window.storyAuditError ||
          document.body.classList.contains("sb-show-errordisplay"),{},{timeout:90000});
        const error=await page.evaluate(()=>window.storyAuditError || document.querySelector("body.sb-show-errordisplay #error-message")?.textContent);
        if (error) throw Error(error);
        if (story.title.startsWith("Unity/")) {
          await page.locator('[data-native-ready="true"]').waitFor({timeout:120000});
        }
        if (story.id === "unity-battlefield--seven-on-seven-with-weapons-and-statuses") {
          const clipped = await page.evaluate(() => {
            window.__spellsourceUnityInstance.SendMessage("UnityWebComponentBridge", "ExecuteBridgeCommandJson", '{"action":"get_battlefield_bounds"}');
            const raw = window.__lastUnityWebComponentBridgeEvent;
            const res = typeof raw === "string" ? JSON.parse(raw) : raw;
            const canvas = document.querySelector("canvas");
            if (!res?.ok || !Array.isArray(res.uiTargets) || !canvas) return ["Missing battlefield bounds"];
            const {width, height} = canvas;
            return res.uiTargets
              .filter(b => b.parentName === "Board" || b.parentName === "HandFace")
              .filter(b => !(b.xMin < b.xMax && b.yMin < b.yMax && b.xMin * width >= -0.5 && b.yMin * height >= -0.5 && b.xMax * width <= width + 0.5 && b.yMax * height <= height + 0.5))
              .map(b => `Clipped ${b.parentName} ${b.name} (${Math.round(b.xMin*width)}..${Math.round(b.xMax*width)} x ${Math.round(b.yMin*height)}..${Math.round(b.yMax*height)} in ${width}x${height})`);
          });
          problems.push(...clipped);
        }
        if (story.id === "unity-hand--pixel-grid") {
          const menuCovered=await page.evaluate(()=>{
            window.__spellsourceUnityInstance.SendMessage("UnityWebComponentBridge","ExecuteBridgeCommandJson",'{"action":"get_ui_targets"}');
            const raw=window.__lastUnityWebComponentBridgeEvent;
            const menu=(typeof raw==="string" ? JSON.parse(raw) : raw)?.uiTargets?.find(t=>t.name==="Button - Hamburger");
            if (!menu) throw Error("Native menu button is missing.");
            const canvas=document.querySelector("canvas").getBoundingClientRect();
            const readout=document.querySelector("output[data-source-size]").getBoundingClientRect();
            const x=canvas.x + menu.fx * canvas.width, y=canvas.y + menu.fy * canvas.height;
            return x>=readout.left && x<=readout.right && y>=readout.top && y<=readout.bottom;
          });
          if (menuCovered) throw Error("Pixel-grid readout covers the native menu button.");
          if (id === "wide" && pointer === "mouse") await checkHandPixelGrid(page);
        }
        if (story.id === "workshop-players--besprited-layered-artwork") {
          await page.frameLocator('iframe[title="Besprited artwork editor"]').locator("canvas").first().waitFor({timeout:60000});
          await page.waitForFunction(()=>document.querySelector('section[aria-label="Artwork editor"] [role="status"]')?.textContent==="");
        }
        if (story.id === "workshop--artwork") {
          const sprite = page.getByRole("img", {name:"Tidepool sentinel"});
          await sprite.waitFor();
          await page.waitForFunction(()=>document.querySelector('img[alt="Tidepool sentinel"]')?.naturalWidth===64);
          const integerScale=await sprite.evaluate(i=>i.naturalHeight===64 && i.clientWidth%64===0 && i.clientHeight===i.clientWidth);
          if (!integerScale) throw Error("Artwork no longer displays at its native integer pixel scale.");
        }
        await page.evaluate(()=>document.fonts.ready);
        await page.waitForFunction(()=>![...document.querySelectorAll("[data-pending-card]")].some(e=>{
          const r=e.getBoundingClientRect(); return r.width>0 && r.height>0 && r.top<innerHeight && r.bottom>0;
        }),{},{timeout:30000});
        // Hidden disclosure panels can contain lazy images that the browser never requests.
        await page.waitForFunction(()=>[...document.querySelectorAll("[data-workshop-story] img")].filter(i=>{
          const r=i.getBoundingClientRect();return r.width>0 && r.height>0 && r.top<innerHeight && r.bottom>0;
        }).every(i=>i.complete && i.naturalWidth>0 && i.getAttribute("aria-busy")!=="true"),{},{timeout:15000});
        await page.locator("[data-workshop-story]").waitFor();
        const result=await new AxeBuilder({page}).include("[data-workshop-story], .modal.show").withRules(["button-name","link-name","color-contrast","image-alt","label"]).analyze();
        for(const issue of result.violations) for(const node of issue.nodes) problems.push(issue.id+" "+node.target.join(" "));
        problems.push(...await page.evaluate(()=>{
          const found=[];
          if(document.documentElement.scrollWidth>innerWidth+1)found.push("Page overflows horizontally");
          const root=document.querySelector("[data-workshop-story]");
          for(const button of root.querySelectorAll("button")){
            const r=button.getBoundingClientRect();
            const children=[...button.children].filter(e=>e.getBoundingClientRect().width);
            if(!r.width || children.length!==1 || children[0].tagName.toLowerCase()!=="svg" || button.textContent.trim())continue;
            const icon=children[0].getBoundingClientRect();
            if(Math.abs((r.y+r.height/2)-(icon.y+icon.height/2))>2 || Math.abs((r.x+r.width/2)-(icon.x+icon.width/2))>2)found.push("Off-center icon: "+button.getAttribute("aria-label"));
          }
          return found;
        }));
      } catch(e) { problems.push(e.message); }
      const file=story.id+"--"+mode+".png";
      await page.screenshot({path:path.join(directory,file),animations:"disabled"});
      reports.push({story:story.id,mode,pointer,viewport,file,problems});
      console.log(mode,story.id,problems.length?"FAIL "+problems.join(" | "):"OK");
      await page.close();
    }
    await context.close();
  }
  if (stories.some(story=>story.id==="unity-hand--ten-cards-with-spells-and-minions")) {
    await checkHandControls(browser,origin,path.join(directory,"hand-device-controls.png"));
  }
} finally {await browser.close();}
await writeFile(path.join(directory,"audit.json"),JSON.stringify(reports,null,2));
const html=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const cards=stories.map(story=>{
  const rows=reports.filter(r=>r.story===story.id);
  const link=new URL("/",origin);
  link.searchParams.set("path","/story/"+story.id);
  return `<section><h2><a href="${html(link)}">${html(story.title)} / ${html(story.name)}</a></h2><div>`+
    rows.map(r=>`<figure><a href="${html(r.file)}"><img loading="lazy" src="${html(r.file)}" alt="${html(story.name)} on ${r.mode}"></a><figcaption>${r.mode} · ${r.problems.length ? r.problems.map(html).join(" · ") : "Passed"}</figcaption></figure>`).join("")+"</div></section>";
}).join("");
await writeFile(path.join(directory,"index.html"),`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Workshop widget audit</title><style>body{background:#171717;color:#eee;font:16px system-ui;margin:auto;padding:20px;max-width:1100px}a{color:#abd4ff}section{border-top:1px solid #555;margin-top:24px}h2{font-size:18px}section div{display:flex;flex-wrap:wrap;gap:16px}figure{margin:0;max-width:100%}img{max-width:100%;max-height:300px}figcaption{max-width:40rem;overflow-wrap:anywhere}</style><h1>Workshop widget audit</h1><p>${stories.length} stories · ${reports.length} captures · ${reports.filter(r=>r.problems.length).length} with findings</p>${cards}</html>`);
if(reports.some(r=>r.problems.length))process.exitCode=1;
