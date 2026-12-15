import type { ResumableClientStorage } from "@assistant-ui/react-ai-sdk";
import { sanitizeWorkshopErrorText } from "./authoring-error-display";

/** Remembers the response this conversation is attached to. The server names it, so every tab can attach. */
export function activeResponseStorage(initial?: string): ResumableClientStorage {
  let active = initial ?? null;
  const listeners = new Set<() => void>();
  const set = (next: string | null) => {
    active = next;
    for (const listener of listeners) listener();
  };
  return {
    getStreamId: () => active,
    setStreamId: id => set(id),
    clear: () => set(null),
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const chatStreamUrl = (threadId: string, messageId?: string) =>
  "/api/authoring/chat-stream?" + new URLSearchParams({ threadId, ...(messageId && { messageId }) });

/** A message sent a moment ago may not have reached the server, so a missing response is retried briefly. */
export async function stopResponse(threadId: string, attempts = 10): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const response = await fetch(chatStreamUrl(threadId), { method: "DELETE" });
    if (response.ok) return true;
    if (response.status !== 404) return false;
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  return false;
}

/** API errors arrive as the JSON body in the error's message. */
export function chatErrorMessage(error: Error): string {
  try {
    const body = JSON.parse(error.message) as { error?: unknown };
    if (typeof body.error === "string") return sanitizeWorkshopErrorText(body.error);
  } catch { /* Not an API error. */ }
  return "Could not send the message. Try again.";
}
