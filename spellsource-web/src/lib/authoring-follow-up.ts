import type {UIMessage} from "ai";

export interface FollowUp {
  id: string;
  mode: "steer" | "queue";
  text: string;
  authorSub?: string;
  authorDisplayName?: string;
}

export function isFollowUp(value: unknown): value is FollowUp {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<FollowUp>;
  return typeof item.id === "string" && typeof item.text === "string" && (item.mode === "steer" || item.mode === "queue");
}

export function userMessage(item: FollowUp): UIMessage {
  return {id: item.id, role: "user", parts: [{type: "text", text: item.text}]};
}

/** A resumable response is a single row. Recover the user's turns before converting to model input. */
export function expandFollowUps(messages: UIMessage[], initiatorSub?: string): UIMessage[] {
  return messages.flatMap(message => {
    if (message.role !== "assistant") return [message];
    const result: UIMessage[] = [];
    let parts: UIMessage["parts"] = [];
    for (const part of message.parts) {
      if (part.type === "data-followUp" && isFollowUp(part.data)) {
        if (parts.length) result.push({...message, parts});
        parts = [];
        const item = part.data;
        const fromCollaborator = initiatorSub && item.authorSub && item.authorSub !== initiatorSub;
        result.push(userMessage(fromCollaborator ? {
          ...item, text:`[Steer from ${item.authorDisplayName?.trim() || item.authorSub}]: ${item.text}`,
        } : item));
      } else parts.push(part);
    }
    if (parts.length) result.push({...message, parts});
    return result;
  });
}
