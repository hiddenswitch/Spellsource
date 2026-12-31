/** @jest-environment node */
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import type {GetServerSidePropsContext} from "next";
import TryCard, {getServerSideProps} from "../pages/try/[cardId]";
import {getPublicCatalogueCard} from "../server/public-catalogue-card";
import {getSessionDirect} from "../pages/api/auth/[...nextauth]";

const mockPreview = jest.fn();
jest.mock("../pages/api/auth/[...nextauth]", () => ({getSessionDirect:jest.fn()}));
jest.mock("../server/public-catalogue-card", () => ({getPublicCatalogueCard:jest.fn()}));
jest.mock("../server/authoring/graphql-data-client", () => ({
  AuthoringGraphQLDataClient: jest.fn(() => ({getSharedCardPreview:mockPreview})),
}));
jest.mock("../components/public-site-layout", () => ({children}:{children:React.ReactNode}) => children);
jest.mock("../components/authoring/MatchReply", () => ({setup,label}:{setup:object;label:string}) =>
  <button data-match={JSON.stringify(setup)}>{label}</button>);

const cardId = "spell_lightning_strike";
const projectId = "016524b6-885a-402d-b900-9791b922e9aa";
const card = {name:"Lightning Strike",type:"SPELL",baseManaCost:2,description:"Deal $3 damage to an enemy."};
const preview = {projectId,cardKey:cardId,cardDesc:card,cardsMap:{secret:{cardDesc:{name:"Private card"}}}};
const setHeader = jest.fn();
const request = (query: GetServerSidePropsContext["query"]) =>
  getServerSideProps({query,params:{cardId},req:{},res:{setHeader}} as unknown as GetServerSidePropsContext);

beforeEach(()=>jest.clearAllMocks());

test.each([null,projectId])("play links use the Unity face and the matching on-demand seat for project %p",async id=>{
  mockPreview.mockResolvedValue(preview);
  (getPublicCatalogueCard as jest.MockedFunction<typeof getPublicCatalogueCard>).mockResolvedValue({...card,id:cardId});
  const data = await request(id ? {projectId:id} : {buildId:"candidate"});
  expect(data).toEqual({props:{cardId,projectId:id,name:card.name,baseManaCost:2,description:"Deal 3 damage to an enemy."}});
  if (!("props" in data)) throw Error("Expected a playable card");
  const html=renderToStaticMarkup(<TryCard {...await data.props}/>);
  expect(html).toContain('data-renderer="unity-hand"');
  expect(html).toContain("/api/try/card-image?cardId="+cardId+(id?"&amp;projectId="+id:""));
  expect(html).toContain("Play this card");
  expect(html).toContain("shared-card");
  expect(html).not.toContain("$3");
  expect(html).not.toContain("Private card");
  if (id) {
    expect(mockPreview).toHaveBeenCalledWith({projectId,cardKey:cardId});
    expect(setHeader).toHaveBeenCalledWith("Cache-Control","private, no-store");
    expect(getPublicCatalogueCard).not.toHaveBeenCalled();
  } else {
    expect(getPublicCatalogueCard).toHaveBeenCalledWith(cardId);
    expect(getSessionDirect).not.toHaveBeenCalled();
  }
});

test.each([null,{...preview,cardKey:"other"},{...preview,projectId:"other"}])(
  "missing or mismatched project card cannot open a different match %#", async response=>{
    mockPreview.mockResolvedValue(response);
    expect(await request({projectId})).toEqual({notFound:true});
    expect(getPublicCatalogueCard).not.toHaveBeenCalled();
    expect(setHeader).toHaveBeenCalledWith("Cache-Control","private, no-store");
  });

test("empty, malformed or duplicate project selectors cannot fall through to the catalogue", async()=>{
  for (const id of ["","bad",[projectId,projectId]]) {
    expect(await request({projectId:id})).toEqual({notFound:true});
  }
  expect(getPublicCatalogueCard).not.toHaveBeenCalled();
  expect(mockPreview).not.toHaveBeenCalled();
});
