import React from "react";
import type {Meta, StoryObj} from "@storybook/nextjs-vite";
import {SessionProvider} from "next-auth/react";
import type {Session} from "next-auth";
import {userEvent, within} from "storybook/test";
import ConversationWorkspace from "../../src/components/authoring/ConversationWorkspace";
import ChatPane from "../../src/components/authoring/ChatPane";
import Hub from "../../src/pages/authoring/index";

const session = {token:{sub:"10000000-0000-4000-8000-000000000001"}, expires:"2099-12-31"} as Session;
function Workspace({landing=false, restored=false}: {landing?:boolean; restored?:boolean}) {
  return <SessionProvider session={session}><ConversationWorkspace>
    {landing ? <Hub/> : <ChatPane projectId="workshop" threadId={restored ? "restored-reference" : "index-spark"}/>}
  </ConversationWorkspace></SessionProvider>;
}
const meta = {title:"Workshop/References",component:Workspace,parameters:{fullWorkspace:true}} satisfies Meta<typeof Workspace>;
export default meta;
type Story=StoryObj<typeof meta>;

export const InConversation: Story = {play:async({canvasElement})=>{
  const canvas=within(canvasElement);
  await userEvent.type(await canvas.findByRole("textbox",{name:"Message"}),"Refine the outline.");
  const opener = canvas.queryByRole("button",{name:"Open sidebar"});
  if (opener && !canvas.queryByRole("button",{name:"Artifacts",exact:true})) await userEvent.click(opener);
  await userEvent.click(await canvas.findByRole("button",{name:"Artifacts",exact:true}));
  await userEvent.click(await canvas.findByRole("button",{name:"Reference Beruel in chat"}));
  await canvas.findByRole("button",{name:"Remove Beruel"});
}};
export const FirstMessage: Story = {args:{landing:true},play:async({canvasElement})=>{
  const canvas=within(canvasElement);
  await userEvent.type(await canvas.findByRole("textbox",{name:"Message Spellsource"}),"Use the same palette.");
  const opener = canvas.queryByRole("button",{name:"Open sidebar"});
  if (opener && !canvas.queryByRole("button",{name:"Artifacts",exact:true})) await userEvent.click(opener);
  await userEvent.click(await canvas.findByRole("button",{name:"Artifacts",exact:true}));
  await userEvent.click(await canvas.findByRole("tab",{name:"Uploads"}));
  await userEvent.click(await canvas.findByRole("button",{name:"Reference beruel.png in chat"}));
  await canvas.findByRole("button",{name:"Remove beruel.png"});
}};

export const RestoredMessage: Story = {args:{restored:true},play:async({canvasElement})=>{
  await within(canvasElement).findByLabelText("Referenced Artwork Celadon Snail");
}};
