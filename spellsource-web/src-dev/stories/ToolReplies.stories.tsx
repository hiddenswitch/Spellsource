import castBoard from "../../src/lib/approved-actor-cast-battlefield.json";
import React from "react";
import type {Meta, StoryObj} from "@storybook/nextjs-vite";
import {expect, userEvent, within} from "storybook/test";
import {UniversalMultimediaFallback} from "../../src/components/authoring/ChatPane";
import {ElapsedView} from "../../src/components/authoring/ThinkingSteps";
import type {ArtProgress} from "../../src/lib/authoring-chat-stream";
import ConversationMarkdown from "../../src/components/authoring/ConversationMarkdown";
import type {AuthoringGameSnapshot, SandboxValidationReport} from "../../src/lib/authoring-types";
import analytics from "./fixtures/index-spark-audit.json";

const meta = {
  title: "Workshop/Tool replies",
  component: UniversalMultimediaFallback,
  args: {toolName: "manage_game_session", toolCallId: "storybook-tool-reply"},
  parameters: {layout: "fullscreen"},
} satisfies Meta<typeof UniversalMultimediaFallback>;
export default meta;
type Story = StoryObj<typeof meta>;

const projectId = "1cd12d46-407a-45fe-b53e-b568902c28fe";
const revisionId = "26242c40-d890-4c3f-9296-ca83641d756a";
const checks: SandboxValidationReport = {
  status: "PASSED", sandboxBackend:"kubernetes-agent-sandbox", durationMs:168,
  cardResults:{spell_index_spark:{validSchema:true,jitCompiled:true,fuzzGamesPlayed:8,warnings:[],errors:[]}},
  testAssertions:[
    {name:"Index Spark draws exactly one card",passed:true,durationMs:24},
    {name:"Discover uses the match’s published catalogue version",passed:true,durationMs:36},
  ],
};
const snapshot: AuthoringGameSnapshot = {
  id:"18b72e34-f89c-424b-ada0-2ceb46fe9097", projectId, pinnedRevisionId:revisionId,
  label:"Before Index Spark", turnNumber:3, activePlayerId:0, compatibilityBadge:"PINNED",
  cardsManifestJson:{},gameStateJson:{},traceJson:{},createdAt:"2026-12-01T12:00:00Z",createdBySub:"storybook",
};

export const TestsPassed: Story = {
  args:{toolName:"validate_and_test_cards",result:{kind:"data-testReport",revisionId,report:checks}},
  play:async({canvasElement})=>{
    const view=within(canvasElement);
    await userEvent.click(view.getByText("Tests passed (2/2)"));
    await expect(view.getByText(/Index Spark draws exactly one card/)).toBeVisible();
  },
};
export const TestsFailed: Story = {
  args:{toolName:"execute_sandbox_check",result:{kind:"data-testReport",revisionId,
    report:{...checks,status:"FAILED",testAssertions:[checks.testAssertions[0],{
      ...checks.testAssertions[1],passed:false,message:"Expected catalogue version 42, received 43.",
    }]} satisfies SandboxValidationReport}},
  play:async({canvasElement})=>{
    await expect(within(canvasElement).getByText(/Expected catalogue version 42/)).toBeVisible();
  },
};
export const TestsPending: Story = {
  args:{toolName:"execute_sandbox_check",result:{kind:"data-testReport",revisionId,
    report:{...checks,status:"PENDING",testAssertions:[],cardResults:{}} satisfies SandboxValidationReport}},
};

export const PaletteList: Story = {
  args:{toolName:"author_palette",args:{operation:"list"},result:{summaryText:"Your palettes",palettes:[
    {name:"Archive violet",preferred:true,revision:3,colors:["#21172d","#493563","#7b589a","#bd9dd2","#efe4ef"]},
    {name:"Cold copper",preferred:false,revision:1,colors:["#281d24","#7c493e","#bc7956","#7ba69c"]},
  ]}},
  play:async({canvasElement})=>{
    const palette=within(canvasElement).getByRole("region",{name:"Palettes"});
    await expect(within(palette).getByLabelText("#7b589a")).toBeVisible();
  },
};

