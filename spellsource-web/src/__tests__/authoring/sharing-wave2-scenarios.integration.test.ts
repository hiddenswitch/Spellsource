/**
 * @jest-environment node
 */
import { InMemoryOpenFgaClient } from "../../server/authoring/openfga-client";
import { AuthoringSharingService } from "../../server/authoring/sharing-service";

describe("Wave 2 Sharing Scenarios — Notifications, Idempotent Proposal Claim, & Message-Scoped Attachment Proxy", () => {
  test("Scenario 1: inviting a collaborator creates a persistent unread notification that can be listed and marked read", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    sharing.registerProfile("owner-a", "alice", "Alice Designer");
    sharing.registerProfile("editor-b", "bob", "Bob Collaborator");

    const projectId = "11111111-1111-4111-8111-111111111111";
    const threadId = "22222222-2222-4222-8222-222222222222";
    await sharing.registerThreadOwnership({
      projectId,
      threadId,
      ownerSub: "owner-a",
      title: "Webslinger",
    });

    await sharing.inviteCollaborator({
      actorSub: "owner-a",
      projectId,
      threadId,
      targetUserSub: "editor-b",
      role: "EDITOR",
    });

    const bobNotifs = sharing.listNotifications("editor-b");
    expect(bobNotifs).toHaveLength(1);
    expect(bobNotifs[0]).toMatchObject({
      recipientSub: "editor-b",
      actorSub: "owner-a",
      threadId,
      kind: "THREAD_INVITE",
      readAt: null,
    });
    expect(sharing.unreadNotificationCount("editor-b")).toBe(1);
    // Stranger has 0 notifications
    expect(sharing.listNotifications("stranger-d")).toHaveLength(0);

    // Marking read updates unread count cleanly
    sharing.markNotificationRead("editor-b", bobNotifs[0].id);
    expect(sharing.unreadNotificationCount("editor-b")).toBe(0);
  });

  test("Scenario 9: claimProposal enforces OpenFGA can_edit and prevents double-apply race between Owner and Editor", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    const projectId = "11111111-1111-4111-8111-111111111111";
    const threadId = "22222222-2222-4222-8222-222222222222";
    await sharing.registerThreadOwnership({
      projectId,
      threadId,
      ownerSub: "owner-a",
      title: "Green Goblin Set",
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

    // Viewer C cannot claim a proposal
    await expect(
      sharing.claimProposal("viewer-c", threadId, "prop-36-goblin"),
    ).rejects.toThrow(/FORBIDDEN/i);

    // Owner A claims first -> wins
    const first = await sharing.claimProposal("owner-a", threadId, "prop-36-goblin");
    expect(first).toEqual({ claimed: true, claimedBySub: "owner-a" });

    // Editor B clicks Apply 100ms later -> idempotent already-claimed response, never double-applies
    const second = await sharing.claimProposal("editor-b", threadId, "prop-36-goblin");
    expect(second).toEqual({ claimed: false, claimedBySub: "owner-a" });
  });

  test("Scenario 11 & 12: message-scoped shared attachment proxy enforces OpenFGA can_view and immediately revokes on delete/rewind", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    const projectId = "11111111-1111-4111-8111-111111111111";
    const threadId = "22222222-2222-4222-8222-222222222222";
    await sharing.registerThreadOwnership({
      projectId,
      threadId,
      ownerSub: "owner-a",
      title: "Soundstage 12 & Green Goblin",
    });
    await sharing.inviteCollaborator({
      actorSub: "owner-a",
      projectId,
      threadId,
      targetUserSub: "editor-b",
      role: "EDITOR",
    });

    // Turn 59 private reference image / Turn 28 sandbox artifact promoted to message-scoped shared attachment
    const att = sharing.promoteMessageAttachment({
      ownerSub: "owner-a",
      projectId,
      threadId,
      messageId: "msg-turn-59",
      sourcePath: "users/owner-a/uploads/goblin-ref.png",
      displayName: "goblin-ref.png",
      mediaType: "image/png",
    });

    // Editor B can resolve the shared attachment via OpenFGA can_view on threadId
    const bobView = await sharing.resolveSharedAttachment("editor-b", att.id);
    expect(bobView).toMatchObject({
      id: att.id,
      threadId,
      messageId: "msg-turn-59",
      displayName: "goblin-ref.png",
    });

    // Stranger D is blocked with FORBIDDEN
    await expect(
      sharing.resolveSharedAttachment("stranger-d", att.id),
    ).rejects.toThrow(/FORBIDDEN/i);

    // Owner deletes/rewinds Turn 59 -> attachment is immediately purged and unavailable to Editor B
    const purgedCount = sharing.purgeMessageAttachments(threadId, ["msg-turn-59"]);
    expect(purgedCount).toBe(1);
    expect(await sharing.resolveSharedAttachment("editor-b", att.id)).toBeNull();
  });
});
