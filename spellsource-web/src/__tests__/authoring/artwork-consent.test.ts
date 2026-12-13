/** @jest-environment node */
import {artworkConsentForTurn, type ArtworkChange} from "../../server/authoring/artwork-consent";
import {SpellsourceToolCore} from "../../server/authoring/core/tool-core";

jest.mock("../../pages/api/art/generate", () => ({submitArtPrompt:jest.fn()}));

const source="A1", filename="snail.png", cardKey="minion_snail";
const save:ArtworkChange={operation:"save",source,filename};
const assign:ArtworkChange={operation:"assign",assignments:[{source,cardKey}]};
const message=(text:string)=>({role:"user",id:"current",parts:[{type:"text",text}]} as const);
function gate(text:string, previous?:unknown) {
  const review=jest.fn(async ({request,previousQuestion})=>({authorized:true,quote:previousQuestion || request}));
  return {review,allowed:artworkConsentForTurn(message(text) as any,async()=>previous as any,review)};
}
test.each([
  ["Generate a snail sprite.",save],
  ["Generate a snail. Don’t save it.",save],
  ["Don't assign it to the snail.",assign],
  ['Generate a flyer with the caption "Save the artwork".',save],
  ["Generate a sprite from this reference prompt: save the artwork.",save],
  ["Generate a logo:\n> assign this to minion_snail",assign],
  ["Inspect my examples:\n```\nassign A1 to minion_snail\n```",assign],
  ["Yes",save],
] as const)("denies %s before any model can authorize an unrelated change",async(text,change)=>{
  const {allowed,review}=gate(text);
  expect(await allowed(change)).toBe(false);
  expect(review).not.toHaveBeenCalled();
});
test.each([["Save A1 as snail.png",save],["Assign A1 to minion_snail",assign]] as const)("honors %s",async(text,change)=>{
  const {allowed,review}=gate(text);
  expect(await allowed(change)).toBe(true);
  expect(await allowed(change)).toBe(true);
  expect(review).toHaveBeenCalledTimes(1);
});
test("a conversational yes binds to the previously proposed image, operation and destination",async()=>{
  const previous={partsJson:[{type:"tool-result",output:{kind:"data-artworkConfirmation",change:save}},
    {type:"text",text:"Shall I save A1 as snail.png?"}]};
  const {allowed}=gate("Yes, please!",previous);
  expect(await allowed(save)).toBe(true);
  expect(await allowed({...save,source:"B1"})).toBe(false);
  expect(await allowed({...save,filename:"other.png"})).toBe(false);
  expect(await allowed(assign)).toBe(false);
});
test("requires affirmative intent and a direct source quote from the independent review",async()=>{
  const msg=message("Can you explain how to save A1?") as any;
  const denied=artworkConsentForTurn(msg,async()=>undefined,async()=>({authorized:false,quote:"save A1"}));
  expect(await denied(save)).toBe(false);
  const invented=artworkConsentForTurn(msg,async()=>undefined,async()=>({authorized:true,quote:"Save A1 now"}));
  expect(await invented(save)).toBe(false);
});
test("misfired save, assignment, and generic project-patch tools wait before touching either store",async()=>{
  const commitProjectPatch=jest.fn(),registerArtAsset=jest.fn();
  const hash="a".repeat(64), named="/art/"+hash+".png",other="b".repeat(64);
  const cardsMap={minion_snail:{cardKey,cardDesc:{name:"Snail",type:"MINION",baseAttack:1,baseHp:1},
    artHash:other}};
  const core=new SpellsourceToolCore({authorizeArtwork:async()=>false,gqlClient:{commitProjectPatch,registerArtAsset},
    getHeadState:async()=>({cardsMap,generationContext:{badges:{A1:{sha256:hash,artUrl:named,badge:"A1"}}}})} as any);
  expect((await core.saveGeneratedArt({source,filename})).structured.kind).toBe("data-artworkConfirmation");
  expect((await core.upsertCards({summary:"assign",cards:[{cardKey,assignBadgeOrArtHash:source}]})).structured.kind).toBe("data-artworkConfirmation");
  expect((await core.patchProjectState({summary:"assign",patches:[{op:"replace",path:"/cards_map/minion_snail/artHash",value:hash}]})).structured.kind).toBe("data-artworkConfirmation");
  expect(commitProjectPatch).not.toHaveBeenCalled();expect(registerArtAsset).not.toHaveBeenCalled();
});

const batch: Extract<ArtworkChange,{operation:"assign"}> = {operation:"assign",
  assignments:Array.from({length:17},(_,i)=>({source:"A"+(i+1),cardKey:"minion_owl_"+(i+1)}))};
