import castBoard from "../../src/lib/approved-actor-cast-battlefield.json";
import {http, HttpResponse} from "msw";
import {handGrid, maxGridSize} from "./hand-grid";
import {setupWorker} from "msw/browser";
import definitions from "./card-fixtures.json";
import type {CardsMap} from "../../src/lib/authoring-types";

export const entries = Object.fromEntries(definitions.map(c => [c.cardKey,c])) as CardsMap;
export const art = "/story-fixtures/minion_beruel-portrait.png";
// Native hand captures for a low-contrast class, its unillustrated skill and a two-digit minion.
export const classCards: CardsMap = Object.fromEntries([
  {id:"class_sun_weaver", type:"CLASS", name:"Sun Weaver", baseManaCost:0,
    description:"Tie up enemy minions with rays and shine with fast allies.",
    art:{body:{vertex:{a:1,b:0.22,g:0.14,r:0.76}},shadow:{a:1,b:0.12,g:0.06,r:0.42},highlight:{a:1,b:0.44,g:0.38,r:0.95}}},
  {id:"hero_power_sun_beam", type:"HERO_POWER", name:"Sun Beam", baseManaCost:2, description:"Stun an enemy minion."},
  {id:"minion_firefly", type:"MINION", name:"Firefly", baseManaCost:2, baseAttack:10, baseHp:12,
    description:"Strike an enemy minion.", art:{sprite:{named:"Mothman"}}},
].map(card => [card.id, {cardKey:card.id, cardDesc:{...card, heroClass:"CRIMSON"}}]));
const fixtureCards = new Set([...Object.keys(entries), ...Object.keys(classCards)]);
const owner = "10000000-0000-4000-8000-000000000001";
const upload = "/api/authoring/uploads?owner="+owner+"&name="+"a".repeat(64)+"-beruel.png";
const artifactRows = [
  {id:"image",kind:"Artwork",title:"Beruel",thumbnail:art},
  {id:"card",kind:"Card",title:"Index Spark",cardKey:"spell_index_spark"},
  {id:"effect",kind:"Effect",title:"Frost impact"},
].map(item=>({...item,projectId:"workshop",threadId:"index-spark",messageId:"answer",toolCallId:"preview"}));

async function cardImage(id: string | null, portrait: boolean, effectOnly = false) {
  if (!id || !fixtureCards.has(id)) return new HttpResponse(null,{status:404});
  return fetch("/story-fixtures/"+id+(effectOnly && id === "spell_index_spark" ? "-effect" : "")+(portrait?"-portrait":"")+".png");
}

