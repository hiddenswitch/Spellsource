import type { ResumableClientStorage } from "@assistant-ui/react-ai-sdk";
import { sanitizeWorkshopErrorText } from "./authoring-error-display";
import { executeAuthoringGraphQL } from "./authoring-graphql-client";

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
export async function stopResponse(
  threadId: string,
  accessToken?: string,
  attempts = 10
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const data = await executeAuthoringGraphQL<{ stopAuthoringChatRun: boolean }>(
        `mutation StopAuthoringChatRun($threadId: ID!) { stopAuthoringChatRun(threadId: $threadId) }`,
        { threadId },
        { accessToken }
      );
      if (data.stopAuthoringChatRun) return true;
    } catch {
      return false;
    }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  return false;
}

/** API errors arrive either as a JSON body or as a direct GraphQL error message. */
export function chatErrorMessage(error: Error): string {
  try {
    const body = JSON.parse(error.message) as { error?: unknown };
    if (typeof body.error === "string") return sanitizeWorkshopErrorText(body.error);
  } catch { /* Not a JSON-wrapped API error. */ }
  const direct = error.message?.trim();
  if (direct && !/^failed to fetch$/i.test(direct)) {
    return sanitizeWorkshopErrorText(direct);
  }
  return "Could not send the message. Try again.";
}
