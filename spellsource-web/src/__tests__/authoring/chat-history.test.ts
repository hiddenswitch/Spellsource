import { restoreAuthoringMessages } from "../../lib/authoring-chat-history";

test("reopening a transcript restores thoughts, tools, failures and their times in order", () => {
  const messages = restoreAuthoringMessages([
    {id: "user", role: "user", status: "COMPLETE", partsJson: [{type: "text", text: "Paint the set"}]},
    {id: "assistant", role: "assistant", status: "COMPLETE", partsJson: [
      {type: "reasoning", text: "**Choosing a palette**", startedAt: 1000, finishedAt: 5000},
      {type: "tool-result", toolCallId: "call", toolName: "art", input: {brief: "crystal"}, output: {badge: "A1"}, startedAt: 5000, finishedAt: 9000},
      {type: "text", text: "Finished"},
    ]},
    {id: "stopped", role: "assistant", status: "ABORTED", partsJson: [
      {type: "text", text: "Next card"},
      {type: "tool-error", toolCallId: "cut", toolName: "art", input: {}, errorText: "Stopped"},
      {type: "outcome", outcome: "stopped"},
    ]},
  ]);
  expect(messages.map(m => m.id)).toEqual(["user", "assistant", "stopped"]);
  expect(messages[1]).toMatchObject({
    parts: [
      {type: "reasoning", text: "**Choosing a palette**", state: "done"},
      {type: "dynamic-tool", toolName: "art", toolCallId: "call", input: {brief: "crystal"}, output: {badge: "A1"}, state: "output-available"},
      {type: "text", text: "Finished"},
    ],
    metadata: {activity: {"reasoning-0": {startedAt: 1000, finishedAt: 5000}, call: {startedAt: 5000, finishedAt: 9000}}},
  });
  expect(messages[2]).toMatchObject({
    parts: [{type: "text", text: "Next card"}, {type: "dynamic-tool", state: "output-error", errorText: "Stopped"}],
    metadata: {outcome: "stopped"},
  });
});

test("messages saved before thoughts were recorded still open", () => {
  const [message] = restoreAuthoringMessages([{id: "old", role: "assistant", status: "COMPLETE", partsJson: [
    {type: "text", text: "Finished"}, {type: "tool-result", toolCallId: "call", toolName: "art", output: {badge: "A1"}},
  ]}]);
  expect(message).toEqual({id: "old", role: "assistant", parts: [
    {type: "text", text: "Finished"},
    {type: "dynamic-tool", toolName: "art", toolCallId: "call", input: {}, output: {badge: "A1"}, state: "output-available"},
  ]});
});

test("adjacent assistant turns keep their own source row for restored game tools", () => {
  const rows = ["constructed", "positions"].map(id => ({
    id, role: "assistant" as const, status: "COMPLETE" as const,
    partsJson: [{type: "tool-result", toolCallId: "play-" + id, toolName: "manage_game_session",
      output: {sourceMessageId: "older-reference", structured: {operation: id}}}],
  }));
  const messages = restoreAuthoringMessages(rows);
  expect(messages.map(message => message.parts[0])).toMatchObject([
    {toolCallId: "play-constructed", output: {sourceMessageId: "constructed"}},
    {toolCallId: "play-positions", output: {sourceMessageId: "positions"}},
  ]);
  expect(rows[1].partsJson[0].output.sourceMessageId).toBe("older-reference");
});