const user = (id: string, text: string) => ({role:"user",id,status:"COMPLETE",partsJson:[{type:"text",text}]});
const ago = (seconds: number) => Date.now() - seconds * 1000;
const thoughts = [
  {type:"reasoning",text:"**Reading the Index Spark rules**\n\nThe spell marks a card and rewards drawing it later, so the art should show a bookmark or a tagged page.",startedAt:ago(40),finishedAt:ago(32)},
  {type:"tool-result",toolName:"search_spellsource",toolCallId:"search",input:{query:"archivist bookmark spell"},output:{},startedAt:ago(32),finishedAt:ago(30)},
  {type:"tool-result",toolName:"skill",toolCallId:"guide",input:{name:"pixel-art-and-spell-vfx"},output:{},startedAt:ago(30),finishedAt:ago(29)},
  {type:"reasoning",text:"**Choosing a silhouette**\n\nA 64 by 64 sprite needs one strong shape:\n\n- an open book seen from the front\n- a bright tab above the spine",startedAt:ago(29),finishedAt:ago(18)},
];
/** Conversations that show how thoughts, tools and interruptions appear. */
const savedChats: Record<string, unknown[]> = {
  "effect-review": [user("ask","Review the arcane missile on the battlefield."),
    {role:"assistant",id:"reply",status:"COMPLETE",partsJson:[{
      type:"tool-result",toolName:"build_spell_vfx",toolCallId:"arcane-cast",input:{cardKey:"spell_review_arcane_missile"},
      output:{kind:"data-webglCommand",cardKey:"spell_review_arcane_missile",
        particleHierarchySpec:JSON.parse(castBoard.gameState.entities.find(e=>
          e.cardId==="spell_review_arcane_missile" && e.location?.zone==="HAND")!.art!.particleHierarchyJson!)}
    }]}],
  "finished-thinking": [user("ask","Paint Index Spark."),
    {role:"assistant",id:"reply",status:"COMPLETE",partsJson:[...thoughts,{type:"text",text:"I would paint an open book with a glowing tab above its spine."}]}],
  "failed-step": [user("ask","Check the draw rate."),
    {role:"assistant",id:"reply",status:"COMPLETE",partsJson:[thoughts[0],
      {type:"tool-error",toolName:"run_workspace_python",toolCallId:"python",input:{},errorText:"The program ran longer than 15 seconds.",startedAt:ago(20),finishedAt:ago(5)},
      {type:"text",text:"The simulation timed out, so I checked the curve by hand."}]}],
  "concept-art": [user("ask","Show me the Archivist's owl as a painting, then as a sprite."),
    {role:"assistant",id:"reply",status:"COMPLETE",partsJson:[thoughts[0],
      {type:"tool-result",toolName:"inspect_comfy",toolCallId:"nodes",input:{workflow:"ideogram-4.6"},output:{},startedAt:ago(90),finishedAt:ago(89)},
      {type:"tool-result",toolName:"run_comfy_workflow",toolCallId:"concept",input:{brief:"A brass owl librarian at midnight"},startedAt:ago(89),finishedAt:ago(18),
        output:{kind:"data-comfyArt",prompt:"A brass owl librarian at midnight",items:[],urls:["/story-fixtures/owl-concept.webp"]}},
      {type:"tool-result",toolName:"run_comfy_workflow",toolCallId:"sprite",input:{brief:"The brass owl on two books"},startedAt:ago(18),finishedAt:ago(4),
        output:{kind:"data-comfyArt",prompt:"The brass owl on two books",urls:[],items:[{badge:"A1",sha256:"c".repeat(64),artUrl:"/story-fixtures/owl-sprite.png",prompt:"The brass owl on two books",seed:42,modelUri:"models:/flux3-pixel/56",width:64,height:64,scale:8,createdAt:"2026-12-10T12:00:00Z"}]}},
      {type:"text",text:"The painting sets the pose and the brass highlights. The sprite keeps both at 64 by 64."}]}],
  stopped: [user("ask","Describe all nine cards."),
    {role:"assistant",id:"reply",status:"ABORTED",partsJson:[thoughts[0],{type:"text",text:"Index Spark costs one mana and"},{type:"outcome",outcome:"stopped"}]}],
  interrupted: [user("ask","Describe all nine cards."),
    {role:"assistant",id:"reply",status:"ERROR",partsJson:[{type:"text",text:"Index Spark costs one mana and"},{type:"outcome",outcome:"interrupted"}]}],
};
type Chunk = Record<string, unknown>;
const activity = (key: string, timing: object): Chunk => ({type:"message-metadata",messageMetadata:{activity:{[key]:timing}}});
const thinking: Chunk[] = [
  {type:"start",messageId:"live"},
  {type:"reasoning-start",id:"r"}, activity("reasoning-0",{startedAt:ago(6)}),
  {type:"reasoning-delta",id:"r",delta:"**Choosing a silhouette**\n\nA 64 by 64 sprite needs one strong shape."},
];
const painting: Chunk[] = [...thinking, {type:"reasoning-end",id:"r"}, activity("reasoning-0",{finishedAt:ago(2)}),
  {type:"tool-input-available",toolCallId:"art",toolName:"generate_card_set_art",input:{}},
];
/** Responses still running when the page opens. A response without a finish stays open. */
const liveChats: Record<string, () => Chunk[]> = {
  waiting: () => [{type:"start",messageId:"live"}],
  thinking: () => thinking,
  searching: () => [...thinking, {type:"reasoning-end",id:"r"},
    {type:"tool-input-available",toolCallId:"search",toolName:"search_spellsource",input:{query:"archivist bookmark spell"}}],
  painting: () => [...painting, activity("art",{startedAt:ago(134),progress:{done:3,total:8}})],
  resumed: () => [...thinking, {type:"reasoning-end",id:"r"}, activity("reasoning-0",{finishedAt:ago(1)}),
    {type:"text-start",id:"t"},{type:"text-delta",id:"t",delta:"This answer kept streaming "},{type:"text-delta",id:"t",delta:"after the refresh."},{type:"text-end",id:"t"},{type:"finish"}],
};
const stopped = new Set<() => void>();

