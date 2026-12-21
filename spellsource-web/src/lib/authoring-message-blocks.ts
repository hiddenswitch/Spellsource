import type { ThreadAssistantMessagePart } from "@assistant-ui/react";
import { toolActivity } from "./authoring-activity";
import type { ArtworkReplyItem } from "../components/authoring/ArtworkReply";
import { extractBatchableArtReplyItems } from "../components/authoring/AuthoringMultimediaCard";

export type AssistantRenderBlock =
  | { type: "thinking"; indices: number[]; key: string }
  | { type: "art-batch"; items: ArtworkReplyItem[]; toolCallIds: string[]; key: string }
  | { type: "part"; index: number; part: ThreadAssistantMessagePart; key: string };

function isBespritedToolPart(part: Extract<ThreadAssistantMessagePart, { type: "tool-call" }>): boolean {
  if (part.toolName === "edit_aseprite_asset" && !part.isError) return true;
  const res = part.result as Record<string, unknown> | undefined;
  const kind = (res?.structured as Record<string, unknown> | undefined)?.kind ?? res?.kind;
  return !part.isError && (kind === "data-bespritedWidget" || kind === "data-bespritedMcp");
}

function isRunningArtToolPart(part: Extract<ThreadAssistantMessagePart, { type: "tool-call" }>): boolean {
  return (
    part.result === undefined &&
    !part.isError &&
    ["generate_card_art_variations", "generate_card_set_art", "run_comfy_workflow"].includes(part.toolName) &&
    !toolActivity(part.toolName, part.args as Record<string, unknown> | undefined)
  );
}

/**
 * Groups an assistant message's raw parts into clean display blocks:
 * - Collapses all `reasoning` and behind-the-scenes `toolActivity` steps within a
 *   non-text segment into ONE `ThinkingSteps` expander instead of repeating noisy
 *   "Thought for 1s" / "Worked for 2s" lines between image batches or Besprited steps.
 * - Batches multiple artwork generation calls (e.g. A1..A3 + B1..B2, or D1 + C1)
 *   within the same segment into ONE `ArtworkResults` grid with every reference badge preserved.
 * - Keeps text, follow-ups, errors, cards, matches, and Besprited widgets cleanly ordered.
 */
export function groupAssistantRenderBlocks(
  content: readonly ThreadAssistantMessagePart[]
): AssistantRenderBlock[] {
  const blocks: AssistantRenderBlock[] = [];

  let thinkingIndices: number[] = [];
  let artItems: ArtworkReplyItem[] = [];
  let artToolCallIds: string[] = [];
  let bespritedParts: Array<{ index: number; part: ThreadAssistantMessagePart; key: string }> = [];
  let runningArtParts: Array<{ index: number; part: ThreadAssistantMessagePart; key: string }> = [];

  const flushSegment = () => {
    if (thinkingIndices.length > 0) {
      blocks.push({
        type: "thinking",
        indices: thinkingIndices,
        key: `thinking-${thinkingIndices[0]}`,
      });
      thinkingIndices = [];
    }
    if (artItems.length > 0) {
      // If all items across the combined batch share one cardKey, keep crisp badge titles;
      // if multiple distinct cards exist across calls, preserve card disambiguation.
      blocks.push({
        type: "art-batch",
        items: artItems,
        toolCallIds: artToolCallIds,
        key: `art-batch-${artToolCallIds[0]}`,
      });
      artItems = [];
      artToolCallIds = [];
    }
    for (const bp of bespritedParts) {
      blocks.push({ type: "part", ...bp });
    }
    bespritedParts = [];
    for (const rp of runningArtParts) {
      blocks.push({ type: "part", ...rp });
    }
    runningArtParts = [];
  };

  for (let i = 0; i < content.length; i++) {
    const part = content[i];
    if (!part) continue;

    if (part.type === "reasoning") {
      thinkingIndices.push(i);
      continue;
    }

    if (part.type === "tool-call") {
      const args = part.args as Record<string, unknown> | undefined;
      if (toolActivity(part.toolName, args)) {
        thinkingIndices.push(i);
        continue;
      }

      const batchedArt = !part.isError
        ? extractBatchableArtReplyItems(part.toolName, args, part.result)
        : null;
      if (batchedArt && batchedArt.length > 0) {
        artItems.push(...batchedArt);
        artToolCallIds.push(part.toolCallId);
        continue;
      }

      if (isRunningArtToolPart(part)) {
        runningArtParts.push({ index: i, part, key: `tool-${part.toolCallId}` });
        continue;
      }

      if (isBespritedToolPart(part)) {
        bespritedParts.push({ index: i, part, key: `tool-${part.toolCallId}` });
        continue;
      }

      // Non-art, non-Besprited visible tool reply (or tool error): flush accumulated segment first
      flushSegment();
      blocks.push({ type: "part", index: i, part, key: `tool-${part.toolCallId}` });
      continue;
    }

    // Text, follow-up, or other visible part separates segments cleanly
    flushSegment();
    blocks.push({ type: "part", index: i, part, key: `part-${i}-${part.type}` });
  }

  flushSegment();
  return blocks;
}
