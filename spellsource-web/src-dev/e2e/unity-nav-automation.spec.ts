import fs from "node:fs";
import path from "node:path";
import { test, expect, webkit } from "@playwright/test";

/**
 * Authoring WebGL preview UX E2E tests covering mobile footer hiding, touch-drag scroll lock,
 * fullscreen toggling, and Safari/WebKit WASM lossless animated WebP recording + single-row toolbar layout.
 * (Semantic EventSystem turn navigation, Discover, Spectator, and Dual-Controller tests live in Unity C#
 * `EventSystemNavigationAutomationTests.cs`.)
 */
test.describe("Mobile & WebKit Authoring WebGL Preview UX (Playwright E2E)", () => {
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
            cardKey: "spell_web_wrap",
            battlefieldStudy: {
              version: 1,
              turn: 13,
              viewAs: "opponent",
              source: {
                cardId: "spell_web_wrap",
                name: "Web Wrap",
                description: "Return an enemy unit and a random enemy unit to your opponent's hand.",
                manaCost: 5,
                cardType: "SPELL",
              },
              players: [
                {
                  hero: { cardId: "hero_zara", name: "Zara", description: "", manaCost: 0, cardType: "HERO" },
                  units: [{ cardId: "minion_holdout_soldier", name: "Holdout Soldier", description: "", manaCost: 4, cardType: "MINION", hp: 4, maxHp: 6, attack: 2 }],
                  hp: 24,
                  maxHp: 30,
                  mana: 7,
                  maxMana: 7,
                  deckCount: 21,
                  graveyardCount: 2,
                },
                {
                  hero: { cardId: "hero_ascella_aeon", name: "Astella Aeon", description: "", manaCost: 0, cardType: "HERO" },
                  units: [
                    { cardId: "minion_forest_magistrate", name: "Forest Magistrate", description: "", manaCost: 6, cardType: "MINION", hp: 3, maxHp: 3, attack: 6 },
                    { cardId: "minion_darkshard_duelist", name: "Darkshard Duelist", description: "", manaCost: 7, cardType: "MINION", hp: 5, maxHp: 7, attack: 7 },
                  ],
                  hp: 20,
                  maxHp: 30,
                  mana: 2,
                  maxMana: 6,
                  deckCount: 21,
                  graveyardCount: 2,
                },
              ],
              hand: [{ cardId: "minion_reckless_hero", name: "Reckless Hero", description: "Blitz.", manaCost: 4, cardType: "MINION", attack: 3, hp: 3 }],
              handCount: 3,
              opponentHand: [
                { cardId: "minion_reckless_hero", name: "Reckless Hero", description: "Blitz.", manaCost: 4, cardType: "MINION", attack: 3, hp: 3 },
                { cardId: "minion_holdout_soldier", name: "Holdout Soldier", description: "", manaCost: 4, cardType: "MINION", attack: 2, hp: 6 },
                { cardId: "minion_sky_high_surveyor", name: "Sky High Surveyor", description: "", manaCost: 3, cardType: "MINION", attack: 2, hp: 2 },
              ],
              targetIds: [30, 31],
              departingIds: [30, 31],
            },
            particleHierarchySpec: {
              schemaVersion: "1.0",
              effectCategory: "SpellVfx",
              root: { name: "spell_web_wrap" },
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

      // A phone can inspect desktop or portrait framing inside the same conversation.
      const size = page.getByRole("combobox", { name: "Preview size" });
      const originalCanvas = await canvas.elementHandle();
      for (const [id, width, height] of [["desktop",1920,1080], ["tablet",1024,768], ["landscape",844,390], ["portrait",390,844]] as const) {
        await size.selectOption(id);
        const box = (await canvas.boundingBox())!;
        expect(box.height).toBeLessThanOrEqual(844 * .74 + 1);
        expect(box.width).toBeLessThanOrEqual(390);
        expect(box.width / box.height).toBeCloseTo(width / height, 2);
        expect(await canvas.evaluate((el, first) => el === first, originalCanvas)).toBe(true);
      }

      // 4. Tap Full screen -> fills the 390x844 mobile viewport without unmounting the WebGL canvas!
      const fullscreenBtn = page.getByTestId("match-fullscreen-toggle-btn");
      await expect(fullscreenBtn).toBeVisible();
      await expect(fullscreenBtn).toHaveAttribute("aria-label", "Full screen");
      await expect(fullscreenBtn).toHaveText("");
      await fullscreenBtn.click();

      const matchContainer = page.locator('[data-fullscreen="true"]');
      await expect(matchContainer).toBeVisible();
      const fsBox = (await matchContainer.boundingBox())!;
      expect(fsBox.width).toBe(390);
      expect(fsBox.height).toBe(844);
      await expect(canvas).toBeVisible();

      // Tap Exit full screen -> returns cleanly to inline chat view
      await expect(fullscreenBtn).toHaveAttribute("aria-label", "Exit full screen");
      await expect(fullscreenBtn).toHaveText("");
      await fullscreenBtn.click();
      await expect(page.locator('[data-fullscreen="true"]')).toHaveCount(0);
      await expect(canvas).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("Safari/WebKit engine records lossless animated WebP via WASM under COOP/COEP and renders single-row icon toolbar + resize grip + error below row", async () => {
    const projectId = "proj-webkit-wasm-webp";
    const threadId = "thread-webkit-wasm-webp";
    const screenshotDir = process.env.VISUAL_SCREENSHOT_DIR || "";
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
    }

    const previewMessage = {
      id: "wk-msg-match",
      threadId,
      projectId,
      authorSub: "owner-a",
      role: "assistant",
      partsJson: [
        {
          type: "tool-result",
          toolName: "build_spell_vfx",
          toolCallId: "tc-webkit-vfx-match",
          output: {
            kind: "data-vfxPreview",
            previewOnly: true,
            cardKey: "spell_web_wrap",
            battlefieldStudy: {
              version: 1,
              turn: 13,
              viewAs: "opponent",
              source: {
                cardId: "spell_web_wrap",
                name: "Web Wrap",
                description: "Return an enemy unit and a random enemy unit to your opponent's hand.",
                manaCost: 5,
                cardType: "SPELL",
              },
              players: [
                {
                  hero: { cardId: "hero_zara", name: "Zara", description: "", manaCost: 0, cardType: "HERO" },
                  units: [{ cardId: "minion_holdout_soldier", name: "Holdout Soldier", description: "", manaCost: 4, cardType: "MINION", hp: 4, maxHp: 6, attack: 2 }],
                  hp: 24,
                  maxHp: 30,
                  mana: 7,
                  maxMana: 7,
                  deckCount: 21,
                  graveyardCount: 2,
                },
                {
                  hero: { cardId: "hero_ascella_aeon", name: "Astella Aeon", description: "", manaCost: 0, cardType: "HERO" },
                  units: [
                    { cardId: "minion_forest_magistrate", name: "Forest Magistrate", description: "", manaCost: 6, cardType: "MINION", hp: 3, maxHp: 3, attack: 6 },
                    { cardId: "minion_darkshard_duelist", name: "Darkshard Duelist", description: "", manaCost: 7, cardType: "MINION", hp: 5, maxHp: 7, attack: 7 },
                  ],
                  hp: 20,
                  maxHp: 30,
                  mana: 2,
                  maxMana: 6,
                  deckCount: 21,
                  graveyardCount: 2,
                },
              ],
              hand: [{ cardId: "minion_reckless_hero", name: "Reckless Hero", description: "Blitz.", manaCost: 4, cardType: "MINION", attack: 3, hp: 3 }],
              handCount: 3,
              opponentHand: [
                { cardId: "minion_reckless_hero", name: "Reckless Hero", description: "Blitz.", manaCost: 4, cardType: "MINION", attack: 3, hp: 3 },
                { cardId: "minion_holdout_soldier", name: "Holdout Soldier", description: "", manaCost: 4, cardType: "MINION", attack: 2, hp: 6 },
                { cardId: "minion_sky_high_surveyor", name: "Sky High Surveyor", description: "", manaCost: 3, cardType: "MINION", attack: 2, hp: 2 },
              ],
              targetIds: [30, 31],
              departingIds: [30, 31],
            },
            particleHierarchySpec: {
              schemaVersion: "1.0",
              effectCategory: "SpellVfx",
              root: { name: "spell_web_wrap" },
              inlineTextures: [],
            },
          },
        },
        {
          type: "text",
          text: "Index Spark battlefield effect preview.",
        },
      ],
      status: "COMPLETE",
      createdAt: new Date(1_735_600_050_000).toISOString(),
    };

    const resetRes = await fetch("http://127.0.0.1:3206/__test/reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId,
        threadId,
        title: "Safari WebP Recording & Toolbar UX",
        initialMessages: [previewMessage],
      }),
    });
    expect(resetRes.ok).toBe(true);

    const wkBrowser = await webkit.launch({ args: [] });
    try {
      const setupMockAuthoringRoutes = async (wkPage: import("@playwright/test").Page) => {
        await wkPage.route("**/api/auth/session", (route) =>
          route.fulfill({
            json: {
              user: { name: "Alice Designer", email: "alice@spellsource.test" },
              token: { sub: "owner-a", accessToken: "tok-owner-a" },
              expires: "2099-01-01T00:00:00.000Z",
            },
          })
        );
        await wkPage.route("**/api/webgl/build**", (route) =>
          route.fulfill({
            json: {
              buildId: "webkit-e2e-build",
              productVersion: "4.0.60",
              baseUrl: "/mock-webgl/",
              loaderUrl: "/mock-webgl/loader.js",
              dataUrl: "/mock-webgl/build.data",
              frameworkUrl: "/mock-webgl/framework.js",
              codeUrl: "/mock-webgl/build.wasm",
            },
          })
        );
        await wkPage.route("**/mock-webgl/loader.js", (route) =>
          route.fulfill({
            contentType: "application/javascript",
            body: `window.createUnityInstance = async function(canvas, config, onProgress) {
              if (onProgress) onProgress(1);
              canvas.width = 320;
              canvas.height = 180;
              var ctx = canvas.getContext("2d");
              function paintFrame(seed) {
                if (!ctx) return;
                ctx.imageSmoothingEnabled = false;
                ctx.fillStyle = "#16192b";
                ctx.fillRect(0, 0, 320, 180);
                // Crisp pixel-art battlefield frame & Index Spark clusters
                ctx.fillStyle = "#2b3252";
                ctx.fillRect(16, 16, 288, 148);
                ctx.fillStyle = "#5eead4";
                ctx.fillRect(64 + (seed * 12), 82, 8, 8);
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(66 + (seed * 12), 84, 4, 4);
              }
              paintFrame(0);
              window.__mockPaintUnityFrame = paintFrame;
              window.__mockBridgeCommands = [];
              window.__mockUnityCastState = {
                ok: true,
                action: "get_game_state",
                hasGameController: true,
                currentRoute: 12,
                localPlayerId: 1,
                recordedAutoPlay: true,
                recordedCastPhase: "ready",
                recordedActionsIssued: 1,
                completedRecordedCasts: 0,
                localPlayer: { handCount: 3, battlefield: [] },
                opposingPlayer: { handCount: 2, battlefield: [] }
              };
              window.__spellsourceUnityGameState = window.__mockUnityCastState;
              return {
                SendMessage: function(_go, _method, json) {
                  try {
                    var parsed = JSON.parse(json);
                    window.__mockBridgeCommands.push(parsed);
                    if (parsed.action === "load_visual_snapshot" && parsed.serverGameMessage) {
                      var msg = parsed.serverGameMessage;
                      var viewer = msg.localPlayerId || 0;
                      var ents = (msg.gameState && msg.gameState.entities) || [];
                      var localHand = ents.filter(function(e) { return e.location && e.location.zone === "HAND" && e.owner === viewer; }).length;
                      var localBoard = ents.filter(function(e) { return e.location && e.location.zone === "BATTLEFIELD" && e.owner === viewer; });
                      var oppBoard = ents.filter(function(e) { return e.location && e.location.zone === "BATTLEFIELD" && e.owner !== viewer; });
                      window.__mockUnityCastState.localPlayerId = viewer;
                      window.__mockUnityCastState.recordedCastPhase = "idle";
                      window.__mockUnityCastState.localPlayer = { handCount: localHand, battlefield: localBoard };
                      window.__mockUnityCastState.opposingPlayer = { handCount: 2, battlefield: oppBoard };
                      window.__spellsourceHandLayout = {
                        count: localHand, left: 20, right: 280, bottom: 8, top: 72, width: canvas.width, height: canvas.height
                      };
                    } else if (parsed.action === "play_recorded_cast") {
                      window.__mockUnityCastState.recordedCastPhase = "ready";
                      window.__mockUnityCastState.recordedActionsIssued = 1;
                    }
                  } catch (_e) {}
                },
                Quit: async function() {}
              };
            };`,
          })
        );
      };

      // 1. Desktop Safari/WebKit context (1360x860 @ 2x DPR)
      // Simulate Apple macOS/iOS Safari ImageIO canvas behavior (where toDataURL("image/webp", 1)
      // lacks a lossless VP8L bitstream, unlike Linux WebKitGTK's system libwebp) so CI always
      // exercises the full COOP/COEP /static/wasm/webp_enc*.wasm -> VP8L ANMF pipeline end-to-end.
      const desktopCtx = await wkBrowser.newContext({
        baseURL: "http://127.0.0.1:3205",
        viewport: { width: 1360, height: 860 },
        deviceScaleFactor: 2,
      });
      await desktopCtx.addInitScript(() => {
        const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
        HTMLCanvasElement.prototype.toDataURL = function (type?: string, quality?: any) {
          if (type === "image/webp") {
            return origToDataURL.call(this, "image/png");
          }
          return origToDataURL.call(this, type, quality);
        };
      });
      const desktopPage = await desktopCtx.newPage();
      await setupMockAuthoringRoutes(desktopPage);

      const wasmRequests: string[] = [];
      desktopPage.on("response", (res) => {
        if (res.url().includes("/static/wasm/")) {
          wasmRequests.push(`${res.status()}:${res.headers()["cross-origin-resource-policy"] ?? ""}:${new URL(res.url()).pathname}`);
        }
      });

      await desktopPage.goto(`/authoring/${projectId}?threadId=${threadId}`);
      await expect(desktopPage.locator("[data-workshop-composer]")).toBeVisible({ timeout: 25_000 });

      // Verify COOP/COEP cross-origin isolation is active on /authoring in WebKit
      const isolated = await desktopPage.evaluate(() => window.crossOriginIsolated);
      expect(isolated).toBe(true);

      const playBtn = desktopPage.getByRole("button", { name: /Preview effect|Play/i }).first();
      await expect(playBtn).toBeVisible();
      await playBtn.click();

      const canvas = desktopPage.locator("#spellsource-authoring-unity-canvas");
      await expect(canvas).toBeVisible({ timeout: 15_000 });

      const effectReply = desktopPage.locator('[aria-label="Effect preview"]').first();
      const actionsRow = effectReply.locator('[role="group"][aria-label="Effect actions"]');
      await expect(actionsRow).toBeVisible();

      // Verify resize grip is restored on effect preview and works
      const grip = effectReply.locator('[aria-label="Resize match height"]');
      await expect(grip).toBeVisible();
      const frameBefore = (await effectReply.locator("canvas").boundingBox())!;
      await grip.focus();
      await desktopPage.keyboard.press("ArrowDown");
      await desktopPage.keyboard.press("ArrowDown");
      await desktopPage.keyboard.press("ArrowDown");
      const frameResized = (await effectReply.locator("canvas").boundingBox())!;
      expect(frameResized.height).toBeGreaterThan(frameBefore.height + 20);
      await desktopPage.keyboard.press("Enter");

      const preview = actionsRow.getByRole("combobox", {name:"Preview size"});
      const firstCanvas = await canvas.elementHandle();
      for (const [id, ratio] of [["portrait",390/844],["desktop",16/9]] as const) {
        await preview.selectOption(id);
        const box = (await canvas.boundingBox())!;
        expect(box.height).toBeLessThanOrEqual(desktopPage.viewportSize()!.height * .74 + 1);
        expect(box.width / box.height).toBeCloseTo(ratio, 2);
        expect(await canvas.evaluate((el, first) => el === first, firstCanvas)).toBe(true);
      }
      await preview.selectOption("");

      // Verify POV dropdown has no "POV" label and options are ["You", "Opponent"]
      const actionsText = await actionsRow.innerText();
      expect(actionsText).not.toContain("POV");
      expect(actionsText).not.toContain("Friend");
      expect(actionsText).not.toContain("Full screen");
      const povSelect = actionsRow.locator('select[aria-label="POV"]');
      await expect(povSelect).toBeVisible();
      const optionLabels = await povSelect.locator("option").allTextContents();
      expect(optionLabels).toEqual(["You", "Opponent"]);
      await expect(povSelect).toHaveValue("opponent");

      // Verify Record, Replay, and Full screen are icon-only and aligned on the exact same row
      const recordBtn = actionsRow.locator('[aria-label="Record battlefield"]');
      const replayBtn = actionsRow.locator('[aria-label="Replay effect"]');
      const fsBtn = actionsRow.getByTestId("match-fullscreen-toggle-btn");
      await expect(recordBtn).toHaveText("");
      await expect(replayBtn).toHaveText("");
      await expect(fsBtn).toHaveText("");

      const [povBox, recBox, repBox, fsBox] = await Promise.all([
        povSelect.boundingBox(),
        recordBtn.boundingBox(),
        replayBtn.boundingBox(),
        fsBtn.boundingBox(),
      ]);
      expect(Math.abs(recBox!.y - repBox!.y)).toBeLessThanOrEqual(2);
      expect(Math.abs(recBox!.y - fsBox!.y)).toBeLessThanOrEqual(2);
      expect(
        Math.abs(povBox!.y + povBox!.height / 2 - (recBox!.y + recBox!.height / 2))
      ).toBeLessThanOrEqual(4);

      if (screenshotDir) {
        await effectReply.screenshot({
          path: path.join(screenshotDir, "match-toolbar-desktop-webkit.png"),
        });
      }

      // Trigger a simulated recording error and verify it renders BELOW the toolbar row without splitting buttons
      await recordBtn.click();
      await desktopPage.evaluate(() => {
        const win = window as unknown as Record<string, any>;
        const canvasEl = document.querySelector("#spellsource-authoring-unity-canvas") as any;
        win.__mockUnityCastState.recordedCastPhase = "";
        canvasEl.__spellsourceBattlefieldTake.frame(0);
      });

      const errorAlert = effectReply.locator('[role="alert"]');
      await expect(errorAlert).toContainText("Unity could not report the current action.");
      const [recBoxErr, repBoxErr, fsBoxErr, errBox] = await Promise.all([
        recordBtn.boundingBox(),
        replayBtn.boundingBox(),
        fsBtn.boundingBox(),
        errorAlert.boundingBox(),
      ]);
      expect(Math.abs(recBoxErr!.y - repBoxErr!.y)).toBeLessThanOrEqual(2);
      expect(Math.abs(recBoxErr!.y - fsBoxErr!.y)).toBeLessThanOrEqual(2);
      expect(errBox!.y).toBeGreaterThanOrEqual(recBoxErr!.y + recBoxErr!.height - 1);

      if (screenshotDir) {
        await effectReply.screenshot({
          path: path.join(screenshotDir, "match-toolbar-error-desktop-webkit.png"),
        });
      }

      // Now record a real multi-frame battlefield cast in Safari/WebKit via WASM!
      const nativeHasLosslessVp8l = await desktopPage.evaluate(() => {
        const c = document.createElement("canvas");
        c.width = 4;
        c.height = 4;
        const url = c.toDataURL("image/webp", 1);
        if (!url.startsWith("data:image/webp;base64,")) return false;
        const raw = atob(url.slice("data:image/webp;base64,".length));
        return raw.slice(0, 4) === "RIFF" && raw.slice(8, 12) === "WEBP" && raw.slice(12, 16) === "VP8L";
      });
      // WebKit returns lossy VP8 WebP (or PNG on older Safari), never lossless VP8L — exercising WASM!
      expect(nativeHasLosslessVp8l).toBe(false);

      await desktopPage.evaluate(() => {
        const win = window as unknown as Record<string, any>;
        win.__mockUnityCastState.recordedCastPhase = "idle";
        win.__mockUnityCastState.recordedActionsIssued = 1;
      });
      await recordBtn.click();

      await desktopPage.evaluate(() => {
        const win = window as unknown as Record<string, any>;
        const canvasEl = document.querySelector("#spellsource-authoring-unity-canvas") as any;
        const take = canvasEl.__spellsourceBattlefieldTake;
        let idx = 0;
        win.__mockUnityCastState.recordedCastPhase = "ready";
        for (let i = 0; i < 3; i++) {
          win.__mockPaintUnityFrame(idx);
          take.frame(idx++);
        }
        win.__mockUnityCastState.recordedCastPhase = "cast";
        for (let i = 0; i < 5; i++) {
          win.__mockPaintUnityFrame(idx);
          take.frame(idx++);
        }
        win.__mockUnityCastState.recordedCastPhase = "impact";
        for (let i = 0; i < 4; i++) {
          win.__mockPaintUnityFrame(idx);
          take.frame(idx++);
        }
        win.__mockUnityCastState.recordedCastPhase = "reset";
        take.frame(idx++);
      });

      const downloadWebpLink = effectReply.locator('a[aria-label="Download WebP"]');
      await expect(downloadWebpLink).toBeVisible({ timeout: 15_000 });
      await expect(effectReply.locator('[role="alert"]')).toHaveCount(0);
      expect(wasmRequests.length).toBeGreaterThanOrEqual(1);
      expect(wasmRequests[0]).toMatch(/^200:same-origin:\/static\/wasm\/webp_enc(?:_simd)?\.wasm$/);

      // Inspect the generated animated WebP binary directly inside WebKit
      const webpSummary = await desktopPage.evaluate(async () => {
        const link = document.querySelector('a[aria-label="Download WebP"]') as HTMLAnchorElement;
        const resp = await fetch(link.href);
        const buf = await resp.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const ascii = (off: number, len: number) =>
          String.fromCharCode(...bytes.subarray(off, off + len));
        let anmfCount = 0;
        let vp8lCount = 0;
        const view = new DataView(buf);
        let offset = 12;
        while (offset + 8 <= bytes.length) {
          const tag = ascii(offset, 4);
          const size = view.getUint32(offset + 4, true);
          if (tag === "ANMF") {
            anmfCount++;
            const subTag = ascii(offset + 8 + 16, 4);
            if (subTag === "VP8L") vp8lCount++;
          }
          offset += 8 + size + (size & 1);
        }
        return {
          byteLength: bytes.byteLength,
          riff: ascii(0, 4),
          webp: ascii(8, 4),
          vp8x: ascii(12, 4),
          anmfCount,
          vp8lCount,
        };
      });
      expect(webpSummary).toMatchObject({
        riff: "RIFF",
        webp: "WEBP",
        vp8x: "VP8X",
        anmfCount: 12,
        vp8lCount: 12,
      });
      expect(webpSummary.byteLength).toBeGreaterThan(200);

      if (screenshotDir) {
        await effectReply.screenshot({
          path: path.join(screenshotDir, "match-toolbar-recorded-desktop-webkit.png"),
        });
      }
      await desktopCtx.close();

      // 2. Mobile Safari/WebKit context (390x844 @ 3x DPR) — verify single-row toolbar on narrow iPhone width!
      const mobileCtx = await wkBrowser.newContext({
        baseURL: "http://127.0.0.1:3205",
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        hasTouch: true,
        isMobile: true,
      });
      const mobilePage = await mobileCtx.newPage();
      await setupMockAuthoringRoutes(mobilePage);
      await mobilePage.goto(`/authoring/${projectId}?threadId=${threadId}`);
      await expect(mobilePage.locator("[data-workshop-composer]")).toBeVisible({ timeout: 25_000 });

      await mobilePage.getByRole("button", { name: /Preview effect|Play/i }).first().click();
      await expect(mobilePage.locator("#spellsource-authoring-unity-canvas")).toBeVisible({
        timeout: 15_000,
      });

      const mobReply = mobilePage.locator('[aria-label="Effect preview"]').first();
      const mobActions = mobReply.locator('[role="group"][aria-label="Effect actions"]');
      await expect(mobReply.locator('[aria-label="Resize match height"]')).toBeVisible();

      const [mobRecBox, mobRepBox, mobFsBox] = await Promise.all([
        mobActions.locator('[aria-label="Record battlefield"]').boundingBox(),
        mobActions.locator('[aria-label="Replay effect"]').boundingBox(),
        mobActions.getByTestId("match-fullscreen-toggle-btn").boundingBox(),
      ]);
      expect(Math.abs(mobRecBox!.y - mobRepBox!.y)).toBeLessThanOrEqual(2);
      expect(Math.abs(mobRecBox!.y - mobFsBox!.y)).toBeLessThanOrEqual(2);

      if (screenshotDir) {
        await mobReply.screenshot({
          path: path.join(screenshotDir, "match-toolbar-mobile-webkit.png"),
        });
      }
      await mobileCtx.close();
    } finally {
      await wkBrowser.close();
    }
  });
});
