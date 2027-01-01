/** @jest-environment node */
import {artworkConsentForTurn, type ArtworkChange, type ArtworkDestination} from "../../server/authoring/artwork-consent";
import {SpellsourceToolCore} from "../../server/authoring/core/tool-core";
import {AuthoringGraphQLDataClient} from "../../server/authoring/graphql-data-client";
import {createProjectHeadStateLoader} from "../../server/authoring/project-head-state";
import {prepareAssignedArt} from "../../server/authoring/art-proposals";

jest.mock("../../pages/api/art/generate", () => ({}));
jest.mock("../../server/authoring/art-proposals", () => ({
  ...jest.requireActual("../../server/authoring/art-proposals"), prepareAssignedArt:jest.fn(),
}));

const cardKey = "minion_snail";
const otherKey = "minion_hare";
const destination: ArtworkDestination = {cardKey,publication:"unpublished"};
const assignment: ArtworkChange = {operation:"assign",assignments:[{cardKey,source:"A1"}]};
const project = {id:"project", ownerSub:"owner", headRevisionId:"head", isArchived:false};
const client = () => new AuthoringGraphQLDataClient({userSub:"editor",accessToken:"token"},{endpoint:"http://example.invalid"});
const hash = "a".repeat(64);
const artUrl = "/art/" + hash + ".png";
const snail = {name:"Snail",type:"MINION",baseAttack:2,baseHp:3,baseManaCost:2,id:"prior_id"};
const hare = {...snail,name:"Hare",id:otherKey};

function gate(text:string) {
  const history = jest.fn(async()=>undefined);
  const allowed = artworkConsentForTurn({role:"user",id:"current",parts:[{type:"text",text}]},history);
  return {allowed,history};
}

function setup(text:string, publishedIds:string[] | null = []) {
  const gqlClient = client();
  const {history,allowed} = gate(text);
  const query = jest.spyOn(gqlClient,"executeGraphQL").mockResolvedValue({
    authoringProjectById:project, allPublishedCards:publishedIds && {
      nodes:publishedIds.map(id=>({id})), totalCount:publishedIds.length,
    },
  });
  const commit = jest.spyOn(gqlClient,"commitProjectPatch").mockResolvedValue({
    ok:true, revision:{id:"saved"},
  } as Awaited<ReturnType<typeof gqlClient.commitProjectPatch>>);
  const register = jest.spyOn(gqlClient,"registerArtAsset");
  const loader = createProjectHeadStateLoader({
    projectId:project.id,
    gqlClient:{getProject:jest.fn().mockResolvedValue({...project,headRevision:{cardsMap:{[cardKey]:{cardKey,cardDesc:snail}}}})},
    initialGenerationContext:{nextSeriesIndex:1,badges:{A1:{badge:"A1",cardKey,sha256:hash,artUrl,
      prompt:"Snail",seed:1,modelUri:"test",createdAt:"2026-01-01T00:00:00Z"}}},
  });
  const core = new SpellsourceToolCore({userSub:"editor",projectId:project.id,threadId:"chat",gqlClient,
    getHeadState:loader.getHeadState,authorizeArtwork:allowed} as ConstructorParameters<typeof SpellsourceToolCore>[0]);
  return {core, query, commit, register, history};
}

beforeEach(()=>jest.clearAllMocks());

test("attach a generated badge to the requested draft, without saving to the collection or publishing",async()=>{
  const {core,query,commit,register,history} = setup("Illustrate the Snail. Don't publish it.");
  const result = await core.upsertCards({summary:"Snail",cards:[{cardKey,assignBadgeOrArtHash:"A1"}]});
  expect(result.structured).toMatchObject({kind:"data-cardPatch",status:"COMMITTED"});
  expect(query).toHaveBeenCalledWith(expect.stringContaining("allPublishedCards"), {
    project:"project",ids:["owner_project_minion_snail",cardKey,"prior_id"],limit:3,
  });
  expect(history).not.toHaveBeenCalled();
  expect(commit.mock.calls[0][0].proposedCardsMap?.[cardKey]).toMatchObject({artHash:hash,cardDesc:{art:{sprite:{named:artUrl}}}});
  expect(prepareAssignedArt).toHaveBeenCalledTimes(1);
  expect(register).not.toHaveBeenCalled();
  expect(query).toHaveBeenCalledTimes(1);
});

test("include the proposed new card, without requiring a second turn or explicit assignment verb",async()=>{
  const {core,commit,history} = setup("Create and illustrate a Hare.");
  await core.upsertCards({summary:"Hare",cards:[{cardKey:otherKey,cardDesc:{...hare,art:{sprite:{named:"Hare"}}}}]});
  expect(history).not.toHaveBeenCalled();
  expect(commit).toHaveBeenCalledTimes(1);
});

