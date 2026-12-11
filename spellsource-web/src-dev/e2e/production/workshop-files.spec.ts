import {createHash, randomInt, randomUUID} from "node:crypto";
import {writeFile} from "node:fs/promises";
import {expect, test, type Page} from "@playwright/test";

// Run with WORKSHOP_E2E_FILES=1, WORKSHOP_E2E_USERNAME, WORKSHOP_E2E_PASSWORD and
// WORKSHOP_E2E_OTHER_TOKEN. The test creates a private conversation and starts a real match.
test.skip(process.env.WORKSHOP_E2E_FILES !== "1", "Opt-in signed Workshop integration");
test.use({
  trace:"off",
  launchOptions:{executablePath:process.env.WORKSHOP_E2E_CHROME,
    args:["--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader"]},
});
type Part = {type:string; toolName?:string; input?:Record<string,unknown>; output?:Record<string,unknown>;
  text?:string; filename?:string; url?:string; mediaType?:string; data?:Record<string,unknown>};
type Row = {id:string; role:string; status:string; partsJson:Part[]};
async function chat(page: Page, text:string) {
  await page.getByRole("textbox",{name:"Message",exact:true}).fill(text);
  await page.getByRole("button",{name:"Send message"}).click();
}
async function messages(page: Page, thread:string): Promise<Row[]> {
  const response=await page.request.get("/api/authoring/stream-resume",{params:{threadId:thread}});
  expect(response.ok()).toBeTruthy();
  return (await response.json()).messages;
}
function pythonOutput(row:Row) {
  return row.partsJson.filter(p=>p.toolName==="run_workspace_python" && p.output?.exitCode===0)
    .map(p=>String(p.output!.output)).join("\n");
}

