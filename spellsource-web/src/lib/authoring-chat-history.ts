import type { UIMessage } from "ai";
import type { AuthoringStreamEventRecord } from "./authoring-types";
import type { AuthoringChatMessageRecord } from "../server/authoring/graphql-data-client";

type SavedMessage = Pick<AuthoringChatMessageRecord, "id" | "role" | "partsJson" | "status">;

export function restoreAuthoringMessages(rows: SavedMessage[], events: Pick<AuthoringStreamEventRecord, "messageId" | "chunkJson">[]): UIMessage[] {
  const deltas = new Map<string, string[]>();
  for (const {messageId, chunkJson} of events) {
    const text = chunkJson.text ?? chunkJson.textDelta;
    if (chunkJson.type !== "text-delta" || typeof text !== "string") continue;
    if (!deltas.has(messageId)) deltas.set(messageId, []);
    deltas.get(messageId)!.push(text);
  }
  const messages: UIMessage[] = [];
  for (const row of rows) {
    const parts: UIMessage["parts"] = [];
    for (const saved of row.partsJson) {
      if (!saved || typeof saved !== "object" || !("type" in saved)) continue;
      const part = saved as Record<string, unknown>;
      if (part.type === "tool-result" && typeof part.toolName === "string" && typeof part.toolCallId === "string") {
        // assistant-ui may group adjacent assistant turns into one bubble. Bind each game tool to its own saved row.
        const output = part.toolName === "manage_game_session" && part.output && typeof part.output === "object"
          && !Array.isArray(part.output) ? {...part.output, sourceMessageId: row.id} : part.output;
        parts.push({type: "dynamic-tool", toolName: part.toolName, toolCallId: part.toolCallId,
          state: "output-available", input: part.input ?? {}, output});
      } else {
        parts.push(saved as UIMessage["parts"][number]);
      }
    }
    if (!parts.length && deltas.has(row.id)) parts.push({type: "text", text: deltas.get(row.id)!.join("")});
    if (parts.length) messages.push({id: row.id, role: row.role, parts});
  }
  return messages;
}
