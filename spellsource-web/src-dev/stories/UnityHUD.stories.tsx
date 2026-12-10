import React from "react";
import type {Meta, StoryObj} from "@storybook/nextjs-vite";
import {nativeStoryMeta} from "./native-controls";
import {NativeViewport} from "./NativeViewport";
import combat from "./fixtures/06_board_3v3_combat.json";
import hand from "./fixtures/04_empty_10cards_open_or_hover.json";
const meta = {title: "Unity/HUD", ...nativeStoryMeta} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Menu: Story = {render: () => <NativeViewport message={combat} panel="menu" />};
export const EdgeCardTooltip: Story = {render: () => <NativeViewport message={hand} panel="edgeTooltip" />};
export const PowerHistory: Story = {render: () => <NativeViewport message={combat} panel="history" />};
const opposingUnits = combat.gameState.entities.filter(e => e.location.zone === "BATTLEFIELD" && e.owner !== combat.localPlayerId);
const buried = opposingUnits.slice(0,2).map((unit, index) => ({...unit, entityType: "CARD", id: 1000 + index,
  location: {...unit.location, zone: "GRAVEYARD", index}}));
const graveyard = {...combat, gameState: {...combat.gameState, entities: [...combat.gameState.entities, ...buried]}};
export const EnemyGraveyard: Story = {render: () => <NativeViewport message={graveyard} panel="graveyard" />};
