import type { UIMessage } from "ai";
import {
  reasoningKey,
  type ActivityTiming,
  type AuthoringMessageMetadata,
  type SavedPart,
} from "./authoring-chat-stream";
import type { AuthoringChatMessageRecord } from "../server/authoring/graphql-data-client";

type SavedMessage = Pick<AuthoringChatMessageRecord, "id" | "role" | "partsJson" | "status">;

function timing({ startedAt, finishedAt, progress }: ActivityTiming): ActivityTiming {
  return { ...(startedAt && { startedAt }), ...(finishedAt && { finishedAt }), ...(progress && { progress }) };
}

export function restoreAuthoringMessages(rows: SavedMessage[]): UIMessage<AuthoringMessageMetadata>[] {
  const messages: UIMessage<AuthoringMessageMetadata>[] = [];
  for (const row of rows) {
    const parts: UIMessage["parts"] = [];
    const activity: Record<string, ActivityTiming> = {};
    let reasoningCount = 0;
    let outcome: AuthoringMessageMetadata["outcome"];
    for (const saved of row.partsJson) {
      if (!saved || typeof saved !== "object" || !("type" in saved)) continue;
      const part = saved as SavedPart;
      if ((part.type === "tool-result" || part.type === "tool-error") && typeof part.toolName === "string" && typeof part.toolCallId === "string") {
        const { toolName, toolCallId } = part;
        const call = { type: "dynamic-tool" as const, toolName, toolCallId, input: part.input ?? {} };
        activity[toolCallId] = timing(part);
        if (part.type === "tool-error") {
          parts.push({ ...call, state: "output-error", errorText: part.errorText });
          continue;
        }
        // assistant-ui may group adjacent assistant turns into one bubble. Bind each game tool to its own saved row.
        const output = toolName === "manage_game_session" && part.output && typeof part.output === "object"
          && !Array.isArray(part.output) ? { ...part.output, sourceMessageId: row.id } : part.output;
        parts.push({ ...call, state: "output-available", output });
      } else if (part.type === "reasoning") {
        activity[reasoningKey(reasoningCount++)] = timing(part);
        parts.push({ type: "reasoning", text: part.text, state: "done" });
      } else if (part.type === "outcome") {
        outcome = part.outcome;
      } else {
        parts.push(saved as UIMessage["parts"][number]);
      }
    }
    if (!parts.length && !outcome && row.role === "assistant" && row.status === "ERROR") {
      outcome = "interrupted";
    }
    const timed = Object.values(activity).some(entry => entry.startedAt);
    const metadata = { ...(timed && { activity }), ...(outcome && { outcome }) };
      if (parts.length || outcome) {
      messages.push({ id: row.id, role: row.role, parts, ...(Object.keys(metadata).length && { metadata }) });
    }
  }
  return messages;
}