const joinUrl="https://spellsource.example/game?room=ARCHIVE";
export const PvpInvite: Story = {
  args:{toolName:"manage_collection_decks_and_invites",result:{
    kind:"data-matchInviteQr",operation:"create_match_invite_qr",inviteTarget:"pvp_deck",
    inviteId:"14dc677b-a18d-45c7-81d5-4f701e32ba94",queueId:"archive",joinUrl,status:"PENDING",
    invite:{id:"14dc677b-a18d-45c7-81d5-4f701e32ba94",queueId:"archive",joinUrl,status:"PENDING"},
    media:[{kind:"qr_code",label:"PvP Match Invite QR",mimeType:"image/png",width:328,height:368,
      url:new URL("./fixtures/archive-invite-qr.png",import.meta.url).href,
      metadata:{joinUrl,matrixSize:33,qrVersion:4}}],
  }},
  play:async({canvasElement})=>{
    await expect(within(canvasElement).getAllByRole("img")).toHaveLength(1);
    await expect(within(canvasElement).getByRole("img",{name:"Match invitation QR code"})).toBeVisible();
    await expect(within(canvasElement).queryByText("Complete")).not.toBeInTheDocument();
    await expect(within(canvasElement).getByText(joinUrl)).toBeVisible();
  },
};

export const SavedPosition: Story = {
  args:{result:{kind:"data-snapshotSaved",operation:"save_snapshot",snapshot}},
  play:async({canvasElement})=>{
    await expect(within(canvasElement).getByRole("button",{name:"Play from Before Index Spark"})).toBeVisible();
  },
};
export const PositionList: Story = {
  args:{result:{kind:"data-snapshotsList",operation:"list_snapshots",snapshots:[snapshot,
    {...snapshot,id:"6a3ef90b-b4cc-41eb-bf34-4ec92bec7fb7",label:"After Discover",turnNumber:5}]}},
};
export const NoSavedPositions: Story = {args:{result:{kind:"data-snapshotsList",operation:"list_snapshots",snapshots:[]}}};
export const SharedPositionLink: Story = {args:{result:{snapshotId:snapshot.id,playUrl:"/playtest/storybook-saved-position"}}};
export const MatchTurn: Story = {args:{result:{kind:"data-liveSession",operation:"inspect_state",
  matchState:{turnNumber:3,gameState:{isLocalPlayerTurn:true}}}}};
export const MatchEnded: Story = {args:{result:{kind:"data-liveSession",operation:"inspect_state",
  matchState:{turnNumber:9,gameOver:{localPlayerWon:true}}}}};

