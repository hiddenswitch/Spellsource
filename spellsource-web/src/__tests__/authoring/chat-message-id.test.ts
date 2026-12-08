import { authoringMessageId } from "../../server/authoring/message-id";

test("AI SDK message IDs have stable, thread-scoped database UUIDs", () => {
  const id = authoringMessageId("thread-one", "sdk-message");
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(authoringMessageId("thread-one", "sdk-message")).toBe(id);
  expect(authoringMessageId("thread-two", "sdk-message")).not.toBe(id);
  expect(authoringMessageId("thread-one", "another-message")).not.toBe(id);
  expect(authoringMessageId("thread-one", id)).toBe(id);
});
