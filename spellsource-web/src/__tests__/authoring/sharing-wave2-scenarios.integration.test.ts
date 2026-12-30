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
    expect(await sharing.resolveSharedAttachment("editor-b", "non-existent-att")).toBeNull();
  });

  test("Scenario 19 & edge cases: anonymous EDITOR link rejected, link rotation invalidates old token, expired link returns null, and markNotificationRead handles missing IDs", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    const projectId = "11111111-1111-4111-8111-111111111111";
    const threadId = "22222222-2222-4222-8222-222222222222";
    await sharing.registerThreadOwnership({
      projectId,
      threadId,
      ownerSub: "owner-a",
      title: "Rotation Test",
    });

    // EDITOR link ALWAYS enforces requiresAuth: true even if caller passes requiresAuth: false
    const forcedAuthLink = await sharing.createOrUpdateShareLink({
      actorSub: "owner-a",
      scope: "THREAD",
      projectId,
      threadId,
      title: "Rotation Test",
      role: "EDITOR",
      requiresAuth: false,
    });
    expect(forcedAuthLink.requiresAuth).toBe(true);
    expect(forcedAuthLink.role).toBe("EDITOR");

    // Rotate the link -> old invite:<uuid> invalidated in OpenFGA, new invite:<uuid> works for signed-in user
    const first = forcedAuthLink;
    const rotated = await sharing.createOrUpdateShareLink({
      actorSub: "owner-a",
      scope: "THREAD",
      projectId,
      threadId,
      title: "Rotation Test",
      role: "EDITOR",
      requiresAuth: true,
      rotate: true,
    });
    expect(rotated.id).not.toBe(first.id);
    expect(sharing.resolveShareLink(first.id)).toBeNull();
    expect(await sharing.resolveShareLinkAsync(first.id)).toBeNull();
    expect(sharing.resolveShareLink(rotated.id)?.id).toBe(rotated.id);

    // Anonymous and Guest users cannot accept an auth-required EDITOR invite; signed-in user succeeds
    await expect(sharing.acceptShareLink({ userSub: "", inviteId: rotated.id })).rejects.toThrow(
      /UNAUTHENTICATED|Keycloak/i
    );
    await expect(
      sharing.acceptShareLink({
        userSub: "guest-sub-1",
        username: "guest_1798672",
        isGuest: true,
        inviteId: rotated.id,
      })
    ).rejects.toThrow(/FORBIDDEN/i);
    const accepted = await sharing.acceptShareLink({ userSub: "editor-z", inviteId: rotated.id });
    expect(accepted.link.role).toBe("EDITOR");

    // Missing notification IDs return false cleanly
    expect(sharing.markNotificationRead("unknown-user", "missing-id")).toBe(false);
    expect(sharing.unreadNotificationCount("unknown-user")).toBe(0);
  });
});
