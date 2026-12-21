import React from "react";
import type {Meta, StoryObj} from "@storybook/nextjs-vite";
import {expect, userEvent, within} from "storybook/test";
import CardPreview from "../../src/components/authoring/LargeCardPreview";
import DeckReplies, {CardResults, CurrentCards} from "../../src/components/authoring/DeckReply";
import {ArtworkReply} from "../../src/components/authoring/ArtworkReply";
import {ChatTools, ShareProjectDialog} from "../../src/components/authoring/ChatControls";
import Sidebar from "../../src/components/authoring/ConversationSwitcherBar";
import ArtifactSidebar from "../../src/components/authoring/ArtifactSidebar";
import ChatPane from "../../src/components/authoring/ChatPane";
import trainerSprites from "./fixtures/trainer-sprites.json";
import {entries,art,classCards} from "./story-fixtures";

const meta = {title:"Workshop",parameters:{layout:"fullscreen"}} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
const cards=Object.values(entries);
const deck={name:"Twilight studies",heroClass:"TWILIGHT",cards:cards.map(c=>({cardId:c.cardKey,count:2,cardDesc:c.cardDesc}))};
const threads=[
  {id:"index-spark",projectId:"one",projectTitle:"Archivist Workshop",title:"Index Spark playtest"},
  {id:"frost",projectId:"one",projectTitle:"Archivist Workshop",title:"Frost impact"},
  {id:"other",projectId:"two",projectTitle:"Twilight studies",title:"Deck adjustments"},
];
const card=cards[1];
export const Minion: Story={render:()=> <CardPreview card={card.cardDesc} entry={card}/>};
export const Spell: Story={render:()=> <CardPreview card={cards[0].cardDesc} entry={cards[0]}/>};
export const SpellEffectFallback: Story={render:()=> {
  const spell = {...cards[0].cardDesc, art: {...cards[0].cardDesc.art, sprite: undefined}};
  return <CardPreview card={spell} entry={{...cards[0], artHash: null, cardDesc:spell}}/>;
}};
export const CardDefinition: Story={...Minion,play:async({canvasElement})=>{
  await userEvent.click(await within(canvasElement).findByLabelText("View details for Beruel"));
}};
export const CurrentIllustration: Story={
  render:()=> {
    const {cardKey, cardDesc} = cards[0];
    const original = {...cardDesc, art: {...cardDesc.art, sprite: undefined}};
    return <CurrentCards.Provider value={entries}>
      <CardResults entries={{[cardKey]:{cardKey,cardDesc:original}}}/>
    </CurrentCards.Provider>;
  },
  play:async({canvasElement})=>{
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", {name:"View current"}));
    await expect(await canvas.findByRole("region", {name:"Current illustrations"})).toBeVisible();
  },
};
export const ClassAndSkill: Story={render:()=> <CardResults entries={classCards}/>};
export const EightCards: Story={render:()=> <CardResults entries={Object.fromEntries(cards.slice(0,8).map(c=>[c.cardKey,c]))}/>};
export const NineCards: Story={render:()=> <CardResults entries={entries}/>};
export const DeckList: Story={render:()=> <DeckReplies decks={[deck]}/>};
export const DeckGrid: Story={render:()=> <DeckReplies decks={[{...deck,cards:deck.cards.slice(0,3)}]}/>};
export const MultipleDecks: Story={render:()=> <DeckReplies decks={[deck,{...deck,name:"Opening hand",cards:deck.cards.slice(0,3)}]}/>};
export const Artwork: Story={render:()=> <ArtworkReply src="/story-fixtures/tidepool-sentinel.png" alt="Tidepool sentinel" prompt={trainerSprites[0].positivePrompt}/>};
export const ArtworkPrompt: Story={...Artwork,play:async({canvasElement})=>{
  await userEvent.click(await within(canvasElement).findByRole("button",{name:"Show prompt"}));
}};
export const Folders: Story={render:()=> <Sidebar threads={threads} activeThreadId="index-spark" onCreateThread={()=>{}} onNewInFolder={()=>{}} onRenameThread={()=>{}} onArchiveThread={()=>{}}/>};
export const ClosedFolder: Story={...Folders,play:async({canvasElement})=>{
  await userEvent.click(await within(canvasElement).findByRole("button",{name:"Archivist Workshop"}));
}};
export const Artifacts: Story={render:()=> <div style={{position:"relative",display:"flex",width:"min(280px,100%)",height:"min(600px,90dvh)"}}>
  <ArtifactSidebar onReference={()=>{}} onClose={()=>{}}/>
</div>};
export const FilteredArtifacts: Story={...Artifacts,play:async({canvasElement})=>{
  const canvas = within(canvasElement);
  const filter = canvas.getByRole("button",{name:"Filter by artifact type"});
  await userEvent.click(filter);
  await userEvent.click(canvas.getByRole("checkbox",{name:"Decks"}));
  await canvas.findByRole("button",{name:"Reference Archivist starter in chat"});
  await expect(canvas.queryByRole("button",{name:"Reference Beruel in chat"})).toBeNull();
  await userEvent.click(canvas.getByRole("checkbox",{name:"Cards"}));
  await canvas.findByRole("button",{name:"Reference Index Spark in chat"});
  await userEvent.keyboard("{Escape}");
  await userEvent.click(canvas.getByRole("button",{name:"Show more"}));
  await canvas.findByRole("button",{name:"Reference Archivist starter in chat"});
  await userEvent.click(filter);
}};
export const Uploads: Story={...Artifacts,play:async({canvasElement})=>{
  const canvas=within(canvasElement);
  await userEvent.click(await canvas.findByRole("tab",{name:"Uploads"}));
  await canvas.findByRole("link",{name:/design.md/});
}};
export const AttachmentAndComposer: Story={parameters:{fullWorkspace:true},render:()=> <ChatPane projectId="workshop" threadId="index-spark" threads={threads} tools={<ChatTools onChoose={()=>{}}/>}/>};

