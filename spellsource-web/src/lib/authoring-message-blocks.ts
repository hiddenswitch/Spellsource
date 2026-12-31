import type { ThreadAssistantMessagePart } from "@assistant-ui/react";
import { toolActivity } from "./authoring-activity";
import { isBattlefieldStudy } from "./battlefield-study";
import type { ArtworkReplyItem } from "../components/authoring/ArtworkReply";
import { extractBatchableArtReplyItems } from "../components/authoring/AuthoringMultimediaCard";

export type AssistantRenderBlock =
  | { type: "thinking"; indices: number[]; key: string }
  | { type: "art-batch"; items: ArtworkReplyItem[]; toolCallIds: string[]; key: string }
  | { type: "part"; index: number; part: ThreadAssistantMessagePart; key: string };

function vfxPreviewKey(part: Extract<ThreadAssistantMessagePart, { type: "tool-call" }>): string | null {
  if (part.toolName !== "build_spell_vfx" || part.isError) return null;
  const res = part.result as Record<string, unknown> | undefined;
  const structured = (res?.structured as Record<string, unknown> | undefined) ?? res;
  if (structured?.kind !== "data-vfxPreview") {
    if (structured?.kind !== "data-effectProposal" && structured?.kind !== "data-webglCommand") return null;
    const preview = structured.vfxPreview as Record<string, unknown> | undefined;
    // A proposal with only an approval action still needs the last successful render.
    if (!preview?.animatedUrl && !preview?.filmstripUrl) return null;
  }
  const args = part.args as Record<string, unknown> | undefined;
  const key =
    (typeof structured.cardKey === "string" && structured.cardKey.trim()) ||
    (typeof args?.cardKey === "string" && args.cardKey.trim()) ||
    "";
  // The server resolves a turn into a canonical position. Keep deliberate alternate
  // casts (e.g. hand space vs overflow), even when they share the same artwork.
  const study = structured.battlefieldStudy;
  return JSON.stringify([key, isBattlefieldStudy(study) ? study : null]);
}

function isNonVisualToolResult(part: Extract<ThreadAssistantMessagePart, { type: "tool-call" }>): boolean {
  const res = part.result as Record<string, unknown> | undefined;
  const kind = (res?.structured as Record<string, unknown> | undefined)?.kind ?? res?.kind;
  return kind === "data-artworkConfirmation" || (kind === "data-effectProposal" && !vfxPreviewKey(part));
}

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

function isInvisiblePart(part: ThreadAssistantMessagePart): boolean {
  if (part.type === "text") {
    return !part.text || !part.text.trim();
  }
  if (part.type === "data") {
    return part.name !== "followUp" && part.name !== "compaction";
  }
  return false;
}

function hasSubstantivePartAfter(
  content: readonly ThreadAssistantMessagePart[],
  index: number
): boolean {
  for (let j = index + 1; j < content.length; j++) {
    const next = content[j];
    if (!next) continue;
    if (next.type === "reasoning" && !next.text?.trim()) continue;
    if (isInvisiblePart(next)) continue;
    return true;
  }
  return false;
}

function isSingleBridgeableInterrupt(block: AssistantRenderBlock): boolean {
  if (block.type === "art-batch") return true;
  if (block.type !== "part") return false;
  // Never reorder real prose text or user follow-ups across thinking blocks.
  return block.part.type === "tool-call";
}

function coalesceThinkingBlocks(input: AssistantRenderBlock[]): AssistantRenderBlock[] {
  let blocks = input.slice();
  let changed = true;
  while (changed) {
    changed = false;
    const next: AssistantRenderBlock[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const cur = blocks[i];
      // 1. Merge directly adjacent thinking blocks into one expander.
      if (cur.type === "thinking" && next.length > 0 && next[next.length - 1].type === "thinking") {
        const prev = next[next.length - 1] as Extract<AssistantRenderBlock, { type: "thinking" }>;
        next[next.length - 1] = {
          type: "thinking",
          indices: [...prev.indices, ...cur.indices],
          key: prev.key,
        };
        changed = true;
        continue;
      }

      // 2. When a single non-text tool/artifact block sits between two thinking blocks
      // (`thinking -> [single item] -> thinking`), collapse the two thinking blocks together
      // above the item so the user sees one unified thinking toggle instead of two fragments.
      if (
        cur.type === "thinking" &&
        i + 2 < blocks.length &&
        isSingleBridgeableInterrupt(blocks[i + 1]) &&
        blocks[i + 2].type === "thinking"
      ) {
        const after = blocks[i + 2] as Extract<AssistantRenderBlock, { type: "thinking" }>;
        next.push({
          type: "thinking",
          indices: [...cur.indices, ...after.indices],
          key: cur.key,
        });
        next.push(blocks[i + 1]);
        i += 2;
        changed = true;
        continue;
      }

      next.push(cur);
    }
    blocks = next;
  }
  return blocks;
}

/**
 * Groups an assistant message's raw parts into clean display blocks:
 * - Collapses all `reasoning`, behind-the-scenes `toolActivity` steps, and recovered
 *   intermediate tool errors into ONE `ThinkingSteps` expander instead of repeating noisy
 *   "Thought for 1s" / "Worked for 2s" lines between image batches or Besprited steps.
 * - Merges adjacent thinking blocks and gracefully collapses thinking blocks separated by
 *   a single non-text artifact/tool item into one unified expander.
 * - Batches multiple artwork generation calls (e.g. A1..A3 + B1..B2, or D1 + C1)
 *   within the same segment into ONE `ArtworkResults` grid with every reference badge preserved.
 * - Keeps text, follow-ups, terminal errors, cards, matches, and Besprited widgets cleanly ordered.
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

  const lastVfxPreview = new Map<string, number>();
  for (let i = 0; i < content.length; i++) {
    const part = content[i];
    if (part && part.type === "tool-call") {
      const key = vfxPreviewKey(part);
      if (key) lastVfxPreview.set(key, i);
    }
  }

  for (let i = 0; i < content.length; i++) {
    const part = content[i];
    if (!part || isInvisiblePart(part)) continue;

    if (part.type === "reasoning") {
      thinkingIndices.push(i);
      continue;
    }

    if (part.type === "tool-call") {
      const args = part.args as Record<string, unknown> | undefined;
      if (toolActivity(part.toolName, args) || isNonVisualToolResult(part)) {
        thinkingIndices.push(i);
        continue;
      }

      // Hide superseded iterations of the same card in the same position.
      const previewKey = vfxPreviewKey(part);
      if (previewKey && lastVfxPreview.get(previewKey) !== i) {
        thinkingIndices.push(i);
        continue;
      }

      // A recovered intermediate tool error (followed by more assistant steps) belongs inside
      // the collapsed ThinkingSteps accordion rather than shattering it into separate blocks.
      if (part.isError && hasSubstantivePartAfter(content, i)) {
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

      // Non-art, non-Besprited visible tool reply (or terminal tool error): flush accumulated segment first
      flushSegment();
      blocks.push({ type: "part", index: i, part, key: `tool-${part.toolCallId}` });
      continue;
    }

    // Text, follow-up, or other visible part separates segments cleanly
    flushSegment();
    blocks.push({ type: "part", index: i, part, key: `part-${i}-${part.type}` });
  }

  flushSegment();
  return coalesceThinkingBlocks(blocks);
}
