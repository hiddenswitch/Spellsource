import React from "react";
import type {Meta, StoryObj} from "@storybook/nextjs-vite";
import {nativeStoryMeta} from "./native-controls";
import {NativeViewport} from "./NativeViewport";
import hand from "./fixtures/04_empty_10cards_open_or_hover.json";
const meta = {title: "Unity/Hand", ...nativeStoryMeta} satisfies Meta;
export default meta;
export const TenCardsWithSpellsAndMinions: StoryObj<typeof meta> = {render: () => <NativeViewport message={hand} />};
