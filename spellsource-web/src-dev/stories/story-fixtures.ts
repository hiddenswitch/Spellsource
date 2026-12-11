import {http, HttpResponse} from "msw";
import {handGrid, maxGridSize} from "./hand-grid";
import {setupWorker} from "msw/browser";
import definitions from "./card-fixtures.json";
import type {CardsMap} from "../../src/lib/authoring-types";

export const entries = Object.fromEntries(definitions.map(c => [c.cardKey,c])) as CardsMap;
export const art = "/story-fixtures/minion_beruel-portrait.png";
const fixtureCards = new Set(Object.keys(entries));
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
    http.post("/api/authoring/layered-art",async ({request})=>{
      saved=await request.arrayBuffer();return HttpResponse.json({revision:++revision});
    }),
    http.all("/api/*",()=>HttpResponse.json({error:"This action needs a live Workshop session."},{status:404})),
  );
  startup=worker.start({onUnhandledRequest:"bypass",quiet:true});
  return startup;
}
