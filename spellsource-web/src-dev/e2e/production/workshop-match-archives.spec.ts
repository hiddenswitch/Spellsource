import { randomBytes, randomUUID } from "node:crypto";
import {writeFile} from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

test.skip(process.env.WORKSHOP_E2E_ARCHIVES !== "1", "Creates two private QA accounts and real matches");
test.use({trace:"off", launchOptions:{executablePath:process.env.WORKSHOP_E2E_CHROME,
  args:["--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader"]}});

const graphql = process.env.WORKSHOP_E2E_GRAPHQL ?? "https://graphql.spellsource.com/graphql";
type Dict = Record<string, any>;
async function query(request:APIRequestContext, token:string, document:string, variables:Dict = {}) {
  const response = await request.post(graphql,{headers:token ? {Authorization:"Bearer "+token} : {},data:{query:document,variables}});
  expect(response.ok()).toBeTruthy();
  const value = await response.json();
  expect(value.errors?.map((e:{message:string}) => e.message)).toBeUndefined();
  return value.data;
}
async function account(request:APIRequestContext) {
  const username = "archiveqa"+randomBytes(8).toString("hex"), password = randomBytes(22).toString("hex")+"Q!";
  const result = await query(request,"","mutation($input:CreateAccountInput!){createAccount(input:$input){accessToken{token}}}",
    {input:{username,password,email:username+"@spellsource.com",guest:false,decks:true}});
  return {username,password,token:String(result.createAccount.accessToken.token)};
}
async function project(request:APIRequestContext,token:string, data:Dict) {
  const response = await request.post("/api/authoring/projects",{headers:{Authorization:"Bearer "+token},data});
  if (!response.ok()) throw Error("Workshop "+data.operation+" returned "+response.status()+": "+(await response.json()).error);
  return response.json();
}
async function signIn(page:Page, user:{username:string;password:string}) {
  await page.goto("/authoring");
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await page.locator("#username").fill(user.username);
  await page.locator("#password").fill(user.password);
  await page.locator("#kc-login").click();
  await page.waitForURL(/\/authoring/);
  await expect(page.getByRole("textbox",{name:"Message Spellsource"})).toBeVisible();
  await expect.poll(async()=>Boolean((await (await page.request.get("/api/auth/session")).json()).user)).toBe(true);
}
async function clickLaunch(page:Page,label:string, operation:string) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/api/authoring/projects") && r.request().method() === "POST"
      && r.request().postDataJSON()?.operation === operation, {timeout: 60_000}),
    page.getByRole("button", {name:label, exact:true}).click({timeout: 60_000}),
  ]);
  if (!response.ok()) throw Error("Play returned "+response.status()+": "+(await response.json()).error);
  return response.json();
}

