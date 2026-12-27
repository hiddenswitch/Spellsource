import {isFollowUp, type FollowUp} from "./authoring-follow-up";
import type { UIMessageChunk } from "ai";

export type ArtStage = "waiting" | "loading" | "drawing" | "finishing" | "saving";

/** How far a picture has got, and which picture of several it is. Steps are counted only while drawing. */
export interface ArtProgress {
  stage?: ArtStage;
  step?: number;
  steps?: number;
  done?: number;
  total?: number;
  promptId?: string;
}

/** When a thought or tool call ran, in epoch milliseconds, and how far a long tool has progressed. */
export interface ActivityTiming {
  startedAt?: number;
  finishedAt?: number;
  progress?: ArtProgress;
}

export type ChatOutcome = "stopped" | "failed" | "interrupted";

export interface CompactionProgress {
  id: string;
  status: "running" | "done" | "failed";
  compactedMessages?: number;
  beforeTokens?: number;
  afterTokens?: number;
}

export function isCompactionProgress(value: unknown): value is CompactionProgress {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.id === "string" &&
    (rec.status === "running" || rec.status === "done" || rec.status === "failed")
  );
}

/** Metadata shared by a live response and the same response reopened later. */
export interface AuthoringMessageMetadata {
  activity?: Record<string, ActivityTiming>;
  outcome?: ChatOutcome;
}

export type SavedPart =
  | { type: "data-followUp"; data: FollowUp }
  | { type: "data-compaction"; id?: string; data: CompactionProgress }
  | { type: "text"; text: string }
  | ({ type: "reasoning"; text: string } & ActivityTiming)
  | ({ type: "tool-result"; toolName: string; toolCallId: string; input: unknown; output: unknown } & ActivityTiming)
  | ({ type: "tool-error"; toolName: string; toolCallId: string; input: unknown; errorText: string } & ActivityTiming)
  | { type: "outcome"; outcome: ChatOutcome };

/** Reasoning parts have no ID in a message, so their position among the reasoning parts names them. */
export const reasoningKey = (index: number) => "reasoning-" + index;

export function savedPartsFromChunks(chunks: UIMessageChunk[]): SavedPart[] {
  const parts: SavedPart[] = [];
  const text = new Map<string, { text: string }>();
  const reasoning = new Map<string, { text: string }>();
  const reasoningParts: ActivityTiming[] = [];
  const tools = new Map<string, number>();
  const activity: Record<string, ActivityTiming> = {};
  let outcome: ChatOutcome | undefined;

  function settle(toolCallId: string, next: (call: { toolName: string; input: unknown }) => SavedPart) {
    const index = tools.get(toolCallId);
    if (index === undefined) return;
    const { toolName, input } = parts[index] as Extract<SavedPart, { toolCallId: string }>;
    parts[index] = next({ toolName, input });
  }

  for (const chunk of chunks) {
    switch (chunk.type) {
      case "data-followUp":
        if (isFollowUp(chunk.data)) parts.push({type: "data-followUp", data: chunk.data});
        break;
      case "data-compaction":
        if (isCompactionProgress(chunk.data)) {
          const progress = chunk.data;
          const existingIdx = parts.findIndex(
            (p) => p.type === "data-compaction" && p.data.id === progress.id
          );
          const nextPart: SavedPart = {
            type: "data-compaction",
            id: progress.id,
            data: progress,
          };
          if (existingIdx >= 0) parts[existingIdx] = nextPart;
          else parts.push(nextPart);
        }
        break;
      case "text-start": {
        const part = { type: "text" as const, text: "" };
        text.set(chunk.id, part);
        parts.push(part);
        break;
      }
      case "reasoning-start": {
        const part: { type: "reasoning"; text: string } & ActivityTiming = { type: "reasoning", text: "" };
        reasoning.set(chunk.id, part);
        reasoningParts.push(part);
        parts.push(part);
        break;
      }
      case "text-delta": {
        const part = text.get(chunk.id);
        if (part) part.text += chunk.delta;
        break;
      }
      case "reasoning-delta": {
        const part = reasoning.get(chunk.id);
        if (part) part.text += chunk.delta;
        break;
      }
      case "tool-input-start":
      case "tool-input-available":
      case "tool-input-error": {
        const { toolCallId, toolName } = chunk;
        const input = "input" in chunk ? chunk.input : {};
        // A call with no result was cut off. Its result or error replaces this entry.
        const part: SavedPart = { type: "tool-error", toolCallId, toolName, input,
          errorText: chunk.type === "tool-input-error" ? chunk.errorText : "Interrupted" };
        const index = tools.get(toolCallId);
        if (index === undefined) tools.set(toolCallId, parts.push(part) - 1);
        else parts[index] = part;
        break;
      }
      case "tool-output-available":
        settle(chunk.toolCallId, call => ({ type: "tool-result", ...call, toolCallId: chunk.toolCallId, output: chunk.output }));
        break;
      case "tool-output-error":
        settle(chunk.toolCallId, call => ({ type: "tool-error", ...call, toolCallId: chunk.toolCallId, errorText: chunk.errorText }));
        break;
      case "message-metadata": {
        const metadata = chunk.messageMetadata as AuthoringMessageMetadata;
        for (const [key, timing] of Object.entries(metadata.activity ?? {})) {
          const priorPromptId = activity[key]?.progress?.promptId;
          activity[key] = {
            ...activity[key],
            ...timing,
            ...(timing.progress
              ? { progress: { ...(priorPromptId ? { promptId: priorPromptId } : {}), ...timing.progress } }
              : {}),
          };
        }
        outcome = metadata.outcome ?? outcome;
        break;
      }
    }
  }
  reasoningParts.forEach((part, index) => Object.assign(part, activity[reasoningKey(index)]));
  for (const part of parts) if ("toolCallId" in part) Object.assign(part, activity[part.toolCallId]);
  const saved = parts.filter(part => !("text" in part) || part.text.trim());
  return outcome ? [...saved, { type: "outcome", outcome }] : saved;
}

/** Joins neighbouring deltas of one part, so a saved stream needs far fewer rows than tokens. */
export function coalesceChunks(chunks: UIMessageChunk[]): UIMessageChunk[] {
  const joined: UIMessageChunk[] = [];
  for (const chunk of chunks) {
    const last = joined.at(-1);
    if ((chunk.type === "text-delta" || chunk.type === "reasoning-delta") && last?.type === chunk.type && last.id === chunk.id) {
      joined[joined.length - 1] = { ...last, delta: last.delta + chunk.delta };
    } else if (chunk.type === "tool-input-delta" && last?.type === chunk.type && last.toolCallId === chunk.toolCallId) {
      joined[joined.length - 1] = { ...last, inputTextDelta: last.inputTextDelta + chunk.inputTextDelta };
    } else joined.push(chunk);
  }
  return joined;
}
