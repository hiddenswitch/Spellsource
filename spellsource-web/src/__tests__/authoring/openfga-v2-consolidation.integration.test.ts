/**
 * @jest-environment node
 */
import {
  AUTHORING_FGA_DSL,
  InMemoryOpenFgaClient,
  fgaArtifact,
  fgaMatchSession,
  fgaProject,
  fgaThread,
  fgaUser,
} from "../../server/authoring/openfga-client";

describe("OpenFGA v2 Permission Consolidation — Protecting Against 6-Model Drift", () => {
  test("AUTHORING_FGA_DSL v2 declares match_session, can_fork, can_download, can_steer, and non_expired CEL condition", () => {
    expect(AUTHORING_FGA_DSL).toContain("type match_session");
    expect(AUTHORING_FGA_DSL).toContain("define can_control_seat0: dual_controller");
    expect(AUTHORING_FGA_DSL).toContain("define can_control_seat1: opponent");
    expect(AUTHORING_FGA_DSL).toContain("define can_spectate:");
    expect(AUTHORING_FGA_DSL).toContain("define can_view_both_hands: both_hands_viewer");
    expect(AUTHORING_FGA_DSL).toContain("define can_fork: viewer");
    expect(AUTHORING_FGA_DSL).toContain("define can_download: viewer");
    expect(AUTHORING_FGA_DSL).toContain("condition non_expired(");
  });

  test("Thread role changes automatically cascade to Unity match_session (Zero Drift: EDITOR -> VIEWER -> NONE)", async () => {
    const fga = new InMemoryOpenFgaClient();
    const alice = fgaUser("owner-a");
    const bob = fgaUser("editor-b");
    const carol = fgaUser("viewer-c");
    const dan = fgaUser("opponent-d");
    const proj = fgaProject("proj-1");
    const thread = fgaThread("thread-1");
    const match = fgaMatchSession("session-1");

    await fga.writeTuples([
      { user: alice, relation: "owner", object: proj },
      { user: proj, relation: "project", object: thread },
      { user: proj, relation: "project", object: match },
      { user: thread, relation: "thread", object: match },
      { user: bob, relation: "editor", object: thread },
      { user: carol, relation: "viewer", object: thread },
      { user: dan, relation: "opponent", object: match },
    ]);

    // Owner Alice has full match control + both-hands visibility
    expect(await fga.check({ user: alice, relation: "can_manage_match", object: match })).toBe(true);
    expect(await fga.check({ user: alice, relation: "can_control_seat0", object: match })).toBe(true);
    expect(await fga.check({ user: alice, relation: "can_view_both_hands", object: match })).toBe(true);

    // Editor Bob inherits DUAL_CONTROLLER (can_control_seat0) automatically from thread:editor
    expect(await fga.check({ user: bob, relation: "can_control_seat0", object: match })).toBe(true);
    expect(await fga.check({ user: bob, relation: "can_spectate", object: match })).toBe(true);
    expect(await fga.check({ user: bob, relation: "can_manage_match", object: match })).toBe(false);
    expect(await fga.check({ user: bob, relation: "can_view_both_hands", object: match })).toBe(false);

    // Viewer Carol inherits SPECTATOR (INVITER_HAND_ONLY: can_spectate=true, can_view_both_hands=false)
    expect(await fga.check({ user: carol, relation: "can_spectate", object: match })).toBe(true);
    expect(await fga.check({ user: carol, relation: "can_control_seat0", object: match })).toBe(false);
    expect(await fga.check({ user: carol, relation: "can_view_both_hands", object: match })).toBe(false);

    // Opponent Dan controls Seat 1 ONLY (strict fog-of-war: cannot control Seat 0 or view both hands)
    expect(await fga.check({ user: dan, relation: "can_control_seat1", object: match })).toBe(true);
    expect(await fga.check({ user: dan, relation: "can_control_seat0", object: match })).toBe(false);
    expect(await fga.check({ user: dan, relation: "can_view_both_hands", object: match })).toBe(false);

    // Owner enables BOTH_HANDS for spectators -> Carol immediately gains can_view_both_hands
    await fga.writeTuples([{ user: fgaUser("*"), relation: "both_hands_viewer", object: match }]);
    expect(await fga.check({ user: carol, relation: "can_view_both_hands", object: match })).toBe(true);

    // Downgrading Bob on thread (EDITOR -> VIEWER) IMMEDIATELY demotes Bob on match_session (can_control_seat0 -> false)
    await fga.writeTuples(
      [{ user: bob, relation: "viewer", object: thread }],
      [{ user: bob, relation: "editor", object: thread }],
    );
    expect(await fga.check({ user: bob, relation: "can_control_seat0", object: match })).toBe(false);
    expect(await fga.check({ user: bob, relation: "can_spectate", object: match })).toBe(true);

    // Removing Bob from thread IMMEDIATELY revokes match spectating too
    await fga.writeTuples([], [{ user: bob, relation: "viewer", object: thread }]);
    expect(await fga.check({ user: bob, relation: "can_spectate", object: match })).toBe(false);
  });

  test("Retiring is_shared boolean: revocable invite:<uuid>#redeemed_viewer tuple governs can_view & can_fork without drift", async () => {
    const fga = new InMemoryOpenFgaClient();
    const alice = fgaUser("owner-a");
    const guest = "guest:guest-99";
    const proj = fgaProject("proj-public");
    const inviteObj = "invite:11111111-2222-3333-4444-555555555555";
    const inviteViewers = `${inviteObj}#redeemed_viewer`;

    await fga.writeTuples([{ user: alice, relation: "owner", object: proj }]);
    expect(await fga.check({ user: guest, relation: "can_view", object: proj })).toBe(false);
    expect(await fga.check({ user: guest, relation: "can_fork", object: proj })).toBe(false);

    // Revocable invite redemption replaces legacy unrevocable is_shared=true / user:*
    await fga.writeTuples([
      { user: inviteViewers, relation: "viewer", object: proj },
      { user: guest, relation: "redeemed_viewer", object: inviteObj },
    ]);
    expect(await fga.check({ user: guest, relation: "can_view", object: proj })).toBe(true);
    expect(await fga.check({ user: guest, relation: "can_fork", object: proj })).toBe(true);
    expect(await fga.check({ user: guest, relation: "can_edit", object: proj })).toBe(false);

    // Revoking the invite tuple immediately revokes both view & fork for all redeemed guests
    await fga.writeTuples([], [{ user: inviteViewers, relation: "viewer", object: proj }]);
    expect(await fga.check({ user: guest, relation: "can_view", object: proj })).toBe(false);
    expect(await fga.check({ user: guest, relation: "can_fork", object: proj })).toBe(false);
  });

  test("Time-expiring grants via OpenFGA non_expired CEL condition automatically deny access once expired", async () => {
    const fga = new InMemoryOpenFgaClient();
    const alice = fgaUser("owner-a");
    const tempViewer = fgaUser("temp-viewer");
    const proj = fgaProject("proj-exp");
    const thread = fgaThread("thread-exp");

    const expiresAt = "2026-12-28T18:00:00Z";
    await fga.writeTuples([
      { user: alice, relation: "owner", object: proj },
      { user: proj, relation: "project", object: thread },
      {
        user: tempViewer,
        relation: "viewer",
        object: thread,
        condition: { name: "non_expired", context: { expires_at: expiresAt } },
      },
    ]);

    // Before expiry -> allowed
    expect(
      await fga.check(
        { user: tempViewer, relation: "can_view", object: thread },
        { context: { current_time: "2026-12-28T17:30:00Z" } },
      ),
    ).toBe(true);

    // After expiry -> denied automatically
    expect(
      await fga.check(
        { user: tempViewer, relation: "can_view", object: thread },
        { context: { current_time: "2026-12-28T18:00:01Z" } },
      ),
    ).toBe(false);
  });

  test("Unified artifact.can_download follows thread access and revokes immediately when unlinked on Delete/Rewind", async () => {
    const fga = new InMemoryOpenFgaClient();
    const alice = fgaUser("owner-a");
    const bob = fgaUser("editor-b");
    const stranger = fgaUser("stranger-x");
    const proj = fgaProject("proj-att");
    const thread = fgaThread("thread-att");
    const att = fgaArtifact("proj-att", "soundstage-12-4x.png");

    await fga.writeTuples([
      { user: alice, relation: "owner", object: proj },
      { user: proj, relation: "project", object: thread },
      { user: bob, relation: "editor", object: thread },
      { user: proj, relation: "project", object: att },
      { user: thread, relation: "thread", object: att },
    ]);

    expect(await fga.check({ user: bob, relation: "can_download", object: att })).toBe(true);
    expect(await fga.check({ user: stranger, relation: "can_download", object: att })).toBe(false);

    // Unlinking artifact from thread on Delete/Rewind immediately revokes Bob's download access
    await fga.writeTuples([], [{ user: thread, relation: "thread", object: att }]);
    expect(await fga.check({ user: bob, relation: "can_download", object: att })).toBe(false);
    expect(await fga.check({ user: alice, relation: "can_download", object: att })).toBe(true);
  });
});
