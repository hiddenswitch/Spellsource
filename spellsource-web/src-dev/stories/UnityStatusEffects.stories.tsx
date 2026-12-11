import React from "react";
import type {Meta, StoryObj} from "@storybook/nextjs-vite";
import {NativeViewport} from "./NativeViewport";
import {nativeStoryMeta} from "./native-controls";
import hiddenAndFrozen from "./fixtures/hidden-shroud-3v3.json";

const meta = {title: "Unity/Status effects", ...nativeStoryMeta} satisfies Meta;
export default meta;

// Six actor states captured from a signed match, with neutral players and public sprite names.
// Each side contains a Hidden Floating Eye, a Hidden and Frozen Tank Demon, and a revealed Eye.
export const HiddenVeilAndFrozen: StoryObj<typeof meta> = {
  render: () => <NativeViewport message={hiddenAndFrozen}/>,
};
