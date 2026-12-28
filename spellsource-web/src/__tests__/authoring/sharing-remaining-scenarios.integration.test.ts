/**
 * @jest-environment node
 */
import { execute } from "graphql";
import {
  SendAuthoringChatMessageDocument,
  StopAuthoringChatRunDocument,
} from "../../__generated__/client";
import { createAuthoringAgentGraphQLSchema } from "../../server/authoring/graphql-subgraph";
import { ChatQueue } from "../../server/authoring/chat-queue";
import { InMemoryOpenFgaClient } from "../../server/authoring/openfga-client";
import {
  AuthoringSharingService,
  reconcileThreadMessagesFromEvents,
  type AuthoringThreadBroadcastEvent,
} from "../../server/authoring/sharing-service";

describe("Remaining Sharing Scenarios (3, 4, 7, 8) — Turn Contention, Reconnect Catch-Up, Stop Contention & Compaction Broadcast", () => {
  const projectId = "11111111-1111-4111-8111-111111111111";

  test("Scenario 3: simultaneous send while a turn is active auto-enqueues 2nd user's prompt as a steer instead of racing two turns", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    sharing.registerProfile("owner-a", "alice", "Alice");
    sharing.registerProfile("editor-b", "bob", "Bob");

    const threadId = `thread-race-${Date.now()}`;
    await sharing.registerThreadOwnership({
      projectId,
      threadId,
      ownerSub: "owner-a",
      title: "Soundstage 12",
    });
    await sharing.inviteCollaborator({
      actorSub: "owner-a",
      projectId,
      threadId,
      targetUserSub: "editor-b",
      role: "EDITOR",
    });

    let activeMsgId: string | null = null;
    const launched: string[] = [];
    const schema = createAuthoringAgentGraphQLSchema({
      sharingService: sharing,
      activeMessageIdFn: async () => activeMsgId,
      launchChatTurnFn: async (params) => {
        launched.push(params.auth.userSub);
        activeMsgId = "msg-active-owner-1";
        return { threadId, messageId: activeMsgId };
      },
    });

    // 1. Owner A sends first -> launches the active turn
    const resA = await execute({
      schema,
      document: SendAuthoringChatMessageDocument,
      variableValues: {
        input: {
          projectId,
          threadId,
          messagesJson: JSON.stringify([{ role: "user", parts: [{ type: "text", text: "Add crane camera" }] }]),
        },
      },
      contextValue: { auth: { userSub: "owner-a", accessToken: "tok-a" } },
    });
    expect(resA.errors).toBeUndefined();
    expect(launched).toEqual(["owner-a"]);

    // 2. Editor B sends 150ms later while Owner A's turn is active -> MUST NOT launch a 2nd racing turn;
    //    instead enqueues into shared ChatQueue as a steer attributed to Bob!
    const resB = await execute({
      schema,
      document: SendAuthoringChatMessageDocument,
      variableValues: {
        input: {
          projectId,
          threadId,
          messagesJson: JSON.stringify([{ role: "user", parts: [{ type: "text", text: "Make the façade warmer" }] }]),
        },
      },
      contextValue: { auth: { userSub: "editor-b", accessToken: "tok-b" } },
    });
    expect(resB.errors).toBeUndefined();
    expect(launched).toEqual(["owner-a"]);

    const pending = await new ChatQueue(threadId).list();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      mode: "steer",
      text: "Make the façade warmer",
      authorSub: "editor-b",
      authorDisplayName: "Bob",
    });
  });

  test("Scenario 4: reconnect catch-up replays missed events from lastSeq and prunes deleted/rewound messages cleanly", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    const threadId = `thread-reconnect-${Date.now()}`;

    // Client saw up to seq 1 before mobile sleep
    const ev1 = sharing.publishThreadEvent({
      type: "USER_MESSAGE_ADDED",
      threadId,
      actorSub: "owner-a",
      messageId: "m-1",
      timestamp: "2026-12-28T00:00:01Z",
    });
    expect(ev1.seq).toBeGreaterThan(0);

    // While client is asleep: m-2 added, m-3 added, then Owner deletes m-2 and rewinds from m-3
    sharing.publishThreadEvent({
      type: "USER_MESSAGE_ADDED",
      threadId,
      actorSub: "owner-a",
      messageId: "m-2",
      timestamp: "2026-12-28T00:00:02Z",
    });
    sharing.publishThreadEvent({
      type: "MESSAGE_DELETED",
      threadId,
      actorSub: "owner-a",
      messageId: "m-2",
      removedMessageIds: ["m-2"],
      timestamp: "2026-12-28T00:00:03Z",
    });
    sharing.publishThreadEvent({
      type: "THREAD_REWOUND",
      threadId,
      actorSub: "owner-a",
      messageId: "m-3",
      removedMessageIds: ["m-3", "m-4"],
      timestamp: "2026-12-28T00:00:04Z",
    });

    const missed = sharing.getThreadEventsSince(threadId, ev1.seq!);
    expect(missed.map((e) => e.type)).toEqual([
      "USER_MESSAGE_ADDED",
      "MESSAGE_DELETED",
      "THREAD_REWOUND",
    ]);

    const cached = [
      { id: "m-1", text: "Keep" },
      { id: "m-2", text: "Deleted while asleep" },
      { id: "m-3", text: "Rewound start" },
      { id: "m-4", text: "Rewound tail" },
    ];
    const reconciled = reconcileThreadMessagesFromEvents(cached, missed);
    expect(reconciled.map((m) => m.id)).toEqual(["m-1"]);
  });

  test("Scenario 7: stop run contention allows Owner to stop any run, Editor to stop own run only, and blocks Editor from stopping Owner's run", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    const threadId = `thread-stop-${Date.now()}`;
    await sharing.registerThreadOwnership({
      projectId,
      threadId,
      ownerSub: "owner-a",
      title: "Eastwood vs Tarantino",
    });
    await sharing.inviteCollaborator({
      actorSub: "owner-a",
      projectId,
      threadId,
      targetUserSub: "editor-b",
      role: "EDITOR",
    });
    await sharing.inviteCollaborator({
      actorSub: "owner-a",
      projectId,
      threadId,
      targetUserSub: "viewer-c",
      role: "VIEWER",
    });

    const stoppedCalls: string[] = [];
    const schema = createAuthoringAgentGraphQLSchema({
      sharingService: sharing,
      stopActiveRunFn: async (tid) => {
        stoppedCalls.push(tid);
        return true;
      },
    });

    // Owner A owns the currently active run
    sharing.setActiveRunOwner(threadId, "owner-a");

    // Viewer C cannot stop
    const viewerStop = await execute({
      schema,
      document: StopAuthoringChatRunDocument,
      variableValues: { threadId },
      contextValue: { auth: { userSub: "viewer-c", accessToken: "tok-c" } },
    });
    expect(viewerStop.errors?.[0]?.message).toMatch(/FORBIDDEN/i);

    // Editor B cannot stop Owner A's active run
    const editorStopOwner = await execute({
      schema,
      document: StopAuthoringChatRunDocument,
      variableValues: { threadId },
      contextValue: { auth: { userSub: "editor-b", accessToken: "tok-b" } },
    });
    expect(editorStopOwner.errors?.[0]?.message).toMatch(/FORBIDDEN/i);
    expect(stoppedCalls).toHaveLength(0);

    // Editor B CAN stop Editor B's own active run
    sharing.setActiveRunOwner(threadId, "editor-b");
    const editorStopOwn = await execute({
      schema,
      document: StopAuthoringChatRunDocument,
      variableValues: { threadId },
      contextValue: { auth: { userSub: "editor-b", accessToken: "tok-b" } },
    });
    expect(editorStopOwn.errors).toBeUndefined();
    expect(stoppedCalls).toHaveLength(1);

    // Owner A CAN stop Editor B's active run
    sharing.setActiveRunOwner(threadId, "editor-b");
    const ownerStopEditor = await execute({
      schema,
      document: StopAuthoringChatRunDocument,
      variableValues: { threadId },
      contextValue: { auth: { userSub: "owner-a", accessToken: "tok-a" } },
    });
    expect(ownerStopEditor.errors).toBeUndefined();
    expect(stoppedCalls).toHaveLength(2);
  });

  test("Scenario 8: prophylactic compaction broadcasts COMPACTING and COMPACTED events to all connected clients", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    const threadId = `thread-compact-${Date.now()}`;

    const ownerEvents: AuthoringThreadBroadcastEvent[] = [];
    const editorEvents: AuthoringThreadBroadcastEvent[] = [];
    const ac = new AbortController();
    const c1 = (async () => {
      for await (const e of sharing.subscribeThreadEvents(threadId, ac.signal)) ownerEvents.push(e);
    })();
    const c2 = (async () => {
      for await (const e of sharing.subscribeThreadEvents(threadId, ac.signal)) editorEvents.push(e);
    })();

    try {
      sharing.publishThreadEvent({
        type: "COMPACTING",
        threadId,
        actorSub: "owner-a",
        timestamp: new Date().toISOString(),
      });
      sharing.publishThreadEvent({
        type: "COMPACTED",
        threadId,
        actorSub: "owner-a",
        timestamp: new Date().toISOString(),
      });
      await new Promise((r) => setTimeout(r, 15));

      expect(ownerEvents.map((e) => e.type)).toEqual(["COMPACTING", "COMPACTED"]);
      expect(editorEvents.map((e) => e.type)).toEqual(["COMPACTING", "COMPACTED"]);
    } finally {
      ac.abort();
      await Promise.all([c1, c2]);
    }
  });
});
