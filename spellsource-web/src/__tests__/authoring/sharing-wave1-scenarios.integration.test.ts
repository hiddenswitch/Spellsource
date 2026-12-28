/**
 * @jest-environment node
 */
import {
  ChatQueue,
  QueueError,
  notifyThreadSteer,
  steeringStep,
  subscribeThreadSteers,
} from "../../server/authoring/chat-queue";
import { InMemoryOpenFgaClient } from "../../server/authoring/openfga-client";
import {
  AuthoringSharingService,
  type AuthoringThreadBroadcastEvent,
} from "../../server/authoring/sharing-service";
import { shouldAutoScrollChat } from "../../lib/authoring-chat-scroll";

describe("Wave 1 Sharing Scenarios — Shared Queue, Cross-User Steering, Moderation & Scroll Pinning", () => {
  test("Scenario 5 & 6: shared ChatQueue(threadId) delivers Editor B's steer to Owner A's active turn with collaborator attribution and enforces owner-vs-editor moderation", async () => {
    const threadId = `thread-wave1-steer-${Date.now()}`;
    const ownerQueue = new ChatQueue(threadId, "owner-a");
    const editorQueue = new ChatQueue(threadId, "editor-b");

    // Owner A queues a follow-up, then Editor B steers Owner A's in-flight turn
    await ownerQueue.add("", {
      id: "fu-owner-1",
      mode: "queue",
      text: "Apply all 36 Green Goblin assignments",
      authorSub: "owner-a",
      authorDisplayName: "Alice",
    });
    await editorQueue.add("", {
      id: "fu-editor-steer-1",
      mode: "steer",
      text: "Make the boom mic smaller in Soundstage 12",
      authorSub: "editor-b",
      authorDisplayName: "Bob",
    });

    // Both clients see the exact same unified thread queue
    const ownerList = await ownerQueue.list();
    const editorList = await editorQueue.list();
    expect(ownerList.map((i) => i.id)).toEqual(["fu-owner-1", "fu-editor-steer-1"]);
    expect(editorList.map((i) => i.id)).toEqual(["fu-owner-1", "fu-editor-steer-1"]);

    // Editor B CANNOT remove Owner A's queued item
    await expect(
      editorQueue.remove("fu-owner-1", { actorSub: "editor-b", canModerateAll: false }),
    ).rejects.toThrow(QueueError);

    // steeringStep running inside Owner A's turn picks up Editor B's steer and tags it with [Steer from Bob]
    const addedMessages: Array<{ role: string; content: string }> = [];
    const delivered: Array<{ id: string; authorSub?: string }> = [];
    const step = steeringStep(
      ownerQueue,
      "",
      new AbortController().signal,
      (item) => delivered.push({ id: item.id, authorSub: item.authorSub }),
      { initiatorSub: "owner-a" },
    );
    await step({
      stepNumber: 0,
      messageList: {
        add(msg: { role: string; content: string }) {
          addedMessages.push(msg);
        },
      },
    } as unknown as Parameters<typeof step>[0]);

    expect(delivered).toEqual([{ id: "fu-editor-steer-1", authorSub: "editor-b" }]);
    expect(addedMessages).toEqual([
      {
        role: "user",
        content: "[Steer from Bob]: Make the boom mic smaller in Soundstage 12",
      },
    ]);

    // Editor B adds a queued follow-up -> Owner A's nextTurn({ forAuthorSub: "owner-a" }) MUST NOT run Editor B's queued turn in Owner A's sandbox!
    await editorQueue.add("", {
      id: "fu-editor-queue-2",
      mode: "queue",
      text: "Add a Tarantino card",
      authorSub: "editor-b",
      authorDisplayName: "Bob",
    });
    const ownerNext = await ownerQueue.nextTurn("", { forAuthorSub: "owner-a" });
    expect(ownerNext?.id).toBe("fu-owner-1");
    const ownerSecond = await ownerQueue.nextTurn("", { forAuthorSub: "owner-a" });
    expect(ownerSecond).toBeUndefined();
    // Editor B's queued item is still safely pending for Editor B's own sandbox (or purged on downgrade)
    expect((await editorQueue.list()).map((i) => i.id)).toEqual(["fu-editor-queue-2"]);

    const purged = await ownerQueue.removeByAuthor("editor-b");
    expect(purged).toEqual(["fu-editor-queue-2"]);
    expect(await ownerQueue.list()).toEqual([]);
  });

  test("Scenario 9, 10, 18: AuthoringSharingService broadcasts ACCESS_CHANGED on downgrade/revoke, plus REVISION_UPDATED and PROPOSAL_RESOLVED", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const threadId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    await sharing.registerThreadOwnership({
      projectId,
      threadId,
      ownerSub: "owner-a",
      title: "Webslinger",
    });

    const events: AuthoringThreadBroadcastEvent[] = [];
    const ac = new AbortController();
    const iter = sharing.subscribeThreadEvents(threadId, ac.signal);
    const collector = (async () => {
      for await (const ev of iter) {
        events.push(ev);
      }
    })();
    try {
      await sharing.inviteCollaborator({
        actorSub: "owner-a",
        projectId,
        threadId,
        targetUserSub: "editor-b",
        role: "EDITOR",
      });

      // Downgrade Bob from EDITOR -> VIEWER emits ACCESS_CHANGED
      await sharing.inviteCollaborator({
        actorSub: "owner-a",
        projectId,
        threadId,
        targetUserSub: "editor-b",
        role: "VIEWER",
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "ACCESS_CHANGED",
            threadId,
            targetUserSub: "editor-b",
            newRole: "VIEWER",
          }),
        ]),
      );

      // Removing Bob emits ACCESS_CHANGED with newRole: "NONE"
      await sharing.removeCollaborator({
        actorSub: "owner-a",
        threadId,
        targetUserSub: "editor-b",
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "ACCESS_CHANGED",
            threadId,
            targetUserSub: "editor-b",
            newRole: "NONE",
          }),
        ]),
      );

      // Broadcast REVISION_UPDATED & PROPOSAL_RESOLVED to all connected clients
      sharing.publishThreadEvent({
        type: "REVISION_UPDATED",
        threadId,
        actorSub: "owner-a",
        revisionId: "rev-42",
        timestamp: new Date().toISOString(),
      });
      sharing.publishThreadEvent({
        type: "PROPOSAL_RESOLVED",
        threadId,
        actorSub: "owner-a",
        proposalId: "prop-36-goblin",
        timestamp: new Date().toISOString(),
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(events.map((e) => e.type)).toEqual(
        expect.arrayContaining(["REVISION_UPDATED", "PROPOSAL_RESOLVED"]),
      );
    } finally {
      ac.abort();
      await collector;
    }
  });

  test("Scenario 2: smart scroll-pinning preserves history reading and active text selection", () => {
    // Pinned near bottom with no selection -> auto-scroll
    expect(
      shouldAutoScrollChat({
        scrollHeight: 2000,
        scrollTop: 1450,
        clientHeight: 500,
        hasNonCollapsedSelection: false,
        isOwnSend: false,
      }),
    ).toBe(true);

    // Scrolled up reading Turn 38's 33-card Webslinger gallery -> DO NOT yank viewport
    expect(
      shouldAutoScrollChat({
        scrollHeight: 6000,
        scrollTop: 1200,
        clientHeight: 500,
        hasNonCollapsedSelection: false,
        isOwnSend: false,
      }),
    ).toBe(false);

    // Even near bottom, active text selection must NOT be yanked
    expect(
      shouldAutoScrollChat({
        scrollHeight: 2000,
        scrollTop: 1490,
        clientHeight: 500,
        hasNonCollapsedSelection: true,
        isOwnSend: false,
      }),
    ).toBe(false);

    // Own send always scrolls to bottom
    expect(
      shouldAutoScrollChat({
        scrollHeight: 6000,
        scrollTop: 1200,
        clientHeight: 500,
        hasNonCollapsedSelection: false,
        isOwnSend: true,
      }),
    ).toBe(true);
  });

  test("ChatQueue edge cases: idempotent duplicate add, 16-item cap, non-existent remove, and subscribeThreadSteers lifecycle", async () => {
    const threadId = `thread-wave1-edge-${Date.now()}`;
    const q = new ChatQueue(threadId, "owner-a");

    let steerCount = 0;
    const unsub = subscribeThreadSteers(threadId, () => {
      steerCount++;
    });
    try {
      await q.add("", { id: "dup-1", mode: "steer", text: "First" });
      await q.add("", { id: "dup-1", mode: "steer", text: "Duplicate ignored" });
      expect(await q.list()).toHaveLength(1);
      expect(steerCount).toBe(1);

      notifyThreadSteer(threadId);
      expect(steerCount).toBe(2);
    } finally {
      unsub();
    }
    notifyThreadSteer(threadId);
    expect(steerCount).toBe(2);

    // Fill up to 16 items, then 17th throws QueueError
    for (let i = 1; i < 16; i++) {
      await q.add("", { id: `fill-${i}`, mode: "queue", text: `Item ${i}` });
    }
    await expect(
      q.add("", { id: "overflow-17", mode: "queue", text: "Overflow" }),
    ).rejects.toThrow(/queue is full/i);

    await expect(q.remove("does-not-exist")).rejects.toThrow(QueueError);
  });
});