test.each([
  [["owner_project_minion_snail"]], [["prior_id"]], [["new_id"]], [[cardKey]], [null],
])("protected or unknown update %p retains explicit approval across descriptor changes",async(ids)=>{
  const {core,query,commit} = setup("Illustrate the Snail.",ids);
  const result = await core.upsertCards({summary:"Snail",cards:[
    {cardKey,cardDesc:{...snail,id:"new_id",art:{sprite:{named:"Snail"}}}},
  ]});
  expect(query.mock.calls[0][1]?.ids).toEqual(expect.arrayContaining(["prior_id","new_id"]));
  expect(result.structured.kind).toEqual("data-artworkConfirmation");
  expect(commit).not.toHaveBeenCalled();
  expect(prepareAssignedArt).not.toHaveBeenCalled();
});

test("a mixed request is atomic and inspection exposes protected keys, even for a collaborator",async()=>{
  const {core,commit} = setup("Illustrate both cards.",["owner_project_minion_snail"]);
  const inspection = await core.inspectProjectAndCatalogue({includeAnalytics:false,includeCatalogue:false});
  expect(inspection.structured.matchingProjectCards).toMatchObject([{cardKey,publication:"published"}]);
  const result = await core.upsertCards({summary:"Cards",cards:[
    {cardKey,assignBadgeOrArtHash:"A1"},{cardKey:otherKey,cardDesc:{...hare,art:{sprite:{named:"Hare"}}}},
  ]});
  expect(result.structured.kind).toBe("data-artworkConfirmation");
  expect(commit).not.toHaveBeenCalled();
  expect(prepareAssignedArt).not.toHaveBeenCalled();
});

test("explicit assignment of named artwork on a published key remains possible through a generic patch",async()=>{
  const {core,commit,history} = setup("Assign the Snail image to minion_snail.",["owner_project_minion_snail"]);
  await core.patchProjectState({summary:"Snail",patches:[
    {op:"add",path:"/cards_map/minion_snail/cardDesc/art",value:{sprite:{named:"Snail"}}},
  ]});
  expect(history).not.toHaveBeenCalled();
  expect(commit).toHaveBeenCalledTimes(1);
});

test("actor events follow the same draft policy and the same published protections",async()=>{
  const input = {cardKey,hierarchySpecOverride:{actorEvents:{death:{tag:"Fall"}}}};
  const draft = setup("Animate the Snail's death.");
  await draft.core.buildSpellVfx(input);
  const saved = draft.commit.mock.calls[0][0].proposedCardsMap?.[cardKey]?.cardDesc.art;
  expect(JSON.parse(saved!.particleHierarchyJson!)).toMatchObject({actorEvents:{death:{tag:"Fall"}}});
  const protectedCard = setup("Animate the Snail's death.",["owner_project_minion_snail"]);
  expect((await protectedCard.core.buildSpellVfx(input)).structured.kind).toBe("data-effectProposal");
  expect(protectedCard.commit).not.toHaveBeenCalled();
});

test.each(["Preview only", "Don’t auto-assign", "Please leave the artwork unchanged",
  "Let me choose", "Give me three alternatives to choose from", "No assignments"])(
  "opt-out before assignment, %s",async text=>{
    const {core,commit,history} = setup("Illustrate the Snail. "+text);
    await core.upsertCards({summary:"Snail",cards:[{cardKey,assignBadgeOrArtHash:"A1"}]});
    expect(history).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(prepareAssignedArt).not.toHaveBeenCalled();
  });

test.each(["can you create a class called farm animals", "Do it", "Yes"])(
  "a targeted draft edit never consults a prior proposal or another model, %s", async text => {
    const {core,commit,history} = setup(text);
    await core.upsertCards({summary:"Snail",cards:[{cardKey,assignBadgeOrArtHash:"A1"}]});
    expect(history).not.toHaveBeenCalled();
    expect(commit).toHaveBeenCalledTimes(1);
  });

test("a changed publication state invalidates draft status",async()=>{
  const {allowed} = gate("Illustrate the Snail.");
  expect(await allowed(assignment,[destination])).toBe(true);
  expect(await allowed(assignment,[{...destination,publication:"published"}])).toBe(false);
  expect(await allowed(assignment,[{...destination,publication:"unknown"}])).toBe(false);
  expect(await allowed(assignment,[{...destination,cardKey:otherKey}])).toBe(false);
  expect(await allowed({operation:"save",source:"A1",filename:"Snail.png"},[destination])).toBe(false);
});

test.each([
  [{...project,headRevisionId:"newer"},{nodes:[],totalCount:0}],
  [{...project,ownerSub:"other"},{nodes:[],totalCount:0}],
  [project,{nodes:[],totalCount:1}],
  [project,{nodes:[{id:"unexpected"}],totalCount:1}],
])("an inconsistent identity or partial GraphQL response never proves unpublished status %#",async (owner,rows)=>{
  const gql = client();
  jest.spyOn(gql,"executeGraphQL").mockResolvedValue({authoringProjectById:owner,allPublishedCards:rows});
  await expect(gql.publishedProjectCardKeys({projectId:"project",ownerSub:"owner",headRevisionId:"head",
    targets:[{cardKey,ids:[]}]})).rejects.toThrow(/publication/);
});