let saved: ArrayBuffer | undefined;
let revision=0;
let startup: Promise<unknown> | undefined;
export function startStoryFixtures() {
  if (startup) return startup;
  const worker=setupWorker(
    http.get("/story-fixtures/hand-grid/:size", async ({params}) => {
      const size = Number(params.size);
      if (!Number.isInteger(size) || size < 2 || size > maxGridSize || size % 2) return new HttpResponse(null, {status:404});
      const blob = await new Promise<Blob | null>(resolve => handGrid(size).toBlob(resolve));
      return new HttpResponse(blob, {headers:{"Content-Type":"image/png"}});
    }),
    http.get("/art/bd430b2984b41f906596b78665902865e5f1360af3dded86e3f1ee4e3ee8adad.png",()=>fetch("/story-fixtures/index-spark-illustration.png")),
    http.post(/\/graphql$/, async ({request}) => {
      const {operationName} = await request.json() as {operationName?: string};
      if (operationName === "GetConfiguration") return HttpResponse.json({data: {configuration: {
        __typename: "ClientConfiguration", graphQlUrl: location.origin + "/graphql",
        keycloakResetPasswordUrl: "", keycloakAccountManagementUrl: "",
      }}});
      if (operationName === "GetGameCards") return HttpResponse.json({data: {cards: {
        __typename: "GetCardsResponse", version: "storybook", cachedOk: false, cards: [],
      }}});
      return HttpResponse.json({errors: [{message: "Only recorded matches are available in Storybook."}]});
    }),
    http.post(/\/graphql\/traces$/, () => new HttpResponse(null, {status:204})),
    http.get("/api/webgl/build",()=>fetch("/story-fixtures/webgl-build.json")),
    http.post("/api/authoring/card-image",async ({request})=>{
      const {id, art}=await request.json() as {id:string; art?: {sprite?: {named?: string}}};
      return cardImage(id,new URL(request.url).searchParams.get("view")==="portrait", !art?.sprite?.named);
    }),
    http.get("/api/try/card-image",({request})=>{
      const query=new URL(request.url).searchParams;
      return cardImage(query.get("cardId"),query.get("view")==="portrait");
    }),
    http.post("/api/try/deck-cards",()=>HttpResponse.json(Object.fromEntries(definitions.map(c=>[c.cardKey,c.cardDesc])))),
    http.get("/api/authoring/artifacts",({request})=>{
      const params = new URL(request.url).searchParams;
      if (params.get("tab") === "uploads") return HttpResponse.json({items:[{
      id:"upload",kind:"Upload",title:"beruel.png",thumbnail:upload,projectId:"workshop",threadId:"index-spark",messageId:"reference",toolCallId:"file-0"
    }, {
      id:"document", kind:"Upload", title:"design.md", fileUrl:"/api/authoring/uploads?owner="+owner+"&name="+"b".repeat(64)+"-design.md",
      projectId:"workshop", threadId:"index-spark", messageId:"design",toolCallId:"file-0"
    }], after:null});
      const older = params.has("after");
      const page = older ? [{...artifactRows[0], id:"deck",kind:"Deck",title:"Archivist starter",thumbnail:undefined}] : artifactRows;
      const kinds = params.getAll("kind");
      return HttpResponse.json({items:page.filter(item=>!kinds.length || kinds.includes(item.kind)), after:older ? null : "older"});
    }),
    http.post("/api/authoring/projects",async({request})=>{
      const body = await request.json() as {operation?:string};
      return body.operation === "create_project" ? HttpResponse.json({project:{id:"workshop"}}) : new HttpResponse(null,{status:400});
    }),
    http.get("/api/authoring/projects",()=>HttpResponse.json({threads:[{id:"index-spark",projectId:"workshop",projectTitle:"Workshop",title:"Index Spark"}]})),
    http.get("/api/authoring/uploads",()=>fetch(art)),
    http.post("/api/authoring/uploads",({request})=>{
      const name = new URL(request.url).searchParams.get("filename") || "reference.png";
      return HttpResponse.json({url:"/api/authoring/uploads?owner="+owner+"&name="+"a".repeat(64)+"-"+encodeURIComponent(name),
        mediaType:request.headers.get("Content-Type") || "image/png"});
    }),
    http.get("/api/authoring/stream-resume",({request})=>{
      const threadId = new URL(request.url).searchParams.get("threadId") ?? "";
      if (savedChats[threadId]) return HttpResponse.json({messages:savedChats[threadId],active:null});
      if (liveChats[threadId]) return HttpResponse.json({messages:[user("ask","Paint the Archivist set.")],active:{messageId:"live",finishedToolCallIds:[]}});
      return undefined;
    }),
    http.get("/api/authoring/chat-stream",({request})=>{
      const chunks = liveChats[new URL(request.url).searchParams.get("threadId") ?? ""]?.() ?? [];
      const encoder = new TextEncoder();
      return new HttpResponse(new ReadableStream({async start(controller) {
        const send = (chunk: Chunk) => controller.enqueue(encoder.encode("data: "+JSON.stringify(chunk)+"\n\n"));
        const stop = () => {
          stopped.delete(stop);
          send({type:"message-metadata",messageMetadata:{outcome:"stopped"}}); send({type:"finish"}); controller.close();
        };
        stopped.add(stop);
        for (const chunk of chunks) {
          if (!stopped.has(stop)) return;
          send(chunk);
          await new Promise(resolve=>setTimeout(resolve,20));
        }
        if (chunks.at(-1)?.type === "finish") {stopped.delete(stop); controller.close();}
      }}),{headers:{"Content-Type":"text/event-stream","x-resumable-stream-id":"live"}});
    }),
    http.delete("/api/authoring/chat-stream",()=>{for (const stop of stopped) stop(); return new HttpResponse(null,{status:202});}),
    http.get("/api/authoring/stream-resume",({request})=>HttpResponse.json({events:[],messages:new URL(request.url).searchParams.get("threadId") === "restored-reference" ? [{
      role:"user",id:"sent-reference",status:"COMPLETE",partsJson:[
        {type:"text",text:"Use this sprite."},
        {type:"data-artifactReference",data:{messageId:"answer",toolCallId:"preview",artifactId:"image",title:"Celadon Snail",kind:"Artwork"}}
      ]
    }] : [
      {role:"user",id:"reference",status:"COMPLETE",partsJson:[{type:"file",mediaType:"image/png",filename:"beruel.png",url:new URL(upload,location.origin).href},{type:"text",text:"Use this as the art reference."}]},
      {role:"assistant",id:"answer",status:"COMPLETE",partsJson:[{type:"text",text:"Which card would you like to use it for?"}]},
    ]})),
    http.get("/api/authoring/layered-art",()=>new HttpResponse(saved?.slice(0),{status:saved?200:204})),
    http.post("/api/authoring/besprited",()=>HttpResponse.json({session:"storybook",command:null})),
    http.post("/api/authoring/art",()=>HttpResponse.json({sha256:"a".repeat(64)})),
    http.post("/api/authoring/layered-art",async ({request})=>{
      if (new URL(request.url).searchParams.get("action")==="assign") return HttpResponse.json({revisionId:"assigned"});
      saved=await request.arrayBuffer();return HttpResponse.json({revision:++revision,head:"saved"});
    }),
    http.all("/api/*",()=>HttpResponse.json({error:"This action needs a live Workshop session."},{status:404})),
  );
  startup=worker.start({onUnhandledRequest:"bypass",quiet:true});
  return startup;
}
