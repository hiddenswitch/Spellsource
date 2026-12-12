/// <reference types="vite/client" />
import React from "react";
import type {Meta, StoryObj} from "@storybook/nextjs-vite";
import {buildPresetParticleHierarchy} from "../../src/components/authoring/ParticleTimelineEditor";
import {buildUnityInlineSpriteSheetMetadata, packFramesToSpriteSheetRgba, readAsepriteDocument} from "../../src/lib/aseprite-codec";
import frostSource from "../../skills/author-particle-effects/assets/spell_frost_nova.aseprite?url";
import arcaneSource from "../../skills/author-particle-effects/assets/spell_arcane_missile.aseprite?url";
import {nativeStoryMeta} from "./native-controls";
import {NativeViewport} from "./NativeViewport";
import battlefield from "../../src/lib/approved-actor-cast-battlefield.json";

const meta = {title: "Unity/Effects", ...nativeStoryMeta} satisfies Meta;
export default meta;
function effectStory(name: string, source: string, preset: "frost_lance" | "arcane_volley"): StoryObj<typeof meta> {
  return {
    loaders: [async () => {
      const response = await fetch(source);
      if (!response.ok) throw new Error("Failed to load " + name);
      const doc = readAsepriteDocument(await response.arrayBuffer());
      const sheet = packFramesToSpriteSheetRgba(doc);
      const canvas = document.createElement("canvas");
      canvas.width = sheet.sheetWidth;
      canvas.height = sheet.sheetHeight;
      const graphics = canvas.getContext("2d")!;
      const pixels = graphics.createImageData(canvas.width, canvas.height);
      pixels.data.set(sheet.rgba);
      graphics.putImageData(pixels, 0, 0);
      const texture = buildUnityInlineSpriteSheetMetadata(doc, canvas.toDataURL().split(",")[1], name);
      return {hierarchy: JSON.stringify(buildPresetParticleHierarchy(preset, texture))};
    }],
    render: (_, {loaded}) => <NativeViewport hierarchy={loaded.hierarchy as string} />,
  };
}
export const FrostNovaIcon = effectStory("spell_frost_nova", frostSource, "frost_lance");
export const ArcaneMissileIcon = effectStory("spell_arcane_missile", arcaneSource, "arcane_volley");

// The game server returned these spell choices, target IDs and attached particle hierarchies
// for a six-size actor study. The gallery replays their native presentation without opening a seat.
function battlefieldCast(cardId: string) {
  const source = battlefield.gameState.entities.find(e => e.cardId === cardId && e.location?.zone === "HAND")!;
  const action = battlefield.actions.all.find(a => a.sourceId === source.id && a.actionType === "SPELL")!;
  const targets = action.targetKeyToActions.map(t => battlefield.gameState.entities.find(e => e.id === t.target)!);
  const allTargets = "Cycle legal targets";
  return {
    args: {target: allTargets},
    argTypes: {target: {name: "Cast target", control: "select", options: [allTargets, ...targets.map(e => e.name)]}},
    render: ({target}: {target?:string}) => <NativeViewport message={battlefield} cast={{
      source:source.id, target:targets.find(e => e.name===target)?.id
    }} />,
  };
}
export const ArcaneMissile = battlefieldCast("spell_review_arcane_missile");
export const FrostLance = battlefieldCast("spell_review_frost_lance");
