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

// Hover the outer minions to compare the same tooltip stack on either side of the inspector.
const inspection = {...combat, gameState: {...combat.gameState, entities: combat.gameState.entities.map(entity =>
  entity.location.zone === "BATTLEFIELD" ? {...entity, frozen: true, taunt: true, summoningSickness: false,
    description: "Quick Draw: Deal 1 damage to the enemy champion."} :
  entity.location.zone === "HERO_POWER" ? {...entity, description: "Stun an enemy minion."} : entity)}};
export const InspectorBothSides: Story = {render: () => <NativeViewport message={inspection} />};

// The rear wall must stay behind the adjacent foreground actor at index one.
const tallUnit = opposingUnits.find(unit => unit.location.index === 1)!;
const twoByTwo = {...combat, gameState: {...combat.gameState, entities: combat.gameState.entities
  .filter(entity => entity.location.zone !== "BATTLEFIELD" || entity.location.index < 2)
  .map(entity => entity.location.zone === "BATTLEFIELD"
    ? {...entity, ...(entity.owner === combat.localPlayerId && entity.location.index === 1
        ? {name: tallUnit.name, cardId: tallUnit.cardId, art: tallUnit.art} : {}),
      taunt: entity.owner !== combat.localPlayerId && entity.location.index === 1, frozen: false}
    : entity)}};
export const GuardDepth: Story = {render: () => <NativeViewport message={twoByTwo} />};

// Compare the Hidden contour on a small flying actor, a tall actor and asymmetric art.
const hidden = {...combat, gameState: {...combat.gameState, entities: combat.gameState.entities.map(entity =>
  entity.location.zone === "BATTLEFIELD"
    ? {...entity, stealth: true, frozen: false, taunt: false, summoningSickness: false}
    : entity)}};
export const HiddenSilhouettes: Story = {render: () => <NativeViewport message={hidden} />};

// Verify the protective rims share the actor's pivot even when the playable tile is outlined.
const protections = {...combat, gameState: {...combat.gameState, entities: combat.gameState.entities.map(entity =>
  entity.location.zone === "BATTLEFIELD"
    ? {...entity, divineShield: entity.location.index !== 1, deflect: entity.location.index !== 0,
      stealth: entity.location.index === 2, frozen: false, taunt: false}
    : entity)}};
export const ProtectiveOutlines: Story = {render: () => <NativeViewport message={protections} />};

// Keep the tall Dreadnaught illustration to exercise artwork overflow alongside a status banner.
const webbed = {...inspection, gameState: {...inspection.gameState, entities: [
  ...inspection.gameState.entities.map(e => e.id === 65 ? {...e, name: "Cheating Wrangler",
    cardId: "minion_cheating_wrangler", heroClass: "COPPER", frozen: false, taunt: false} : e),
  {id: 876, entityType: "ENCHANTMENT", enchantmentType: "Enchantment", owner: 1, host: 65,
    cardId: "spell_webbed_blindside", name: "Webbed Blindside", uncensored: true,
    description: "Cannot attack.", location: {player: 1, zone: "ENCHANTMENT", index: 0}},
]}};
export const WebbedInspector: Story = {render: () => <NativeViewport message={webbed} />};
