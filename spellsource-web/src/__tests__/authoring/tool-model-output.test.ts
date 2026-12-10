/** @jest-environment node */
import { formatToolResultForModel } from "../../server/authoring/tools";

it("delivers the same live session to Mastra and to the AI SDK", () => {
  const result = { summaryText: "Match started", session: { id: "session-1" } };
  const formatted = formatToolResultForModel(result);
  expect(formatted).toEqual(formatToolResultForModel({ output: result, toolCallId: "call-1" }));
  expect(formatted.value).toContain("session-1");
});