test("a signed designer reopens private files and uses the recorded match replay and telemetry",async({page,playwright},info)=>{
  test.setTimeout(18*60_000);
  for(const key of ["WORKSHOP_E2E_USERNAME","WORKSHOP_E2E_PASSWORD","WORKSHOP_E2E_OTHER_TOKEN"]) {
    expect(process.env[key],`Supply ${key} for the opt-in test`).toBeTruthy();
  }
  const key="workshop-"+randomUUID().slice(0,8), name=key+".csv", out=key+"-total.txt";
  const values=[randomInt(18,90),randomInt(18,90),randomInt(18,90)];
  const sum=values.reduce((a,b)=>a+b,0);
  const bytes=Buffer.from("name,amount\n"+values.map((v,i)=>`row${i},${v}`).join("\n")+"\n");

  await page.goto("/authoring");
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await page.locator("#username").fill(process.env.WORKSHOP_E2E_USERNAME!);
  await page.locator("#password").fill(process.env.WORKSHOP_E2E_PASSWORD!);
  await page.locator("#kc-login").click();
  const composer=page.getByRole("textbox",{name:"Message Spellsource"});
  await composer.waitFor();
  const chooser=page.waitForEvent("filechooser");
  await page.getByRole("button",{name:"Attach file"}).click();
  await (await chooser).setFiles({name,mimeType:"text/csv",buffer:bytes});
  await composer.fill(`Use run_workspace_python to sum the amount column of my attached CSV, save its numeric total in /workspace/artifacts/${out}, and print the total.`);
  const firstTurn=page.waitForRequest(r=>r.url().endsWith("/api/authoring/chat") && r.method()==="POST");
  await page.getByRole("button",{name:"Start chat"}).click();
  const posted=(await firstTurn).postDataJSON();
  expect(posted.messages.at(-1).parts).toEqual(expect.arrayContaining([expect.objectContaining({type:"file",filename:name,mediaType:"text/csv"})]));
  const thread=posted.threadId;
  await expect.poll(async()=>(await messages(page,thread)).some(r=>r.status==="COMPLETE" && pythonOutput(r).includes(String(sum))),
    {timeout:240_000,intervals:[1500,3000]}).toBe(true);
  const source=(await messages(page,thread)).find(r=>r.role==="user" && r.partsJson.some(p=>p.filename===name))!;
  const file=source.partsJson.find(p=>p.filename===name)!;
  const response=await page.request.get(file.url!);
  expect(response.ok()).toBeTruthy();
  expect(await response.body()).toEqual(bytes);
  const other=await playwright.request.newContext({extraHTTPHeaders:{Authorization:"Bearer "+process.env.WORKSHOP_E2E_OTHER_TOKEN}});
  try {expect((await other.get(new URL(file.url!,page.url()).href)).status()).toBe(404);}
  finally {await other.dispose();}

  await page.reload();
  await page.getByRole("button",{name:"Artifacts",exact:true}).click();
  await page.getByRole("tab",{name:"Uploads"}).click();
  const reference=page.getByRole("button",{name:`Reference ${name} in chat`});
  const sourceHref=await reference.locator("..").getByRole("link").getAttribute("href");
  expect(sourceHref).toContain("message="+source.id);
  expect(sourceHref).toContain("artifact=file-");
  await reference.click();
  await page.getByRole("button",{name:"Remove "+name}).waitFor();
  await chat(page,`Use read_workshop_artifact on this original upload, then use run_workspace_python to reopen /workspace/artifacts/${out} and print the number you actually read.`);
  await expect.poll(async()=>(await messages(page,thread)).some(r=>r.status==="COMPLETE" &&
    r.partsJson.some(p=>p.toolName==="read_workshop_artifact") && pythonOutput(r).includes(String(sum))),
    {timeout:240_000,intervals:[1500,3000]}).toBe(true);
  await page.reload();
  await page.getByLabel("Referenced Upload "+name).waitFor();
  await page.screenshot({path:info.outputPath("upload-reopened.png")});

  await chat(page,"Prepare a playable Workshop match here. Use start_match with default decks.");
  const play=page.getByLabel("Playtest",{exact:true}).getByRole("button").first();
  await play.waitFor({timeout:180_000});
  const result=page.waitForResponse(r=>r.url().endsWith("/api/authoring/projects") && r.request().method()==="POST" &&
    r.request().postDataJSON()?.operation==="start_match");
  await play.click();
  const started=await result;
  expect(started.ok()).toBeTruthy();
  const {session}=await started.json();
  expect(session.id).toMatch(/^[a-f0-9-]{36}$/);
  await page.getByRole("button",{name:"Artifacts",exact:true}).click();
  const typeFilter = page.getByRole("button",{name:"Filter by artifact type"});
  await typeFilter.click();
  await page.getByRole("checkbox",{name:"Matches",exact:true}).check();
  await page.keyboard.press("Escape");
  const match=page.getByRole("button",{name:"Reference Match "+session.id.slice(0,8)+" in chat"});
  await match.click({timeout:90_000});
  await chat(page,'Use search_workshop_artifacts to find the match I just started and read_workshop_artifact with materialize:true on the selected match. Use run_workspace_python to open the exported JSON. Print a single JSON object with fields "traceId" (the first span traceId), "spans" (each operation in telemetry.spans), "contentVersion" (the decimal string replay.contentVersion), "seed" (str(replay.seed)), and "deckSizes" (the number of cardIds in each replay.deckCardIds entry). Use actual file values.');
  const traceId=session.id.replaceAll("-","");
  await expect.poll(async()=>(await messages(page,thread)).some(r=>r.status==="COMPLETE" &&
    r.partsJson.some(p=>p.toolName==="search_workshop_artifacts") &&
    r.partsJson.some(p=>p.toolName==="read_workshop_artifact" && p.input?.materialize===true) &&
    pythonOutput(r).includes(traceId) && pythonOutput(r).includes("workshop.match.start")),
    {timeout:300_000,intervals:[1500,3000]}).toBe(true);
  const row=(await messages(page,thread)).find(r=>pythonOutput(r).includes(traceId))!;
  const traceOutput=pythonOutput(row).split("\n").map(line=>{
    try { return JSON.parse(line); } catch { return null; }
  }).find(value=>value?.traceId===traceId);
  expect(traceOutput?.spans).toContain("workshop.match.start");
  expect(traceOutput?.contentVersion).toMatch(/^\d+$/);
  expect(traceOutput?.seed).toMatch(/^-?\d+$/);
  expect(traceOutput?.deckSizes).toHaveLength(2);
  for(const size of traceOutput.deckSizes) expect(size).toBeGreaterThan(0);
  const materialization=row.partsJson.find(p=>p.toolName==="read_workshop_artifact" && p.input?.materialize)!;
  const detail=(materialization.output?.result as {detail?:{workspacePath?:string}})?.detail;
  expect(detail?.workspacePath).toMatch(/^\/workspace\/artifacts\//);
  const proof={thread,project:posted.projectId,sessionId:session.id,traceId,sha256:createHash("sha256").update(bytes).digest("hex"),
    sourceMessage:source.id,artifactPath:detail!.workspacePath,workspaceOutput:pythonOutput(row)};
  const proofPath=info.outputPath("signed-workspace-proof.json");
  await writeFile(proofPath,JSON.stringify(proof,null,2)+"\n");
  await info.attach("signed-workspace-proof",{path:proofPath,contentType:"application/json"});
});
