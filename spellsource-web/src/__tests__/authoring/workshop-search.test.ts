/** @jest-environment node */
import {buildIndex, decodeIndex, encodeIndex, findEntries, searchEntries} from "../../lib/workshop-search";
import {sanitizeWorkshopErrorText} from "../../lib/authoring-error-display";

test("private chat text and card metadata round trip without tool payloads",()=>{
  const entries = searchEntries({role:"assistant",projectId:"p",threadId:"t",id:"m",partsJson:[
    {type:"text",text:"Rework the alley lighting."},
    {type:"tool-result",toolCallId:"a",output:{playerSecret:"forbidden",updatedCardKeys:["lookout"],cardsMap:{
      lookout:{cardDesc:{name:"Alley Lookout"},artHash:"a".repeat(64)}
    }}}
  ]});
  const copy = decodeIndex(encodeIndex(entries));
  expect(findEntries(copy,"look")[0].artifact?.thumbnail).toBe("/art/"+"a".repeat(64)+".png");
  expect(findEntries(copy,"lighting")[0].threadId).toBe("t");
  expect(JSON.stringify(copy)).not.toContain("forbidden");
  expect(findEntries(copy,"alley")).toEqual(findEntries(buildIndex(entries),"alley"));
  copy.updateDoc({id:"chat/m",threadId:"t",title:"",text:"Nightfall"});
  expect(findEntries(copy,"lighting")).toHaveLength(0);
  expect(findEntries(copy,"night")).toHaveLength(1);
});
test("a failed match state check shows recovery copy",()=>{
  expect(sanitizeWorkshopErrorText(new Error("Exception while fetching data (/authoringMatchState) : null"),"match"))
    .toMatch(/reconnecting/i);
});

test("Besprited checkpoints retain a thumbnail without indexing the layered document",()=>{
  const thumbnailUrl = "/art/" + "b".repeat(64) + ".png";
  const entries = searchEntries({role:"assistant",projectId:"p",threadId:"t",id:"m",partsJson:[
    {type:"tool-result",toolCallId:"b",output:{kind:"data-bespritedWidget",workspacePath:"lookout.aseprite",
      artifactTitle:"Lookout",thumbnailUrl}}
  ]});
  expect(entries[0].artifact).toMatchObject({kind:"Artwork",filePath:"lookout.aseprite",thumbnail:thumbnailUrl});
});

test("a failed snapshot replay offers a way to restore the board without exposing trace details", () => {
  for (const detail of ["Step 4 action index 5 out of bounds (1)", "Missing or invalid recorded choice at 5"]) {
    const message = sanitizeWorkshopErrorText(new Error("Exception while fetching data (/startAuthoringMatch) : " + detail), "match");
    expect(message).toContain("restore the saved board directly");
    expect(message).not.toMatch(/Exception|index|choice|GraphQL/);
  }
});
