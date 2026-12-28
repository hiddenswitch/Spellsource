/** @jest-environment node */
import { randomUUID } from "crypto";
import { graphql } from "graphql";
import { ChatRun } from "../../server/authoring/chat-runs";
import { createAuthoringAgentGraphQLSchema } from "../../server/authoring/graphql-subgraph";

const mockThread = jest.fn();
const mockHistory = jest.fn();

const schema = createAuthoringAgentGraphQLSchema({
  createDataClient: () => ({
    canReadThread: mockThread,
    getThreadMessages: mockHistory,
    upsertChatMessage: async () => undefined,
  }),
});

const threadId = "testThread";
const messageId = "testMessage";

const execGql = (source: string, variableValues: Record<string, unknown>) =>
  graphql({
    schema,
    source,
    variableValues,
    contextValue: { auth: { userSub: "owner", accessToken: "token" } },
  });

it("defaults to steer, guards ownership and rejects malformed, stale, and unauthorized follow-up edits via GraphQL", async () => {
  const run = await ChatRun.claim({ threadId, messageId, projectId: "p", gqlClient: null });
  const id = randomUUID();
  const item = { threadId, messageId, id, text: "please revise" };
  const listQ = `query($t: ID!) { authoringFollowUps(threadId: $t) { activeMessageId pending { id mode text } } }`;
  const enqM = `mutation($input: EnqueueAuthoringFollowUpInput!) { enqueueAuthoringFollowUp(input: $input) { activeMessageId pending { id mode text } } }`;
  const rmM = `mutation($t: ID!, $id: ID!) { removeAuthoringFollowUp(threadId: $t, id: $id) { activeMessageId pending { id } } }`;
  try {
    mockThread.mockResolvedValue(false);
    expect((await execGql(listQ, { t: threadId })).errors?.[0]?.message).toContain("NOT_FOUND");

    mockThread.mockResolvedValue(true);
    mockHistory.mockResolvedValue([{ role: "assistant", authorSub: "stranger", id: messageId }]);
    expect((await execGql(enqM, { input: item })).errors?.[0]?.message).toContain("FORBIDDEN");

    mockHistory.mockResolvedValue([{ role: "assistant", authorSub: "owner", id: messageId }]);
    expect((await execGql(enqM, { input: { ...item, text: "  " } })).errors?.[0]?.message).toContain(
      "BAD_REQUEST"
    );

    const added = await execGql(enqM, { input: item });
    expect(added.errors).toBeUndefined();
    expect(added.data?.enqueueAuthoringFollowUp).toEqual({
      activeMessageId: messageId,
      pending: [{ id, mode: "steer", text: "please revise" }],
    });

    const listed = await execGql(listQ, { t: threadId });
    expect((listed.data?.authoringFollowUps as { pending: unknown[] }).pending).toHaveLength(1);

    const removed = await execGql(rmM, { t: threadId, id });
    expect((removed.data?.removeAuthoringFollowUp as { pending: unknown[] }).pending).toEqual([]);
    await run.finish();

    const stale = await execGql(enqM, { input: item });
    expect(stale.errors?.[0]?.message).toContain("ended");
  } finally {
    await run.finish();
  }
});
