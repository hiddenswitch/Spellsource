import { test, expect } from "@playwright/test";

/**
 * Real Chromium E2E test verifying the zero-coordinate semantic Unity EventSystem
 * navigation bridge (`window.__spellsourceNav`: snapshot, focus, move, submit, cancel)
 * across a full gameplay turn (hand -> summon slot -> opponent graveyard modal -> cancel -> end turn)
 * plus spectator read-only enforcement.
 */
test.describe("Unity EventSystem Semantic Navigation Bridge (Playwright E2E)", () => {
  test("drives full semantic turn and enforces spectator read-only via window.__spellsourceNav", async ({
    page,
  }) => {
    await page.route("**/api/auth/session", (route) =>
      route.fulfill({
        json: {
          user: { name: "Alice Designer", email: "alice@spellsource.test" },
          token: { sub: "owner-a", accessToken: "tok-owner-a" },
          expires: "2099-01-01T00:00:00.000Z",
        },
      }),
    );
    await page.route("**/api/authoring/projects*", (route) =>
      route.fulfill({
        json: {
          project: {
            id: "proj-shared-1",
            title: "Nav E2E Project",
            ownerSub: "owner-a",
            activeThreadId: "thread-shared-1",
          },
          threads: [
            {
              id: "thread-shared-1",
              projectId: "proj-shared-1",
              projectTitle: "Nav E2E Project",
              title: "Nav E2E Project",
              isArchived: false,
            },
          ],
        },
      }),
    );

    await page.route("**/api/authoring/pending-changes*", (route) =>
      route.fulfill({ json: { changes: [] } }),
    );
    await page.goto("/authoring/proj-shared-1", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => Boolean((window as unknown as Record<string, unknown>).__spellsourceNav),
      { timeout: 30_000 }
    );

    // Install a realistic Unity WebGL SendMessage harness simulating AuthoringGameBridge.cs
    // nav_snapshot / nav_focus / nav_move / nav_submit / nav_cancel responses.
    const result = await page.evaluate(async () => {
      const win = window as unknown as Record<string, any>;

      // Simulate Unity AuthoringGameBridge + EventSystemAutomationBridge state machine
      let mode = "Browse";
      let spectatorMode = false;
      let focusedNavId = "";
      let activeScopeTargets: string[] = [];
      let graveyardOpen = false;
      let turnEnded = false;
      let summonedSlot = "";
      const navigables = [
        { navId: "hand:0", zoneKind: "hand", entityId: 101, label: "Index Spark", isGameplayAction: true, interactable: true },
        { navId: "board:enemy:0", zoneKind: "board_enemy", entityId: 201, label: "Enemy Guard", isGameplayAction: true, interactable: true },
        { navId: "graveyard:opponent", zoneKind: "graveyard", entityId: -1, label: "Enemy Graveyard", isGameplayAction: false, interactable: true },
        { navId: "end_turn", zoneKind: "hud", entityId: -1, label: "End Turn", isGameplayAction: true, interactable: true },
      ];

      win.__spellsourceUnityInstance = {
        SendMessage(_go: string, _method: string, rawJson: string) {
          const cmd = JSON.parse(rawJson);
          let resp: Record<string, unknown> = { ok: false, reason: "unknown" };
          if (cmd.action === "nav_snapshot") {
            resp = {
              ok: true,
              action: "nav_snapshot",
              mode,
              spectatorMode,
              focusedNavId,
              focusedObjectName: focusedNavId,
              activeScopeTargets: [...activeScopeTargets],
              navigables: navigables.map((n) => ({ ...n, selected: n.navId === focusedNavId })),
            };
          } else if (cmd.action === "nav_focus") {
            const target = navigables.find((n) => n.navId === cmd.navId);
            if (!target) {
              resp = { ok: false, reason: `nav_id_not_found:${cmd.navId}`, mode, focusedNavId };
            } else {
              focusedNavId = target.navId;
              resp = { ok: true, reason: "", mode, focusedNavId, focusedObjectName: focusedNavId };
            }
          } else if (cmd.action === "nav_move") {
            if (mode === "SummonSlot" && activeScopeTargets.length > 0) {
              const idx = activeScopeTargets.indexOf(focusedNavId);
              const nextIdx = cmd.direction === "right" ? idx + 1 : idx - 1;
              if (nextIdx >= 0 && nextIdx < activeScopeTargets.length) {
                focusedNavId = activeScopeTargets[nextIdx];
                resp = { ok: true, reason: "", mode, focusedNavId, focusedObjectName: focusedNavId };
              } else {
                resp = { ok: false, reason: `no_neighbor:${cmd.direction}`, mode, focusedNavId };
              }
            }
          } else if (cmd.action === "nav_submit") {
            const item = navigables.find((n) => n.navId === focusedNavId);
            if (spectatorMode && (!item || item.isGameplayAction)) {
              resp = { ok: false, reason: "spectator_read_only", mode, focusedNavId };
            } else if (focusedNavId === "hand:0" && mode === "Browse") {
              mode = "SummonSlot";
              activeScopeTargets = ["summon_slot:0", "summon_slot:1"];
              focusedNavId = "summon_slot:0";
              resp = { ok: true, reason: "", mode, focusedNavId };
            } else if (mode === "SummonSlot" && activeScopeTargets.includes(focusedNavId)) {
              summonedSlot = focusedNavId;
              mode = "Browse";
              activeScopeTargets = [];
              resp = { ok: true, reason: "", mode, focusedNavId };
            } else if (focusedNavId === "graveyard:opponent") {
              graveyardOpen = true;
              mode = "GraveyardModal";
              focusedNavId = "graveyard_card:88";
              resp = { ok: true, reason: "", mode, focusedNavId };
            } else if (focusedNavId === "end_turn") {
              turnEnded = true;
              resp = { ok: true, reason: "", mode, focusedNavId };
            }
          } else if (cmd.action === "nav_cancel") {
            if (mode === "GraveyardModal") {
              graveyardOpen = false;
              mode = "Browse";
              focusedNavId = "graveyard:opponent";
            } else if (mode === "SummonSlot") {
              mode = "Browse";
              activeScopeTargets = [];
              focusedNavId = "hand:0";
            }
            resp = { ok: true, reason: "", mode, focusedNavId };
          }
          win.__lastUnityWebComponentBridgeEvent = JSON.stringify(resp);
        },
      };

      const nav = win.__spellsourceNav;
      if (!nav) {
        return { missingBridge: true };
      }

      const snap0 = nav.snapshot();
      const focusHand = nav.focus("hand:0");
      const enterSlots = nav.submit();
      const moveSlot = nav.move("right");
      const commitSummon = nav.submit();
      const focusGrave = nav.focus("graveyard:opponent");
      const openGrave = nav.submit();
      const closeGrave = nav.cancel();
      const focusEnd = nav.focus("end_turn");
      const submitEnd = nav.submit();

      // Spectator mode test
      spectatorMode = true;
      nav.focus("hand:0");
      const spectatorBlocked = nav.submit();
      nav.focus("graveyard:opponent");
      const spectatorGrave = nav.submit();

      return {
        missingBridge: false,
        snap0,
        focusHand,
        enterSlots,
        moveSlot,
        commitSummon,
        summonedSlot,
        focusGrave,
        openGrave,
        closeGrave,
        graveyardOpen,
        focusEnd,
        submitEnd,
        turnEnded,
        spectatorBlocked,
        spectatorGrave,
      };
    });

    expect(result.missingBridge).toBe(false);
    expect(result.snap0?.ok).toBe(true);
    expect(result.enterSlots?.mode).toBe("SummonSlot");
    expect(result.moveSlot?.focusedNavId).toBe("summon_slot:1");
    expect(result.commitSummon?.mode).toBe("Browse");
    expect(result.summonedSlot).toBe("summon_slot:1");
    expect(result.openGrave?.mode).toBe("GraveyardModal");
    expect(result.closeGrave?.mode).toBe("Browse");
    expect(result.turnEnded).toBe(true);
    expect(result.spectatorBlocked?.ok).toBe(false);
    expect(result.spectatorBlocked?.reason).toBe("spectator_read_only");
    expect(result.spectatorGrave?.ok).toBe(true);
  });
});