test("constructed and multi-position replies archive the exact game's private replay across reloads and restarts", async({request,page,browser},info)=>{
  test.setTimeout(15 * 60_000);
  const owner = await account(request), other = await account(request);
  const {project:p}=await project(request,owner.token,{operation:"create_project",title:"Private match archive QA",initialCardsMap:{}});
  const {thread}=await project(request,owner.token,{operation:"create_thread",projectId:p.id,title:"Archive checks"});
  const decks = await query(request,owner.token,"{decks{collection{id name}}}");
  expect(decks.decks.length).toBeGreaterThan(0);
  const deckId=decks.decks[0].collection.id;
  const append=async(id:string,parts:Dict[])=>query(request,owner.token,
    "mutation($input:AppendAuthoringChatMessageInput!){appendAuthoringChatMessage(input:$input){authoringChatMessage{id}}}",
    {input:{messageId:id,threadId:thread.id,partsJson:parts,status:"COMPLETE",role:"assistant"}});
  const queueMsg=randomUUID(),queueTool=randomUUID(),listMsg=randomUUID(),listTool=randomUUID();
  await append(queueMsg,[{type:"tool-result",toolName:"manage_game_session",toolCallId:queueTool,
    output:{playLabel:"Play constructed archive",matchSetup:{kind:"constructed",sourceMessageId:queueMsg,projectId:p.id,deckId,botDeckId:deckId,queueId:"quickPlay"}}}]);
  await signIn(page,owner);
  await page.goto("/authoring/"+p.id+"?threadId="+thread.id);
  async function drawer(id:string) {
    await page.getByRole("button",{name:"Artifacts",exact:true}).click();
    await expect(page.getByRole("button",{name:"Reference Match "+id.slice(0,8)+" in chat"})).toBeVisible();
    await page.getByRole("button",{name:"Close artifacts",exact:true}).click();
  }
  async function replay(id:string,kind:"constructed"|"draft", token=owner.token) {
    const data=kind==="constructed" ? await query(request,token,
      "query($p:UUID!,$id:UUID!){text:workshopConstructedReplay(matchProject:$p,archive:$id)}",{p:p.id,id}) :
      await query(request,token,"query($p:UUID!,$id:UUID!){text:workshopReplayText(matchProject:$p,matchSession:$id)}",{p:p.id,id});
    return data.text as string|null;
  }
  const first=await clickLaunch(page,"Play constructed archive","start_constructed_bot_match");
  expect(first.session.serverGameId).toMatch(/^\d+$/);
  expect(first.archiveId).toMatch(/^[0-9a-f-]{36}$/);
  await drawer(first.archiveId);
  await expect.poll(async()=>await replay(first.archiveId,"constructed")).toMatch(/"seed"\s*:\s*-?\d+/);
  const original=JSON.parse((await replay(first.archiveId,"constructed"))!);
  expect(original.contentVersion).toMatch(/^\d+$/);
  expect(original.deckCardIds.length).toBe(2);
  expect(original.deckCardIds[0].cardIds.length).toBeGreaterThan(0);
  expect([...original.deckCardIds[0].cardIds].sort()).toEqual([...original.deckCardIds[1].cardIds].sort());
  expect(await replay(first.archiveId,"constructed",other.token)).toBeNull();
  const resumed=page.waitForResponse(r=>r.url().endsWith("/api/authoring/projects")&&r.request().method()==="POST"&&r.request().postDataJSON()?.operation==="resume_match");
  await page.reload();
  expect((await (await resumed).json()).session.serverGameId).toBe(first.session.serverGameId);
  const next=await clickLaunch(page,"Restart match","start_constructed_bot_match");
  expect(next.archiveId).not.toBe(first.archiveId);
  expect(next.session.serverGameId).not.toBe(first.session.serverGameId);
  expect(await replay(first.archiveId,"constructed")).toContain(original.contentVersion);
  await query(request,owner.token,"mutation{concedeGame}");
  await page.goto("/authoring");
  await expect.poll(async () => (await query(request, owner.token, "{isInMatch}")).isInMatch).toBeNull();
  const player = {heroClass:"BLUE", mana:2, maxMana:2, handCardIds:["minion_hard_puncher"],
    deckCardIds:Array(15).fill("minion_hard_puncher")};
  const setup={projectId:p.id,expectedBaseRevisionId:p.headRevisionId,mode:"BOT",
    scenario:{seed:1960, player0:player, player1:{...player, heroClass:"RED"}}};
  const {session}=await project(request,owner.token,{operation:"start_match",...setup});
  const snapshots:{id:string;label:string}[]=[];
  for(const label of ["First saved position","Second saved position"]) {
    const {snapshot}=await project(request,owner.token,{...setup,operation:"save_snapshot",sessionId:session.id,snapshotLabel:label});
    snapshots.push(snapshot);
    if (snapshots.length===1) {
      const state=()=>project(request,owner.token,{operation:"match_state",sessionId:session.id});
      await expect.poll(async()=>((await state()).match.actions?.all ?? []).length,{timeout:20_000}).toBeGreaterThan(0);
      const actions=(await state()).match.actions.all as {action:number;actionType:string}[];
      const chosen=actions.find(a=>a.actionType==="END_TURN") ?? actions[0];
      await project(request,owner.token,{operation:"match_action",sessionId:session.id,actionIndex:chosen.action});
      const snapshotReplay=await query(request,owner.token,
        "query($p:UUID!,$s:UUID!){text:workshopReplayText(matchProject:$p,savedSnapshot:$s)}",{p:p.id,s:snapshot.id});
      const count=JSON.parse(snapshotReplay.text).actions?.length ?? 0;
      await expect.poll(async()=>JSON.parse((await replay(session.id,"draft"))!).actions?.length ?? 0,{timeout:20_000}).toBeGreaterThan(count);
    }
  }
  await append(listMsg,[{type:"tool-result",toolName:"manage_game_session",toolCallId:listTool,
    output:{structured:{kind:"data-snapshotsList",operation:"list_snapshots",snapshots:[...snapshots,snapshots[0]]}}}]);
  await page.goto("/authoring/"+p.id+"?threadId="+thread.id);
  const ids:string[]=[];
  for(const snapshot of snapshots) {
    const launched=await clickLaunch(page,"Play from "+snapshot.label,"start_match");
    ids.push(launched.session.id);
    const data=await query(request,owner.token,"query($id:UUID!){authoringLiveSessionById(id:$id){id originSnapshotId}}",{id:launched.session.id});
    expect(data.authoringLiveSessionById.originSnapshotId).toBe(snapshot.id);
    expect(await replay(launched.session.id,"draft",other.token)).toBeNull();
    expect(await replay(launched.session.id,"draft")).toMatch(/"contentVersion"/);
  }
  expect(new Set(ids).size).toBe(2);
  const read=async(id:string)=>query(request,owner.token,"query($id:UUID!){authoringChatMessageById(id:$id){partsJson}}",{id});
  const listPart=(await read(listMsg)).authoringChatMessageById.partsJson[0];
  expect(listPart.workshopMatchSessionIds).toEqual(ids);
  expect(listPart.workshopMatchPositions).toEqual(Object.fromEntries(ids.map((id,i)=>[id,snapshots[i].id])));
  expect((await read(queueMsg)).authoringChatMessageById.partsJson[0].workshopMatchSessionIds).toEqual([first.archiveId,next.archiveId]);
  await drawer(ids[1]);
  await page.screenshot({path:info.outputPath("saved-position-matches.png")});
  const wanted=[{id:first.archiveId,message:queueMsg},{id:ids[1],message:listMsg}];
  const references=wanted.map(({id,message})=>({messageId:message,artifactId:JSON.stringify([p.id,"Match",id])}));
  await page.getByRole("textbox",{name:"Message",exact:true}).fill(
    "Use read_workshop_artifact with materialize:true on both of these Match references: "+JSON.stringify(references)+
    ". Then use run_workspace_python to open both workspace files. For each print artifact.sessionId, "+
    "str(replay.seed), replay.contentVersion and the first telemetry span traceId in one line. Use actual values.");
  await page.getByRole("button",{name:"Send message"}).click();
  const exactSeed=(await replay(first.archiveId,"constructed"))!.match(/"seed"\s*:\s*(-?\d+)/)![1];
  await expect.poll(async()=>{
    const response=await page.request.get("/api/authoring/stream-resume",{params:{threadId:thread.id}});
    const rows=(await response.json()).messages as {status:string;partsJson:Dict[]}[];
    return rows.some(row=>{
      const parts=row.partsJson;
      const exported=parts.filter(part=>part.toolName==="read_workshop_artifact" && part.input?.materialize
        && part.output?.result?.detail?.workspacePath?.startsWith("/workspace/artifacts/"));
      const stdout=parts.filter(part=>part.toolName==="run_workspace_python" && part.output?.exitCode===0)
        .map(part=>part.output.output).join("\n");
      return row.status==="COMPLETE" && exported.length>=2 && stdout.includes(exactSeed) && wanted.every(
        ({id})=>stdout.includes(id) && stdout.includes(id.replaceAll("-","")));
    });
  },{timeout:300_000,intervals:[2000,4000]}).toBe(true);
  const second=await browser.newPage({baseURL:info.project.use.baseURL});
  try {
    await signIn(second,other);
    const privateItems=await second.request.get("/api/authoring/artifacts?kind=Match");
    expect(privateItems.ok()).toBeTruthy();
    const items=(await privateItems.json()).items;
    expect(items.some((item:{projectId:string})=>item.projectId===p.id)).toBe(false);
    const refused=await second.request.post("/api/authoring/projects",{data:{operation:"resume_match",resumeToken:next.resumeToken}});
    expect(refused.status()).toBe(403);
  } finally { await second.close(); }
  const proof=info.outputPath("private-match-archives.json");
  await writeFile(proof,JSON.stringify({project:p.id,thread:thread.id,constructed:{
    message:queueMsg,toolCall:queueTool,starts:[{archive:first.archiveId,game:first.session.serverGameId},
      {archive:next.archiveId,game:next.session.serverGameId}],contentVersion:original.contentVersion,seed:exactSeed},
    positions:snapshots.map((snapshot,index)=>({snapshot:snapshot.id,session:ids[index]})),listMessage:listMsg,
    listToolCall:listTool,workspaceFilesRead:wanted.map(item=>item.id),otherAccountSeatStatus:403},null,2)+"\n");
  await info.attach("private-match-archives",{path:proof,contentType:"application/json"});
});
