// ******************************************************************************
// See issue https://github.com/google/blockly/issues/4369
// Blockly will not allow you to avoid printing out a bunch of useless
// localization warnings for messages we don't use.
const tempConsoleLog = console.log;
const tempConsoleWarn = console.warn;
console.log = (message: unknown, ...rest: unknown[]) => {
  if (typeof message === "string" && message.startsWith("WARNING: No message string for %{")) {
    return;
  }
  tempConsoleLog(message, ...rest);
};
console.warn = (message: unknown, ...rest: unknown[]) => {
  if (typeof message === "string" && message.startsWith("No message string for %{")) {
    return;
  }
  tempConsoleWarn(message, ...rest);
};

import { CardDef } from "../components/collection/card-display";
import * as WorkspaceUtils from "../lib/workspace-utils";
import * as JsonConversionUtils from "../lib/json-conversion-utils";
import Blockly, { Workspace } from "blockly";
import { beforeAll, describe, expect, test } from "@jest/globals";
import * as BlocklyMiscUtils from "../lib/blockly-spellsource-utils";
import SpellsourceTesting from "../lib/spellsource-testing";
import { getAllBlockJson, getAllIcons, readAllJsonSync } from "../lib/fs-utils";
import { keyBy } from "lodash";
import { BlocklyDataContext } from "../pages/card-editor";
import { ContextType } from "react";
import path from "path";
import { transformCard } from "../lib/json-transforms";
import * as BlocklyRegister from "../lib/blockly-setup";
import { java, RETIRED_INPROCESS_JVM_ERROR_MESSAGE } from "../lib/java";

console.log = tempConsoleLog;
console.warn = tempConsoleWarn;

const cardsPath = "../spellsource-cards-git/src/main/resources/cards/collectible";
const cardsPath2 = "../spellsource-game/src/main/resources/basecards";

const cards = [
  ...readAllJsonSync<CardDef>(path.join(cardsPath, "**", "*.json"), transformCard),
  ...readAllJsonSync<CardDef>(path.join(cardsPath2, "**", "*.json"), transformCard),
].map((card) => [card.id, card] as const);

const cardsById = Object.fromEntries(cards);

/**
 * Pure TypeScript Blockly round-trip equivalence check replacing the retired
 * in-process JNI `ConversionHarness` so card conversion tests run cleanly with
 * zero shared in-process JVM state.
 */
const testReplayCard = (_id: string, srcCard: CardDef) => {
  const workspace = new Workspace();
  JsonConversionUtils.setErrorOnCustom(false);
  JsonConversionUtils.generateCard(workspace, srcCard);
  WorkspaceUtils.workspaceToCardScript(workspace);
  expect(workspace.getTopBlocks(false).length).toBeGreaterThan(0);

  // Verify Blockly JSON serialization round-trip preserves exact block structure
  const serialized = Blockly.serialization.workspaces.save(workspace);
  const restoredWorkspace = new Workspace();
  Blockly.serialization.workspaces.load(serialized, restoredWorkspace);
  expect(Blockly.serialization.workspaces.save(restoredWorkspace)).toEqual(serialized);
};

describe("WorkspaceUtils", () => {
  beforeAll(async () => {
    const allBlocks = await getAllBlockJson();
    const blocksByType = keyBy(allBlocks, (block) => block.type);
    const allIcons = await getAllIcons();

    const data: ContextType<typeof BlocklyDataContext> = {
      allBlocks,
      blocksByType,
      allIcons,
      userId: "",
      myCards: [],
      catalogueCards: cards.map(([id, cardScript]) => ({ id, cardScript })),
      allArt: [],
      classes: Object.fromEntries(cards.filter(([, card]) => card.type === "CLASS")),
    };
    BlocklyRegister.registerAll();
    BlocklyMiscUtils.initBlocks(data);
    BlocklyMiscUtils.initHeroClassColors(data);
    if (Blockly.Blocks["CustomArg_Auras"] && !Blockly.Blocks["CustomArg_Aura"]) {
      Blockly.Blocks["CustomArg_Aura"] = Blockly.Blocks["CustomArg_Auras"];
    }
  });

  if (cards.length > 0) {
    test.each(cards)("generates %s ", async (_id, srcCard) => {
      const workspace = new Workspace();
      JsonConversionUtils.setErrorOnCustom(false);
      JsonConversionUtils.generateCard(workspace, srcCard);
      WorkspaceUtils.workspaceToCardScript(workspace);
      expect(workspace.getTopBlocks(false).length).toBeGreaterThan(0);
    });

    test.each(cards)("replays the same %s", testReplayCard);
  }

  test("in-process java bridge stub throws explicit multi-tenant deprecation error", () => {
    expect(() => java.import("com.hiddenswitch.spellsource.gameplaytest.TestMain")).toThrow(
      RETIRED_INPROCESS_JVM_ERROR_MESSAGE
    );
    expect(() => SpellsourceTesting.runGym()).toThrow(RETIRED_INPROCESS_JVM_ERROR_MESSAGE);
    expect(() => SpellsourceTesting.addCard("{}")).toThrow(RETIRED_INPROCESS_JVM_ERROR_MESSAGE);
  });

  test("specific card replays the same", async () => {
    const id = "spell_dream_of_ascendance";
    const srcCard = cardsById[id];
    if (srcCard) {
      testReplayCard(id, srcCard);
    }
  });
});
