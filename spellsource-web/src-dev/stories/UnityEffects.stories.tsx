/// <reference types="vite/client" />
import React from "react";
import type {Meta, StoryObj} from "@storybook/nextjs-vite";
import {buildPresetParticleHierarchy} from "../../src/components/authoring/ParticleTimelineEditor";
import {buildUnityInlineSpriteSheetMetadata, packFramesToSpriteSheetRgba, readAsepriteDocument} from "../../src/lib/aseprite-codec";
import frostSource from "../../skills/author-particle-effects/assets/spell_frost_nova.aseprite?url";
import arcaneSource from "../../skills/author-particle-effects/assets/spell_arcane_missile.aseprite?url";
import {nativeStoryMeta} from "./native-controls";
import {NativeViewport} from "./NativeViewport";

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
export const FrostNova = effectStory("spell_frost_nova", frostSource, "frost_lance");
export const ArcaneMissile = effectStory("spell_arcane_missile", arcaneSource, "arcane_volley");
