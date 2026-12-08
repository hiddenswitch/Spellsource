import { restoreAuthoringMessages } from "../../lib/authoring-chat-history";
import type { AuthoringStreamEventRecord } from "../../lib/authoring-types";

test("reopening a transcript preserves saved turns, completed tool output and partial assistant text", () => {
  const delta = (messageId: string, text: string) => ({
    messageId, chunkJson: { type: "text-delta", text },
  } as AuthoringStreamEventRecord);
  const messages = restoreAuthoringMessages([
    {id: "user", role: "user", status: "COMPLETE", partsJson: [{type: "text", text: "Paint the set"}]},
    {id: "assistant", role: "assistant", status: "COMPLETE", partsJson: [
      {type: "text", text: "Finished"}, {type: "tool-result", toolCallId: "call", toolName: "art", output: {badge: "A1"}},
    ]},
    {id: "partial", role: "assistant", status: "STREAMING", partsJson: []},
  ], [delta("assistant", "Rendered once"), delta("partial", "Next"), delta("partial", " card")]);
  expect(messages.map(m => m.id)).toEqual(["user", "assistant", "partial"]);
  expect(messages[1].parts).toEqual([
    {type: "text", text: "Finished"},
    {type: "dynamic-tool", toolName: "art", toolCallId: "call", input: {}, output: {badge: "A1"}, state: "output-available"},
  ]);
  expect(messages[2].parts).toEqual([{type: "text", text: "Next card"}]);
});