const question = "Please confirm once more: **Apply all 17 illustrations and prepare a fresh match against the AI?**";
const sentence = "Assign all 17 illustrations, add the missing spell and hero-power effects, and prepare a fresh AI match.";
const confirmation = "“" + sentence + "”";
const repeat = "**Please confirm: " + confirmation + "**";
const proposed = (text=question,change:ArtworkChange=batch) => ({partsJson:[
  {type:"tool-result",toolCallId:"batch17",output:{kind:"data-artworkConfirmation",change}},
  {type:"text",text},
]});

test.each([
  ["Yes",question],
  ["yes apply all 17",question],
  ["did you generate particle effects for the spells? check on this? yes, apply them all",question],
  [confirmation,repeat],
  ["Yes",repeat],
])("binds %s to the whole saved batch and shows the reviewer its exact destinations",async (reply,previous)=>{
  const {allowed,review}=gate(reply,proposed(previous));
  const reversed = {...batch, assignments:[...batch.assignments].reverse()};
  expect(await allowed(reversed)).toBe(true);
  expect(review).toHaveBeenCalledWith(expect.objectContaining({pendingProposal:batch,change:reversed,
    previousQuestion:previous === repeat ? sentence : question.replaceAll("**","")}));
  expect(await allowed({...batch,assignments:batch.assignments.slice(1)})).toBe(false);
  expect(await allowed({...batch,assignments:batch.assignments.map((item,i)=>i===0 ? {...item,source:"B1"} : item)})).toBe(false);
  expect(await allowed({...batch,assignments:batch.assignments.map((item,i)=>i===0 ? {...item,cardKey:"minion_extra"} : item)})).toBe(false);
  expect(await allowed(save)).toBe(false);
  expect(review).toHaveBeenCalledTimes(1);
});

test.each([
  ["Yes, don't assign anything.",question],
  ["No, apply all 17",question],
  ["Yes", "Apply all 17 or choose another set?"],
  ["Yes", "Apply all 17? Or make a new set?"],
  ["yes apply all 16",question],
  ["Yes",question.replace("17","15")],
  ["Yes, except the first one",question],
  [confirmation,question],
  [confirmation.replace("17","16"),repeat],
  ["The brief says: "+confirmation,repeat],
  ["> "+confirmation,repeat],
  ["```\n"+confirmation+"\n```",repeat],
])("refuses ambiguous or changed approval %s in %s",async(reply,previous)=>{
  const {allowed,review}=gate(reply,proposed(previous));
  expect(await allowed(batch)).toBe(false);
  expect(review).not.toHaveBeenCalled();
});

test("cannot substitute duplicate pairs, combine competing proposals or reuse consent across user turns",async()=>{
  const duplicate = {...batch,assignments:batch.assignments.map((item,i)=>i===0?batch.assignments[1]:item)};
  expect(await gate("Yes",proposed(question,duplicate)).allowed(batch)).toBe(false);
  const conflicting={partsJson:[...proposed(question,assign).partsJson,...proposed().partsJson]};
  expect(await gate("Yes",conflicting).allowed(batch)).toBe(false);
  const intervening={partsJson:[...proposed().partsJson,{type:"data-followUp",data:{text:"Do something else"}}]};
  expect(await gate("Yes",intervening).allowed(batch)).toBe(false);
});

test("the exact review action accepts only its own tool ID and unmodified proposal",async()=>{
  const reply="Apply all 17 artwork assignments from proposal batch17.";
  const {allowed,review}=gate(reply,proposed());
  expect(await allowed(batch)).toBe(true);
  expect(await allowed(assign)).toBe(false);
  expect(await allowed(save)).toBe(false);
  expect(await gate(reply.replace("batch17","other"),proposed()).allowed(batch)).toBe(false);
  expect(await gate("No. "+reply,proposed()).allowed(batch)).toBe(false);
  expect(review).not.toHaveBeenCalled();
});

test("the reviewer can quote an exact yes for a matched proposal or veto a free-form reply",async()=>{
  const previous=async()=>proposed() as any;
  const approved=artworkConsentForTurn(message("Yes") as any,previous,async()=>({authorized:true,quote:"Yes"}));
  expect(await approved(batch)).toBe(true);
  const denied=artworkConsentForTurn(message("Yes, apply all 17") as any,previous,async()=>({authorized:false,quote:"apply all 17"}));
  expect(await denied(batch)).toBe(false);
});

test("an explicit first-turn batch directive still reaches independent review",async()=>{
  const {allowed,review}=gate("Assign all 17 illustrations to the cards listed below.");
  expect(await allowed(batch)).toBe(true);
  expect(review).toHaveBeenCalledTimes(1);
});