export const ProjectAudit: Story = {
  args:{toolName:"inspect_project_and_catalogue",args:{includeAnalytics:true},result:{
    kind:"data-projectInspection",projectId,headRevisionId:revisionId,totalProjectCards:1,matchingProjectCards:[],analytics,
  }},
  render:args=><><UniversalMultimediaFallback {...args}/>
    <ConversationMarkdown text={`The set has **${analytics.collectibleCards} collectible card**. The common-complexity check passed for Index Spark. The set still needs a hero and hero power.`}/>
  </>,
  parameters:{docs:{description:{story:"A live project inspection supplies analytics to the assistant. Its response appears as conversation text."}}},
};
export const HistoricalDesignAudit: Story = {
  args:{toolName:"execute_sandbox_check",result:{designAudit:{
    summary:"Common complexity is within the set’s target.",nwoStatus:"PASS",nwoCommonComplexityScore:2.4,
    asfan:{Guard:1.35,Removal:0.9},recommendations:["Add a two-mana unit to fill the early curve."],
  }}},
  parameters:{docs:{description:{story:"Audit payload retained in earlier saved tool replies."}}},
};
export const RevisionConflict: Story = {
  args:{toolName:"patch_project_state",result:{kind:"data-cardPatch",status:"CONFLICT",
    summary:"The target card changed in another conversation.",conflict:{expectedBaseRevisionId:revisionId}}},
};
export const ToolError: Story = {args:{toolName:"compile_card_script",result:{status:"FAILED",
  error:"Unknown spell class on line 12. Choose an implementation from the engine catalogue."}},
  play:async({canvasElement})=>{
    const view=within(canvasElement);
    await expect(view.getByText("Failed")).toBeVisible();
    await expect(view.queryByText("Complete")).not.toBeInTheDocument();
    await expect(view.getByRole("alert")).toBeVisible();
  },
};
export const GeneratingArtwork: Story = {args:{toolName:"generate_card_art_variations",status:{type:"running"},result:null}};
function artworkProgress(progress: ArtProgress, elapsed: number, stageLabel: string, durationText: string): Story {
  return {
    render:()=> <div>
      <UniversalMultimediaFallback toolName="generate_card_art_variations" toolCallId="storybook-art-progress" status={{type:"running"}} result={null}/>
      <ElapsedView timing={{startedAt:1,progress}} now={1 + elapsed}/>
    </div>,
    play:async({canvasElement})=>{
      const view=within(canvasElement);
      await expect(view.getByText(stageLabel)).toBeVisible();
      await expect(view.getByText(durationText)).toBeVisible();
      const bar = view.getByRole("progressbar");
      await expect(bar).toBeVisible();
      if (progress.stage === "drawing") await expect(bar).toHaveAttribute("aria-valuenow",String(progress.step));
    },
  };
}
export const ArtworkWaiting: Story = artworkProgress({stage:"waiting"},63_000,"Waiting for a GPU","1m 3s");
export const ArtworkLoading: Story = artworkProgress({stage:"loading"},71_000,"Loading the model","1m 11s");
export const ArtworkDrawing: Story = artworkProgress({stage:"drawing",step:5,steps:8},80_000,"Drawing","1m 20s");
export const ArtworkFinishing: Story = artworkProgress({stage:"finishing",step:8,steps:8},84_000,"Finishing","1m 24s");
export const ArtworkSaving: Story = artworkProgress({stage:"saving",step:8,steps:8},86_000,"Saving","1m 26s");
export const SetArtworkDrawing: Story = artworkProgress({stage:"drawing",step:3,steps:8,done:1,total:6},95_000,"2 of 6","1m 35s");
export const SavedArtwork: Story = {args:{toolName:"save_generated_art",result:{kind:"data-savedArtwork",filename:"copper-snail.png"}}};
export const CollectionToolFallback: Story = {
  args:{toolName:"manage_collection_decks_and_invites",result:{kind:"data-collectionContent",operation:"list_saved_content",
    summaryText:"Loaded saved content: 0 projects, 0 published cards, 0 decks.",projects:[],publishedCards:[],decks:[]}},
};

export const BespritedCapture: Story = {
  args: {toolName:"edit_aseprite_asset", result:{kind:"data-bespritedCapture",media:[{
    kind:"editor_capture",label:"Besprited viewport",mimeType:"image/png",url:"/story-fixtures/besprited-editor-capture.png",
  }]}},
  play:async({canvasElement})=>{
    await expect(within(canvasElement).getByRole("img",{name:"Besprited editor after the requested operation"})).toBeVisible();
  },
};

export const EffectReplay: Story = {
  args: {toolName:"build_spell_vfx", result: {
    previousHierarchy: castBoard.gameState.entities.find(e =>
      e.cardId === "spell_review_frost_lance" && e.location?.zone === "HAND")!.art!.particleHierarchyJson,
    particleHierarchySpec: JSON.parse(castBoard.gameState.entities.find(e =>
      e.cardId === "spell_review_arcane_missile" && e.location?.zone === "HAND")!.art!.particleHierarchyJson!),
  }},
};
