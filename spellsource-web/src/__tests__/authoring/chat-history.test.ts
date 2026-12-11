import { restoreAuthoringMessages } from "../../lib/authoring-chat-history";

test("reopening a transcript preserves saved turns, completed tool output and partial assistant text", () => {
  const delta = (messageId: string, text: string) => ({
    messageId, chunkJson: { type: "text-delta", text },
  });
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

test("adjacent assistant turns keep their own source row for restored game tools", () => {
  const rows = ["constructed", "positions"].map(id => ({
    id, role: "assistant" as const, status: "COMPLETE" as const,
    partsJson: [{type: "tool-result", toolCallId: "play-" + id, toolName: "manage_game_session",
      output: {sourceMessageId: "older-reference", structured: {operation: id}}}],
  }));
  const messages = restoreAuthoringMessages(rows, []);
  expect(messages.map(message => message.parts[0])).toMatchObject([
    {toolCallId: "play-constructed", output: {sourceMessageId: "constructed"}},
    {toolCallId: "play-positions", output: {sourceMessageId: "positions"}},
  ]);
  expect(rows[1].partsJson[0].output.sourceMessageId).toBe("older-reference");
});