export const ComposerTools: Story={...AttachmentAndComposer,play:async({canvasElement})=>{
  await userEvent.click(await within(canvasElement).findByRole("button",{name:"Open authoring tools"}));
}};
function SharingDemo({shared=true}: {shared?:boolean}) {
  const [enabled,setEnabled]=React.useState(shared);
  const [open,setOpen]=React.useState(true);
  const [copied,setCopied]=React.useState(false);
  return <><button onClick={()=>setOpen(true)}>Share</button><ShareProjectDialog open={open} onClose={()=>setOpen(false)} name="Archivist Workshop"
    sharedUrl={enabled ? "https://spellsource.com/try/minion_beruel?projectId=example" : undefined}
    disabled={false} copied={copied} onCopy={()=>setCopied(true)} onToggle={()=>setEnabled(value=>!value)}/></>;
}
export const ShareProject: Story={render:()=> <SharingDemo/>};
export const PrivateProject: Story={render:()=> <SharingDemo shared={false}/>};

export const DeckRowPreview: Story={...DeckList,play:async({canvasElement})=>{
  const row=await within(canvasElement).findByText("Beruel");
  await userEvent.hover(row);
}};
export const NineDecks: Story={render:()=> <DeckReplies decks={cards.map(c=>({
  id:c.cardKey,name:c.cardDesc.name+" deck",cards:[{cardId:c.cardKey,count:2,cardDesc:c.cardDesc}],
}))}/>};
export const AttachedDraft: Story={...AttachmentAndComposer,play:async({canvasElement})=>{
  const chooser=await within(canvasElement).findByRole("button",{name:"Attach file"});
  const blob=await (await fetch(art)).blob();
  const transfer=new DataTransfer();
  transfer.items.add(new File([blob],"beruel-reference.png",{type:"image/png"}));
  chooser.dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:transfer}));
  await within(canvasElement).findByRole("img",{name:"beruel-reference.png"});
}};

const conversation = (threadId: string): Story => ({parameters:{fullWorkspace:true},
  render:()=> <ChatPane projectId="workshop" threadId={threadId} threads={[{id:threadId,projectId:"workshop",projectTitle:"Workshop",title:"Index Spark"}]} tools={<ChatTools onChoose={()=>{}}/>}/>});
export const WaitingForResponse: Story={...conversation("waiting"),play:async({canvasElement})=>{
  await within(canvasElement).findByText("Thinking…");
}};
export const Thinking: Story={...conversation("thinking"),play:async({canvasElement})=>{
  const canvas=within(canvasElement);
  await canvas.findByRole("button",{name:"Choosing a silhouette"});
  await canvas.findByRole("button",{name:"Stop response"});
}};
export const ThinkingOpened: Story={...conversation("thinking"),play:async({canvasElement})=>{
  const canvas=within(canvasElement);
  await userEvent.click(await canvas.findByRole("button",{name:"Choosing a silhouette"}));
  await canvas.findByText("A 64 by 64 sprite needs one strong shape.");
}};
export const SearchingWhileThinking: Story={...conversation("searching"),play:async({canvasElement})=>{
  await within(canvasElement).findByRole("button",{name:"Searching Spellsource"});
}};
export const PaintingASet: Story={...conversation("painting"),play:async({canvasElement})=>{
  await within(canvasElement).findByText("3 of 8");
  await within(canvasElement).findByText(/2m 1\ds/);
}};
export const ThoughtCollapsed: Story={...conversation("finished-thinking"),play:async({canvasElement})=>{
  await within(canvasElement).findByRole("button",{name:"Thought for 22 seconds"});
}};
export const ThoughtOpened: Story={...conversation("finished-thinking"),play:async({canvasElement})=>{
  const canvas=within(canvasElement);
  await userEvent.click(await canvas.findByRole("button",{name:/Thought for/}));
  await canvas.findByText("archivist bookmark spell");
}};
export const FailedStep: Story={...conversation("failed-step"),play:async({canvasElement})=>{
  const canvas=within(canvasElement);
  await userEvent.click(await canvas.findByRole("button",{name:/Thought for/}));
  await canvas.findByText("The program ran longer than 15 seconds.");
}};
export const ConceptThenSprite: Story={...conversation("concept-art"),play:async({canvasElement})=>{
  const canvas=within(canvasElement);
  await canvas.findByRole("img",{name:"A brass owl librarian at midnight"});
  await canvas.findByRole("img",{name:"The brass owl on two books"});
  await expect(canvas.getAllByRole("button",{name:/Besprited/i})).toHaveLength(1);
}};
export const ResumedAfterRefresh: Story={...conversation("resumed"),play:async({canvasElement})=>{
  const canvas=within(canvasElement);
  await canvas.findByText("This answer kept streaming after the refresh.");
  await canvas.findByRole("button",{name:"Send message"});
}};
export const StopResponse: Story={...conversation("thinking"),play:async({canvasElement})=>{
  const canvas=within(canvasElement);
  await canvas.findByRole("button",{name:"Choosing a silhouette"});
  await userEvent.click(canvas.getByRole("button",{name:"Stop response"}));
  await canvas.findByText("Stopped");
  await canvas.findByRole("button",{name:"Send message"});
}};
export const StoppedResponse: Story=conversation("stopped");
export const InterruptedResponse: Story=conversation("interrupted");

export const BattlefieldCritique: Story = conversation("effect-review");
