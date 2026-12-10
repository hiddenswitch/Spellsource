import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import React, { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import CardScriptEditor from "../../src/components/authoring/CardScriptEditor";
import { SideBySideCardDiff } from "../../src/components/authoring/CodeMirrorEditor";
import ParticleTimelineEditor, { buildPresetParticleHierarchy } from "../../src/components/authoring/ParticleTimelineEditor";
import RogueEncounterBuilder, { createBossHeroCardEntry } from "../../src/components/authoring/RogueEncounterBuilder";
import SnapshotPlayLink from "../../src/components/authoring/SnapshotPlayLink";
import SpreadsheetBulkEditor from "../../src/components/authoring/SpreadsheetBulkEditor";
import StyleSheetBatchPanel from "../../src/components/authoring/StyleSheetBatchPanel";
import studio from "../../src/components/authoring/Studio.module.css";
import { art, entries } from "./story-fixtures";
import type { ArtVariationBadgeEntry, AuthoringRevision, CardsMap } from "../../src/lib/authoring-types";

const projectId = "storybook-archivist";
const revisionId = "storybook-draft-1";
const createdAt = "2026-12-01T12:00:00Z";
const cards: CardsMap = {
  spell_index_spark: entries.spell_index_spark,
  minion_beruel: entries.minion_beruel,
  weapon_spirit_saber: entries.weapon_spirit_saber,
};
const spark = cards.spell_index_spark;
const gallery: ArtVariationBadgeEntry[] = [{
  badge: "A1", sha256: "a".repeat(64), artUrl: art,
  prompt: "Beruel portrait reference", modelUri: "fixture", seed: 1, createdAt,
}];

const meta = {
  title: "Workshop/Advanced editors",
  parameters: { layout: "fullscreen" },
  decorators: [(Story) => <main className={studio.workspace} style={{ position: "relative", minHeight: "100vh", padding: 16 }}>
    <section className={studio.widget}><Story /></section>
  </main>],
  beforeEach: () => {
    const originalFetch = window.fetch;
    let revisionNumber = 1;
    window.fetch = async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      if (request.method === "GET" || request.method === "HEAD") return originalFetch.call(window, input, init);
      if (path === "/api/authoring/projects") {
        const body = await request.json();
        if (body.operation === "set_snapshot_play_link") {
          return Response.json({ token: body.enabled ? "storybook-play-only" : null });
        }
        if (body.operation === "commit_patch") {
          const revision: AuthoringRevision = {
            id: "storybook-draft-" + ++revisionNumber, projectId, parentRevisionId: body.expectedBaseRevisionId,
            revisionNumber, authorSub: "storybook", source: "USER_EDIT", summary: body.summary,
            cardsMap: body.proposedCardsMap, testsMap: {}, validationStatus: "PENDING", createdAt,
          };
          return Response.json({ revision });
        }
      }
      if (path === "/api/authoring/art") return Response.json({ sha256: "b".repeat(64) });
      return Response.json({ error: "This Storybook fixture has no authoring backend." }, { status: 503 });
    };
    return () => { window.fetch = originalFetch; };
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function SpreadsheetFixture() {
  const [content, setContent] = useState(cards);
  const [revision, setRevision] = useState(revisionId);
  return <SpreadsheetBulkEditor projectId={projectId} baseRevisionId={revision} cardsMap={content}
    gallery={gallery} onRevisionCommitted={next => { setContent(next.cardsMap); setRevision(next.id); }} />;
}
export const Spreadsheet: Story = { render: () => <SpreadsheetFixture /> };

export const CardCode: Story = {
  render: () => <CardScriptEditor projectId={projectId} cardKey={spark.cardKey} entry={spark}
    revisionId={revisionId} onSaved={async () => {}} />,
};

export const RevisionDiff: Story = {
  render: () => <SideBySideCardDiff beforeJson={spark.cardDesc} afterJson={{ ...spark.cardDesc, baseManaCost: 3 }}
    beforeLabel="Published" afterLabel="Draft" />,
};

function FrostTimeline() {
  const [value, setValue] = useState(() => JSON.stringify(buildPresetParticleHierarchy("frost_lance"), null, 2));
  return <ParticleTimelineEditor value={value} onChange={setValue} onSaveToCard={setValue}
    onScrubInWebGL={fn()} />;
}
export const LegacyParticleTimeline: Story = { name: "Legacy · Particle timeline", render: () => <FrostTimeline /> };

const boss = createBossHeroCardEntry({ name: "The Archivist", hp: 30, armor: 4, heroClass: "BLUE" });
export const LegacyEncounters: Story = {
  name: "Legacy · Rogue encounters",
  render: () => <RogueEncounterBuilder projectId={projectId} headRevisionId={revisionId}
    cardsMap={{ ...cards, [boss.cardKey]: boss }}
    encounterSpec={{ bossHeroCardKey: boss.cardKey, bossDeckCardIds: [spark.cardKey], encounterLevel: 2, seed: 42 }}
    onCommitEncounter={fn(async () => {})} onLaunchSeededEncounter={fn()} />,
};

export const LegacyStyleSheet: Story = {
  name: "Legacy · Style sheet and palette",
  render: () => <StyleSheetBatchPanel projectId={projectId} gallery={gallery} cardsMap={cards}
    onLockStyleConfig={fn()} onBatchGenerateSetArt={fn()} />,
};

export const ShareSnapshot: Story = {
  render: () => <SnapshotPlayLink snapshotId="storybook-frozen-game" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Share playtest" }));
    await expect(await canvas.findByRole("textbox", { name: "Play-only link" })).toHaveValue(
      new URL("/playtest/storybook-play-only", window.location.origin).href
    );
    await userEvent.click(canvas.getByRole("button", { name: "Revoke link" }));
    await expect(await canvas.findByText("Revoked")).toBeVisible();
  },
};
