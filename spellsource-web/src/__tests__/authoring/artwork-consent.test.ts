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
