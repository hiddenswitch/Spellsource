import {messageArtifacts, messageUploads} from "../../lib/authoring-artifacts";

const artUrl = "/art/" + "a".repeat(64) + ".png";
const privateUrl = "/api/authoring/uploads?owner=alice&name=concept.png";
function parts(toolCallId: string, output: object, toolName = "") {
  return {type:"tool-result", toolCallId, toolName, output};
}
test("history contains generated assets even before assignment and points to their original reply", () => {
  const items = messageArtifacts({projectId:"p",threadId:"t",partsJson:[
    parts("art",{structured:{items:[{artUrl,prompt:"Moonlit creature"}]},media:[{kind:"pixel_art",url:artUrl}]}),
    parts("concept",{structured:{kind:"data-effectConcept", urls:[privateUrl]}}),
    parts("card",{structured:{kind:"data-cardPatch",status:"COMMITTED",updatedCardKeys:["spark"],
      revisionId:"r", cardsMap:{spark:{cardDesc:{name:"Index Spark"}},untouched:{cardDesc:{name:"Old card"}}}}}),
    parts("vfx",{structured:{cardKey:"spark",particleHierarchySpec:{}}}),
    parts("ignored",{structured:{status:"CONFLICT",updatedCardKeys:["spark"]}}),
  ]});
  expect(items.map(x=>[x.kind,x.title,x.toolCallId])).toEqual([["Artwork","Moonlit creature","art"],
    ["Artwork","Effect study","concept"],["Card","Index Spark","card"],["Effect","spark","vfx"]]);
  expect(items[1].thumbnail).toEqual(privateUrl);
  expect(items.every(x=>x.projectId==="p"&&x.threadId==="t")).toBe(true);
});
test("returns compact references for historic inline images and never replays unrelated tool secrets", () => {
  const items = messageArtifacts({projectId:"p",threadId:"t",partsJson:[
    parts("sprite",{kind:"data-proceduralSprite",media:[{kind:"pixel_art",base64Data:"private-bytes",label:"Orb"}]}),
    parts("other",{structured:{session:{playerSecret:"secret"}}}),
    parts("unsafe",{items:[{artUrl:"https://example.com/tracker.png",title:"Legacy"}]})]});
  expect(items).toHaveLength(2);
  expect(items.every(x=>!x.thumbnail)).toBe(true);
  expect(JSON.stringify(items)).not.toContain("private-bytes");
  expect(JSON.stringify(items)).not.toContain("playerSecret");
});
test("pins reusable classes and palette saves to their originating message",()=>{
  const items=messageArtifacts({id:"m",projectId:"p",threadId:"t",role:"assistant",partsJson:[
    parts("class",{structured:{revisionId:"r",updatedCardKeys:["twilight"],cardsMap:{twilight:{cardDesc:{type:"CLASS",name:"Twilight"}}}}}),
    {...parts("palette",{palettes:[{name:"dusk",colors:["#aa2233"]}]},"author_palette"),input:{operation:"save"}},
  ]});
  expect(items.map(v=>[v.kind,v.title,v.messageId])).toEqual([["Class","Twilight","m"],["Palette","dusk","m"]]);
});

test("uploads come from user file parts and carry their original message and owner",()=>{
  const owner="12345678-1234-1234-1234-123456789abc";
  const url="/api/authoring/uploads?owner="+owner+"&name="+"a".repeat(64)+"-ref.png";
  const row={id:"m",role:"user",authorSub:owner,projectId:"p",threadId:"t",partsJson:[
    {type:"text",text:"Use this."},{type:"file",url,filename:"Reference.png"}]};
  expect(messageUploads(row)).toMatchObject([{kind:"Upload",messageId:"m",toolCallId:"file-1",title:"Reference.png",thumbnail:url}]);
  expect(messageArtifacts(row)).toEqual([]);
  expect(messageUploads({...row,role:"assistant"})).toEqual([]);
  expect(messageUploads({...row,authorSub:"someone-else"})).toEqual([]);
});

test("extracts human-readable Effect artifacts across spell previews, proposals, WebGL commits, and actorEvents without indexing dry-run validations", () => {
  const webpThumb = "/art/" + "c".repeat(64) + ".webp";
  const items = messageArtifacts({
    id: "m-vfx",
    projectId: "p",
    threadId: "t",
    role: "assistant",
    partsJson: [
      parts(
        "study",
        {
          kind: "data-vfxPreview",
          cardKey: "spell_asteroid_impact",
          effectCategory: "IMPACT",
          hierarchyPath: "/workspace/artifacts/vfx/asteroid-impact-study-01/effect.json",
          particleHierarchySpec: {
            description: "Asteroid Impact",
            root: { name: "spell_asteroid_impact", children: [{ name: "CraterBurst" }] },
          },
          battlefieldStudy: {
            source: {
              name: "Asteroid Impact",
              description: "Deal 10 damage to an enemy unit.",
            },
          },
        },
        "build_spell_vfx"
      ),
      parts(
        "meteor-slug",
        {
          kind: "data-webglCommand",
          cardKey: "spell_meteor_shower",
          hierarchyPath: "/workspace/artifacts/vfx/meteor-shower/effect.json",
          particleHierarchySpec: {
            effectCategory: "AOE",
            description: "Falling burning stones across enemy board",
          },
          vfxPreview: { animatedUrl: webpThumb },
        },
        "build_spell_vfx"
      ),
      parts(
        "actor-preview",
        {
          kind: "data-vfxPreview",
          cardKey: "minion_darkshard_duelist",
          actorEventValidation: { attack: { ok: true }, hit: { ok: true } },
          battlefieldStudy: {
            players: [{ units: [{ cardId: "minion_darkshard_duelist", name: "Darkshard Duelist" }] }],
          },
        },
        "build_spell_vfx"
      ),
      parts(
        "dry-run",
        {
          kind: "data-vfxValidation",
          cardKey: "spell_meteor_shower",
          actorEventValidation: { attack: { ok: true } },
        },
        "build_spell_vfx"
      ),
    ],
  });

  expect(items.map((x) => [x.kind, x.title, x.cardKey, x.filePath, x.thumbnail])).toEqual([
    [
      "Effect",
      "Asteroid Impact",
      "spell_asteroid_impact",
      "/workspace/artifacts/vfx/asteroid-impact-study-01/effect.json",
      undefined,
    ],
    [
      "Effect",
      "Meteor Shower",
      "spell_meteor_shower",
      "/workspace/artifacts/vfx/meteor-shower/effect.json",
      webpThumb,
    ],
    ["Effect", "Darkshard Duelist", "minion_darkshard_duelist", undefined, undefined],
  ]);
  expect(items[0].searchText).toContain("meteor");
  expect(items[0].searchText).toContain("CraterBurst");
  expect(items[2].searchText).toContain("attack");
});
