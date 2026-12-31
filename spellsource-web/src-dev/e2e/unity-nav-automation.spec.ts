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

  test("mobile viewport hides footer everywhere, locks touch drag on WebGL canvas against scrolling, and toggles Full screen preview matches", async ({
    browser,
  }) => {
    const projectId = "proj-mobile-webgl-ux";
    const threadId = "thread-mobile-webgl-ux";

    const fillerMessages = Array.from({ length: 12 }, (_, idx) => ({
      id: `mob-msg-${idx}`,
      threadId,
      projectId,
      authorSub: "owner-a",
      role: idx % 2 === 0 ? "user" : "assistant",
      partsJson: [
        {
          type: "text",
          text: `Mobile balance iteration note #${idx + 1}: verifying touch ergonomics, hand drag targeting, and full-screen battlefield preview.`,
        },
      ],
      status: "COMPLETE",
      createdAt: new Date(1_735_600_000_000 + idx * 1000).toISOString(),
    }));

    const previewMessage = {
      id: "mob-msg-match",
      threadId,
      projectId,
      authorSub: "owner-a",
      role: "assistant",
      partsJson: [
        {
          type: "tool-result",
          toolName: "build_spell_vfx",
          toolCallId: "tc-mobile-vfx-match",
          output: {
            kind: "data-vfxPreview",
            previewOnly: true,
            cardKey: "spell_index_spark",
            particleHierarchySpec: {
              schemaVersion: "1.0",
              effectCategory: "SpellVfx",
              root: { name: "index_spark" },
              inlineTextures: [],
            },
          },
        },
        {
          type: "text",
          text: "Tap Play to test Index Spark on mobile.",
        },
      ],
      status: "COMPLETE",
      createdAt: new Date(1_735_600_020_000).toISOString(),
    };

    const resetRes = await fetch("http://127.0.0.1:3206/__test/reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId,
        threadId,
        title: "Mobile Preview UX",
        initialMessages: [...fillerMessages, previewMessage],
      }),
    });
    expect(resetRes.ok).toBe(true);

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();

    try {
      await page.route("**/api/auth/session", (route) =>
        route.fulfill({
          json: {
            user: { name: "Alice Designer", email: "alice@spellsource.test" },
            token: { sub: "owner-a", accessToken: "tok-owner-a" },
            expires: "2099-01-01T00:00:00.000Z",
          },
        })
      );
      await page.route("**/api/webgl/build**", (route) =>
        route.fulfill({
          json: {
            buildId: "mobile-e2e-build",
            productVersion: "4.0.60",
            baseUrl: "/mock-webgl/",
            loaderUrl: "/mock-webgl/loader.js",
            dataUrl: "/mock-webgl/build.data",
            frameworkUrl: "/mock-webgl/framework.js",
            codeUrl: "/mock-webgl/build.wasm",
          },
        })
      );
      await page.route("**/mock-webgl/loader.js", (route) =>
        route.fulfill({
          contentType: "application/javascript",
          body: `window.createUnityInstance = async function(canvas, config, onProgress) {
            if (onProgress) onProgress(1);
            return { SendMessage: function() {}, Quit: async function() {} };
          };`,
        })
      );

      // 1. Public site page (/privacy) completely hides the footer on mobile!
      await page.goto("/privacy", { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1")).toBeVisible();
      await expect(page.locator('footer[data-site-footer="true"]')).toBeHidden();

      // 2. Authoring Studio (/authoring/[projectId]) completely hides the compact footer on mobile!
      await page.goto(`/authoring/${projectId}?threadId=${threadId}`);
      await expect(page.locator("[data-workshop-composer]")).toBeVisible({ timeout: 25_000 });
      await expect(page.locator('footer[data-site-footer="true"]')).toBeHidden();

      // 3. Start the preview match and verify touch-dragging on the WebGL canvas does NOT scroll!
      const playBtn = page.getByRole("button", { name: /Preview effect|Play/i }).first();
      await expect(playBtn).toBeVisible();
      await playBtn.click();

      const canvas = page.locator("#spellsource-authoring-unity-canvas");
      await expect(canvas).toBeVisible({ timeout: 15_000 });
      await canvas.scrollIntoViewIfNeeded();

      const viewport = page.locator("[data-workshop-viewport]");
      const scrollBeforeTouchDrag = await viewport.evaluate((el) => el.scrollTop);
      const canvasBox = (await canvas.boundingBox())!;
      expect(canvasBox.width).toBeGreaterThan(200);
      expect(canvasBox.height).toBeGreaterThan(120);

      const cx = Math.round(canvasBox.x + canvasBox.width / 2);
      const startY = Math.round(canvasBox.y + canvasBox.height * 0.25);
      const endY = Math.round(canvasBox.y + canvasBox.height * 0.8);

      const cdp = await context.newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: cx, y: startY, id: 1 }],
      });
      for (let step = 1; step <= 6; step++) {
        const y = Math.round(startY + ((endY - startY) * step) / 6);
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: cx, y, id: 1 }],
        });
        await page.waitForTimeout(16);
      }
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await page.waitForTimeout(200);

      const scrollAfterTouchDrag = await viewport.evaluate((el) => el.scrollTop);
      expect(scrollAfterTouchDrag).toBe(scrollBeforeTouchDrag);

      // 4. Tap Full screen -> fills the 390x844 mobile viewport without unmounting the WebGL canvas!
      const fullscreenBtn = page.getByTestId("match-fullscreen-toggle-btn");
      await expect(fullscreenBtn).toBeVisible();
      await expect(fullscreenBtn).toContainText("Full screen");
      await fullscreenBtn.click();

      const matchContainer = page.locator('[data-fullscreen="true"]');
      await expect(matchContainer).toBeVisible();
      const fsBox = (await matchContainer.boundingBox())!;
      expect(fsBox.width).toBe(390);
      expect(fsBox.height).toBe(844);
      await expect(canvas).toBeVisible();

      // Tap Exit full screen -> returns cleanly to inline chat view
      await expect(fullscreenBtn).toContainText("Exit full screen");
      await fullscreenBtn.click();
      await expect(page.locator('[data-fullscreen="true"]')).toHaveCount(0);
      await expect(canvas).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
