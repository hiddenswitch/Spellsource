import type {UIMessage} from "ai";
import {isArtifactReference} from "../../lib/authoring-artifact-reference";
import type {AuthoringChatThreadRecord, AuthoringGraphQLDataClient} from "./graphql-data-client";

const unnamed = new Set(["Main Thread", "New chat", "Card Design Thread"]);

/** Use only visible user input. In particular don't copy model context,
 * resolved file URLs or system instructions into the sidebar. */
export function firstMessageTitle(message: UIMessage): string {
  if (message.role !== "user") return "";
  const text = message.parts.flatMap(part => part.type === "text" ? [part.text] : []).join(" ").trim();
  const source = text || message.parts.flatMap(part => {
    if (part.type === "file" && part.filename) return [part.filename];
    if (part.type === "data-artifactReference" && isArtifactReference(part.data)) return [part.data.title];
    return [];
  })[0] || "";
  const line = source.trim().split(/[\r\n]/,1)[0].replace(/\s+/g," ").trim();
  const characters = Array.from(line);
  if (characters.length <= 80) return line;
  const prefix = characters.slice(0,79).join("");
  const cut = prefix.lastIndexOf(" ");
  return (cut >= 50 ? prefix.slice(0,cut) : prefix).trimEnd() + "…";
}

/** Called under the chat run lease, once the user row has been written.
 * Use saved history, since a client may send only the most recent message. */
export async function nameNewConversation(
  client: Pick<AuthoringGraphQLDataClient,"getThreadMessages"|"getChatThread"|"updateChatThread">,
  thread: AuthoringChatThreadRecord,
  savedId: string,
  message: UIMessage,
  owner: string,
) {
  if (!unnamed.has(thread.title) || thread.createdBySub !== owner) return;
  const title = firstMessageTitle(message);
  if (!title || title === thread.title) return;
  const history = await client.getThreadMessages(thread.id);
  if (history.find(row => row.role === "user")?.id !== savedId) return;
  // Respect a manual rename made while the composer was uploading files.
  const current = await client.getChatThread(thread.id);
  if (current?.title !== thread.title || current.isArchived || current.createdBySub !== owner) return;
  await client.updateChatThread({threadId:thread.id, title});
}
