import { messageArtifacts, messageUploads } from "../../lib/authoring-artifacts";
import { uploadUrl } from "../../lib/authoring-uploads";
import { readWorkshopArtifact, searchWorkshopArtifacts } from "../../server/authoring/workshop-artifact-tools";

const owner = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const id = "33333333-3333-4333-8333-333333333333";
const base = {id, authorSub: owner, projectId: "project", threadId: "thread", role: "assistant"};
const filename = "a".repeat(64) + "-reference.png";
const a = {type: "tool-result", toolCallId: "cards", output: {
  cardsMap: {a: {cardDesc: {id:"a", name:"Alpha", description:"Draw.", secretMarker:"never"}},
    b: {cardDesc: {id:"b", name:"Beta", description:"Other card", secretMarker:"never"}}},
  updatedCardKeys: ["a","b"], revisionId: "fixed", playerSecret: "never"}};
const row = {...base, partsJson: [a, {type:"text", text:"never"}]};
const [alpha, beta] = messageArtifacts(row);
const ref = {messageId:id, toolCallId:"cards", artifactId:alpha.id};
function mockClient(value: unknown) { return {executeGraphQL: jest.fn().mockResolvedValue(value)}; }

test("pinned read returns only the selected card and pins both ACL and message in GraphQL", async () => {
  const client = mockClient({allAuthoringChatMessages:{nodes:[row]}});
  const hit = await readWorkshopArtifact(client, owner, ref);
  expect(hit?.detail).toMatchObject({name:"Alpha", description:"Draw.", revisionId:"fixed"});
  expect(JSON.stringify(hit)).not.toMatch(/Beta|never|secretMarker/);
  expect(client.executeGraphQL.mock.calls[0][1]).toEqual({condition:{id,authorSub:owner}});
  expect(await readWorkshopArtifact(client, other, ref)).toBeNull();
  expect(await readWorkshopArtifact(client, owner, {...ref,toolCallId:"other-tool"})).toBeNull();
});

test("a continuation within a multi-card message returns the remaining pinned match", async () => {
  const client = mockClient({allAuthoringChatMessages:{edges:[{cursor:"first",node:row}],pageInfo:{hasNextPage:false}}});
  const first = await searchWorkshopArtifacts(client,owner,"project",{limit:1});
  expect(first.items.map(i=>i.artifactId)).toEqual([alpha.id]);
  const last = await searchWorkshopArtifacts(client,owner,"project",{limit:1,after:first.after!});
  expect(last.items.map(i=>i.artifactId)).toEqual([beta.id]);
  expect(last.after).toBeNull();
  expect(client.executeGraphQL.mock.calls[0][1].condition).toEqual({authorSub:owner,projectId:"project"});
  expect((await searchWorkshopArtifacts(client,other,"project",{})).items).toHaveLength(0);
  expect((await searchWorkshopArtifacts(client,owner,"other-project",{})).items).toHaveLength(0);
  expect((await searchWorkshopArtifacts(client,owner,"other-project",{scope:"all_my_projects",query:"Beta"})).items)
    .toEqual([expect.objectContaining({artifactId:beta.id, messageId:id})]);
});

test("resolves only owner-protected file parts in the pinned original user message", async () => {
  const original = {type:"file", mediaType:"image/png", filename:"Reference.png", url:uploadUrl(owner,filename)};
  const upload = {...base,role:"user", partsJson:[{type:"text",text:"never"}, original]};
  const locator = {messageId:id,toolCallId:"file-1",artifactId:messageUploads(upload)[0].id};
  const read = (message: typeof upload, user = owner) =>
    readWorkshopArtifact(mockClient({allAuthoringChatMessages:{nodes:[message]}}),user,locator);
  expect((await read(upload))?.detail).toEqual({mediaType:"image/png",filename:"Reference.png",
    url:original.url,workspacePath:"/workspace/uploads/"+filename});
  expect(await read(upload,other)).toBeNull();
  expect(await read({...upload,role:"assistant"})).toBeNull();
  for (const bad of [uploadUrl(other,filename), "https://unrelated.invalid"+original.url, "data:image/png;base64,AAAA"]) {
    expect(await read({...upload,partsJson:[upload.partsJson[0],{...original,url:bad}]})).toBeNull();
  }
});

test("unstarted setup has no match and a saved match requires an owned live-session row", async () => {
  const setup = {type:"tool-result",toolCallId:"play",output:{matchSetup:{projectId:"project"}}};
  expect(messageArtifacts({...base,partsJson:[setup]})).toEqual([]);
  const sessionId = "44444444-4444-4444-8444-444444444444";
  const message = {...base,partsJson:[{...setup,workshopMatchSessionIds:[sessionId,sessionId]}]};
  const [match] = messageArtifacts(message);
  expect(match.kind).toBe("Match");
  const pin = {messageId:id,toolCallId:match.toolCallId,artifactId:match.id};
  const client = {executeGraphQL:jest.fn().mockResolvedValueOnce({allAuthoringChatMessages:{nodes:[message]}})
    .mockResolvedValueOnce({allAuthoringLiveSessions:{nodes:[{id:sessionId,projectId:"other",ownerSub:other}]}})};
  expect(await readWorkshopArtifact(client,owner,pin)).toBeNull();
  expect(client.executeGraphQL.mock.calls[1][1].condition).toEqual({id:sessionId,ownerSub:owner,projectId:"project"});
});

test("legacy absolute own-domain file URLs resolve to the owner's canonical workspace path", async () => {
  const url = "https://spellsource.com"+uploadUrl(owner,filename);
  const message = {...base,role:"user",partsJson:[{type:"file",url,mediaType:"image/png"}]};
  const [upload]=messageUploads(message);
  const selected=await readWorkshopArtifact(mockClient({allAuthoringChatMessages:{nodes:[message]}}),owner,
    {messageId:id,artifactId:upload.id,toolCallId:"file-0"});
  expect(selected?.detail.workspacePath).toBe("/workspace/uploads/"+filename);
});

test("constructed artifacts resolve their queue archive and verify its original assistant tool", async () => {
  const sessionId = "44444444-4444-4444-8444-444444444444";
  const message = {...base, partsJson:[{type:"tool-result", toolCallId:"play", workshopMatchSessionIds:[sessionId],
    output:{matchSetup:{kind:"constructed"}}}]};
  const [match] = messageArtifacts(message);
  const pin = {messageId:id, toolCallId:match.toolCallId, artifactId:match.id};
  const archive = {ownerSub:owner, projectId:base.projectId, messageId:id, toolCall:"play"};
  function read(saved: typeof archive | null) {
    const client = {executeGraphQL: jest.fn().mockResolvedValueOnce({allAuthoringChatMessages:{nodes:[message]}})
      .mockResolvedValueOnce({workshopConstructedMatchById:saved})};
    return readWorkshopArtifact(client, owner, pin);
  }
  expect((await read(archive))?.detail).toEqual({sessionId, matchKind:"constructed"});
  expect(await read(null)).toBeNull();
  expect(await read({...archive, ownerSub:other})).toBeNull();
  expect(await read({...archive, projectId:"elsewhere"})).toBeNull();
  expect(await read({...archive, messageId:other})).toBeNull();
  expect(await read({...archive, toolCall:"different"})).toBeNull();
});
