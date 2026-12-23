/// <reference types="vite/client" />
import React from "react";
import type {Meta, StoryObj} from "@storybook/nextjs-vite";
import MatchReply, {MatchPlayerProvider, type MatchSetup} from "../../src/components/authoring/MatchReply";
import studio from "../../src/components/authoring/Studio.module.css";
import {BespritedFrame} from "../../src/components/authoring/BespritedArtwork";
import frozenArtworkUrl from "../../skills/author-particle-effects/assets/status_frozen_ice.aseprite?url";
import tenCardHand from "./fixtures/04_empty_10cards_open_or_hover.json";
import {fullBoard} from "./full-board";
import combat from "./fixtures/06_board_3v3_combat.json";

const meta = {
  title: "Workshop/Players",
  parameters: {layout: "fullscreen"},
  decorators: [(Story, context) => context.parameters.fullThread ? <Story /> : <div style={{width: "100%", maxWidth: 734, margin: "0 auto", padding: "1rem 0"}}><Story /></div>],
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const practice = {kind: "shared-card", projectId: null, cardKey: "minion_beruel"} satisfies MatchSetup;
const handStudy = {kind: "shared-card", projectId: null, cardKey: "spell_index_spark"} satisfies MatchSetup;

function replayFor(setup: MatchSetup) {
  if (setup.kind === "shared-card" && setup.cardKey === practice.cardKey) return combat;
  if (setup.kind === "shared-card" && setup.cardKey === handStudy.cardKey) return tenCardHand;
  throw new Error("This setup has no recorded match.");
}

export const MatchSetupReply: Story = {
  render: () => <div className={studio.thread}><MatchPlayerProvider scope="storybook-battlefield" resolveReplay={replayFor}>
    <MatchReply replyId="storybook-practice" setup={practice} label="Play against Beruel’s deck" />
  </MatchPlayerProvider></div>,
};

export const ResponsivePlaytest: Story = {
  parameters: {fullThread: true},
  render: () => <div className={studio.workspace} style={{flexDirection: "row"}}>
    <div className={studio.thread}>
      <div className={studio.viewport} data-workshop-viewport>
        <div className={studio.assistantMessage}>
          <p data-reading-column>Playtest the current draft.</p>
          <MatchPlayerProvider scope="storybook-resize" resolveReplay={replayFor}>
            <MatchReply replyId="responsive" setup={practice} label="Play test match" />
          </MatchPlayerProvider>
        </div>
      </div>
    </div>
    <aside style={{width:"min(30vw, 360px)", background:"#252525"}}>Artifacts</aside>
  </div>,
};

export const TwoPreparedMatches: Story = {
  render: () => <MatchPlayerProvider scope="storybook-two-matches" resolveReplay={replayFor}>
    <div style={{display: "grid", gap: "1rem"}}>
      <MatchReply replyId="storybook-board" setup={practice} label="Play against Beruel’s deck" />
      <MatchReply replyId="storybook-hand" setup={handStudy} label="Start with ten cards in hand" />
    </div>
  </MatchPlayerProvider>,
};

export const PlayFullBoard: Story = {
  render: () => <div className={studio.thread}>
    <MatchPlayerProvider scope="storybook-full-board" resolveReplay={() => fullBoard(7)}>
      <MatchReply replyId="storybook-full-board" setup={{kind:"shared-card",projectId:null,cardKey:"spell_lunstone"}}
        label="Play with seven cards and a full board" />
    </MatchPlayerProvider>
  </div>,
};

const reference = {project: "storybook-battlefield-studies", asset: "frozen-ice-study", card:"status_frozen_ice"};
export const BespritedLayeredArtwork: Story = {
  loaders: [async () => {
    const saved = await fetch("/api/authoring/layered-art?" + new URLSearchParams(reference));
    const source = saved.status === 204 ? await fetch(frozenArtworkUrl) : saved;
    if (!source.ok) throw new Error("The layered Frozen artwork could not be loaded.");
    return {artwork: await source.arrayBuffer()};
  }],
  render: (_, {loaded}) => <BespritedFrame reference={reference} initial={loaded.artwork as ArrayBuffer} />,
};
