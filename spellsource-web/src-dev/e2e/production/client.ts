import fs from "fs";
import http from "http";
import path from "path";
import { expect, test as base, type APIRequestContext, type Page, type WebSocket } from "@playwright/test";

function startLocalWebglStaticServer(buildRootDir: string): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
      const safeRel = path.normalize(urlPath).replace(/^(\.\.(\/|\\|$))+/, "").replace(/^\/+/, "");
      const fullPath = path.join(buildRootDir, safeRel);
      if (!fullPath.startsWith(path.resolve(buildRootDir)) || !fs.existsSync(fullPath)) {
        res.writeHead(404, { "access-control-allow-origin": "*" });
        res.end("Not found");
        return;
      }
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        res.writeHead(404, { "access-control-allow-origin": "*" });
        res.end("Not found");
        return;
      }

      const headers: Record<string, string | number> = {
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
        "content-length": stat.size,
      };
      if (fullPath.endsWith(".br")) {
        headers["content-encoding"] = "br";
      } else if (fullPath.endsWith(".gz")) {
        headers["content-encoding"] = "gzip";
      }

      if (fullPath.includes(".wasm")) {
        headers["content-type"] = "application/wasm";
      } else if (fullPath.includes(".js")) {
        headers["content-type"] = "application/javascript";
      } else {
        headers["content-type"] = "application/octet-stream";
      }

      res.writeHead(200, headers);
      fs.createReadStream(fullPath).pipe(res);
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind local WebGL static server"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function resolveLocalBuildFiles(buildDir: string, baseUrl: string) {
  const files = fs.readdirSync(path.join(buildDir, "Build"));
  const pick = (suffixes: string[]): string => {
    const found = files.find((f) => suffixes.some((s) => f.endsWith(s)));
    if (!found) {
      throw new Error(`Missing WebGL artifact matching ${suffixes.join(" | ")} in ${buildDir}/Build`);
    }
    return `${baseUrl}/Build/${found}`;
  };
  return {
    schemaVersion: 1,
    buildId: "local-webgl-4012",
    productVersion: "4.0.12",
    baseUrl: `${baseUrl}/`,
    loaderUrl: pick([".loader.js"]),
    dataUrl: pick([".data.br", ".data.gz", ".data"]),
    frameworkUrl: pick([".framework.js.br", ".framework.js.gz", ".framework.js"]),
    codeUrl: pick([".wasm.br", ".wasm.gz", ".wasm"]),
  };
}

/**
 * Helpers for driving the Unity WebGL client through playwright. The client
 * draws into a canvas, so it is driven by coordinates measured at the
 * 1440x810 viewport the production config sets, and observed through the
 * traffic and console output it produces.
 */

// The client sends graphql over fetch with a blob body that playwright does not
// expose, so operations are recognised from their response data keys instead.
export async function watchGraphQL(page: Page) {
  const seen: { key: string; data: any; at: number }[] = [];
  let origin = "";
  // Observe a clone inside the browser: Chromium can evict network response
  // bodies while loading the large Unity wasm/data files. This preserves the
  // browser's network path, including toxiproxy in the outage tests.
  await page.exposeBinding("__spellsourceObserveGraphQL", (_source, url: string, body: any) => {
    origin = new URL(url).origin;
    for (const key of Object.keys(body?.data ?? {})) {
      seen.push({ key, data: body.data[key], at: Date.now() });
    }
  });
  await page.addInitScript(() => {
    const originalFetch = window.fetch;
    window.fetch = async function (...args) {
      const response = await originalFetch.apply(this, args);
      if (response.url.includes("/graphql")) {
        void response.clone().json().then(body =>
          (window as any).__spellsourceObserveGraphQL(response.url, body)
        ).catch(() => {});
      }
      return response;
    };
  });
  return {
    seen,
    get origin() {
      return origin;
    },
    async waitFor(key: string, timeout: number, predicate: (data: any) => boolean = () => true, since = 0) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const match = seen.filter((s) => s.at >= since && s.key === key && predicate(s.data)).at(-1);
        if (match) return match.data;
        await page.waitForTimeout(250);
      }
      const keys = [...new Set(seen.map((s) => s.key))].join(", ") || "nothing";
      throw new Error(`no ${key} response within ${timeout}ms; saw ${keys}`);
    },
    clear() {
      seen.length = 0;
    },
  };
}

/** Console output from the Unity client, timestamped, for waiting on log lines. */
export function watchConsole(page: Page) {
  const lines: { type: string; text: string; at: number }[] = [];
  page.on("console", (m) => lines.push({ type: m.type(), text: m.text(), at: Date.now() }));
  return {
    lines,
    async waitFor(pattern: RegExp, timeout: number, since = 0) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const match = lines.find((l) => l.at >= since && pattern.test(l.text));
        if (match) return match;
        await page.waitForTimeout(100);
      }
      throw new Error(`no console line matching ${pattern} within ${timeout}ms`);
    },
    find(pattern: RegExp, since = 0) {
      return lines.find((l) => l.at >= since && pattern.test(l.text));
    },
  };
}

/** Every WebSocket the page opens, with open/close times and frame counts. */
export function watchSockets(page: Page) {
  const sockets: { ws: WebSocket; url: string; openedAt: number; closedAt?: number; framesReceived: number; lastFrameAt?: number }[] = [];
  page.on("websocket", (ws) => {
    if (new URL(ws.url()).pathname !== "/subscriptions") return;
    const entry = { ws, url: new URL(ws.url()).origin + new URL(ws.url()).pathname, openedAt: Date.now(), framesReceived: 0 } as (typeof sockets)[number];
    sockets.push(entry);
    ws.on("framereceived", () => {
      entry.framesReceived++;
      entry.lastFrameAt = Date.now();
    });
    ws.on("close", () => (entry.closedAt = Date.now()));
  });
  return {
    sockets,
    get live() {
      return sockets.filter((s) => !s.closedAt);
    },
    async waitForNewSocket(since: number, timeout: number) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const s = sockets.find((x) => x.openedAt >= since);
        if (s) return s;
        await page.waitForTimeout(100);
      }
      throw new Error(`no new websocket within ${timeout}ms`);
    },
  };
}

export async function waitForClient(page: Page) {
  // A hidden/absent loading indicator can be observed before hydration. The
  // session event is emitted by Unity itself after the runtime starts.
  await expect(page.locator("html")).toHaveAttribute("data-game-session", /.+/, { timeout: 120_000 });
  await expect(page.getByRole("progressbar")).toBeHidden({ timeout: 120_000 });
}

/**
 * Unity draws into a canvas with no DOM to wait on, and its screens take input
 * some unknown time after they are drawn. Repeat an interaction until the
 * network response it must produce shows up.
 */
export async function until<T>(act: () => Promise<void>, signal: () => Promise<T>, attempts = 12): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    await act();
    try {
      return await signal();
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

export async function currentGameId(request: APIRequestContext, origin: string, token: string): Promise<string | null> {
  const response = await request.post(`${origin}/graphql`, {
    data: { query: "{ isInMatch }" },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).data.isInMatch ?? null;
}

export interface UnityUiTargetSpec {
  name: string;
  parentName: string;
  label: string;
  fx: number;
  fy: number;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  interactable: boolean;
}

// Unity exposes the guest button before the responsive form finishes its first layout.
export async function clickGuest(page: Page) {
  let previous: UnityUiTargetSpec | undefined;
  await expect.poll(async () => {
    const guest = (await queryUnityUiTargets(page)).find(t => /play as guest/i.test(t.label));
    const stable = guest && previous && Math.abs(previous.fy-guest.fy)<0.001 && Math.abs(previous.fx-guest.fx)<0.001;
    previous = guest;
    return Boolean(stable);
  }, {intervals:[350],timeout:90000}).toBe(true);
  const box = (await page.locator("canvas").last().boundingBox())!;
  await page.mouse.click(box.x+box.width*previous!.fx,box.y+box.height*previous!.fy,{delay:100});
}

export const handLayout = (page: Page) => page.evaluate(() => (window as unknown as {
    __spellsourceHandLayout?: { count: number; expanded: boolean; bottom: number; top: number;
      left: number; right: number; width: number; height: number; hovered: number; descriptions: number; largeFaces: number; rows: number };
  }).__spellsourceHandLayout);

export async function queryUnityUiTargets(page: Page): Promise<UnityUiTargetSpec[]> {
  return page.evaluate(() => {
    const win = window as unknown as {
      __spellsourceUnityInstance?: { SendMessage?: (obj: string, method: string, arg: string) => void };
      __lastUnityWebComponentBridgeEvent?: { ok?: boolean; action?: string; uiTargets?: UnityUiTargetSpec[] } | string;
    };
    const inst = win.__spellsourceUnityInstance;
    if (!inst || typeof inst.SendMessage !== "function") return [];
    try {
      inst.SendMessage("UnityWebComponentBridge", "ExecuteBridgeCommandJson", JSON.stringify({ action: "get_ui_targets" }));
      const raw = win.__lastUnityWebComponentBridgeEvent;
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (parsed && parsed.ok && Array.isArray(parsed.uiTargets)) {
        return parsed.uiTargets.filter((t: UnityUiTargetSpec) => t.interactable && t.fx > 0.01 && t.fx < 0.99 && t.fy > 0.01 && t.fy < 0.99);
      }
    } catch {
      // Fall back to canvas coordinate heuristics if bridge is not ready yet
    }
    return [];
  });
}

export interface UnityInternalEntitySnapshot {
  id: number;
  cardId: string;
  name: string;
  description: string;
  cardType: string;
  entityType: string;
  rarity: string;
  owner: number;
  zone: string;
  zoneIndex: number;
  boardPosition: number;
  manaCost: number;
  baseManaCost: number;
  attack: number;
  baseAttack: number;
  hp: number;
  baseHp: number;
  maxHp: number;
  armor: number;
  durability: number;
  playable: boolean;
  taunt: boolean;
  divineShield: boolean;
  charge: boolean;
  rush: boolean;
  stealth: boolean;
  lifesteal: boolean;
  poisonous: boolean;
  windfury: boolean;
  battlecry: boolean;
  deathrattles: boolean;
  frozen: boolean;
  silenced: boolean;
  summoningSickness: boolean;
  cannotAttack: boolean;
  immune: boolean;
  destroyed: boolean;
  spriteNamed: string;
  hasCustomRuntimeSprite: boolean;
}

export interface UnityInternalPlayerSnapshot {
  playerId: number;
  playerEntityId: number | null;
  heroEntityId: number | null;
  heroCardId: string;
  heroName: string;
  hp: number;
  maxHp: number;
  armor: number;
  attack: number;
  mana: number;
  maxMana: number;
  lockedMana: number;
  heroPowerEntityId: number | null;
  heroPowerCardId: string;
  heroPowerName: string;
  heroPowerCost: number;
  heroPowerPlayable: boolean;
  weaponEntityId: number | null;
  weaponCardId: string;
  weaponAttack: number;
  weaponDurability: number;
  deckCount: number;
  handCount: number;
  battlefieldCount: number;
  graveyardCount: number;
  tombstoneStage: number;
  secretCount: number;
  hand: UnityInternalEntitySnapshot[];
  battlefield: UnityInternalEntitySnapshot[];
  graveyard: UnityInternalEntitySnapshot[];
  discover: UnityInternalEntitySnapshot[];
}

export interface UnityInternalGameStateSnapshot {
  ok: boolean;
  action: string;
  sceneName: string;
  authoringMode: string;
  hideMenuNavigation: boolean;
  graphqlUrl: string;
  authenticated: boolean;
  isClientReady: boolean;
  userId: string;
  username: string;
  sessionPhase: string;
  canSendGameActions: boolean;
  currentRoute: number;
  hasGameController: boolean;
  powerHistoryCount: number;
  powerHistoryHoverSummary?: string | null;
  selectedCommandEntityId: number;
  localPlayerId: number;
  turnNumber: number;
  turnState: string;
  isLocalPlayerTurn: boolean;
  progressState: string;
  turnCommandsEnabled: boolean;
  lastRequestId: string;
  isGameOver: boolean;
  localPlayerWon: boolean;
  winningPlayerId: number | null;
  totalEntityCount: number;
  localPlayer: UnityInternalPlayerSnapshot;
  opposingPlayer: UnityInternalPlayerSnapshot;
  legalActions: Array<{
    sourceEntityId: number;
    actionIndex: number | null;
    actionType: string;
    description: string;
    targetCount: number;
    choiceCount: number;
    targetActions?: Array<{
      targetEntityId: number;
      actionIndex: number;
    }>;
  }>;
  registeredDraftCardIds: string[];
  activeParticleSystemCount: number;
  activeParticleSystemNames: string[];
  activeParticleCount: number;
}

export async function queryUnityGameState(page: Page): Promise<UnityInternalGameStateSnapshot | null> {
  return page.evaluate(() => {
    const win = window as unknown as {
      __spellsourceUnityInstance?: { SendMessage?: (obj: string, method: string, arg: string) => void };
      __spellsourceUnityGameState?: UnityInternalGameStateSnapshot;
      __lastUnityWebComponentBridgeEvent?: UnityInternalGameStateSnapshot | string;
    };
    const inst = win.__spellsourceUnityInstance;
    if (!inst || typeof inst.SendMessage !== "function") return null;
    try {
      inst.SendMessage("UnityWebComponentBridge", "ExecuteBridgeCommandJson", JSON.stringify({ action: "get_game_state" }));
      if (win.__spellsourceUnityGameState?.ok) {
        return win.__spellsourceUnityGameState;
      }
      const raw = win.__lastUnityWebComponentBridgeEvent;
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (parsed && parsed.ok && parsed.action === "get_game_state") {
        return parsed as UnityInternalGameStateSnapshot;
      }
    } catch {
      // Bridge not ready yet
    }
    return null;
  });
}

/**
 * Play as Guest, then Single Player with the first starter deck, and return
 * once the client has connected to the created game.
 */
async function startGuestMatch(page: Page, graphql: Awaited<ReturnType<typeof watchGraphQL>>, touch: boolean,
  onAccountCreated: (origin: string, token: string) => void) {
  const click = async (fx: number, fy: number) => {
    const bounds = await page.locator("canvas").boundingBox();
    if (!bounds) throw new Error("The game canvas is not visible");
    const x = bounds.x + bounds.width * fx;
    const y = bounds.y + bounds.height * fy;
    if (touch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  };

  const created = await until(
    async () => {
      // A slow Android emulator may deliver the account response after the menu renders.
      // Do not repeat the guest tap on that menu (where it can hit Matchmaking).
      if (graphql.seen.some(event => event.key === "createAccount")) return;
      const targets = await queryUnityUiTargets(page);
      const guestTarget = targets.find(t => /guest/i.test(t.label) || /guest/i.test(t.name));
      if (guestTarget) {
        await click(guestTarget.fx, guestTarget.fy);
        return;
      }
      // The form is centered with a fixed pixel-art layout in Unity render pixels.
      // Account for the browser DPR cap instead of assuming a desktop viewport.
      const geometry = await page.locator("canvas").evaluate(canvas => ({
        width: (canvas as HTMLCanvasElement).width, height: (canvas as HTMLCanvasElement).height,
      }));
      const uiScale = Math.min(1, geometry.width / 800, geometry.height / 800);
      await click(0.499, 0.5 + 240 * uiScale / geometry.height);
    },
    () => graphql.waitFor("createAccount", 20_000)
  );
  const userId: string = created.userEntity.id;
  const token: string = created.accessToken.token;
  onAccountCreated(graphql.origin, token);

  // Canvas screens can be visible before accepting input. Retry the menu/deck
  // selection until the real game connection confirms that setup completed.
  const extractDeckButtons = (targets: UnityUiTargetSpec[]) =>
    targets
      .filter(
        t =>
          (/CellGroupViewsHolder|Holder\(Clone\)/i.test(`${t.parentName}/${t.name}`) ||
            (t.label.includes("•") && t.fy > 0.16)) &&
          !/back|menu|hamburger|edit|configure|play|choose|new|create|import|delete|dropdown|toggle|starter|standard|search|input/i.test(
            `${t.name} ${t.label}`
          )
      )
      .sort((a, b) => (Math.abs(a.fy - b.fy) > 0.04 ? a.fy - b.fy : a.fx - b.fx));

  await until(async () => {
    const geometry = await page.locator("canvas").evaluate(canvas => ({
      width: (canvas as HTMLCanvasElement).width, height: (canvas as HTMLCanvasElement).height,
      portrait: canvas.clientHeight > canvas.clientWidth,
    }));
    const uiScale = Math.min(1, geometry.width / 800, geometry.height / 800);

    const menuTargets = await queryUnityUiTargets(page);
    if (menuTargets.length > 0) {
      // Bridge UI targets are available: never use blind coordinates that could hit Matchmaking on portrait
      const cancelTarget = menuTargets.find(t => /^cancel$/i.test(t.label.trim()));
      if (cancelTarget) {
        await click(cancelTarget.fx, cancelTarget.fy);
        await page.waitForTimeout(600);
        const afterCancel = await queryUnityUiTargets(page);
        const backBtn = afterCancel.find(t => /^back$/i.test(t.name) || /^back$/i.test(t.label.trim()));
        if (backBtn) {
          await click(backBtn.fx, backBtn.fy);
          await page.waitForTimeout(600);
        }
        return;
      }

      const stillOnAuth = menuTargets.some(t => /play\s*as\s*guest|login\s*instead/i.test(`${t.name} ${t.label}`));
      if (stillOnAuth) {
        await page.waitForTimeout(500);
        return;
      }

      const singlePlayer = menuTargets.find(
        t =>
          (/single\s*player/i.test(t.label) || /^quick\s*play$/i.test(t.name)) &&
          !/matchmaking/i.test(`${t.name} ${t.label}`)
      );
      if (singlePlayer) {
        await click(singlePlayer.fx, singlePlayer.fy);
        const deadline = Date.now() + 4_000;
        while (Date.now() < deadline) {
          await page.waitForTimeout(400);
          if (extractDeckButtons(await queryUnityUiTargets(page)).length > 0) break;
        }
      }

      const deckTargets = await queryUnityUiTargets(page);
      const deckButtons = extractDeckButtons(deckTargets);
      if (deckButtons.length === 0) {
        await page.waitForTimeout(500);
        return;
      }
      await click(deckButtons[0].fx, deckButtons[0].fy);
      await page.waitForTimeout(800);

      const footerTargets = await queryUnityUiTargets(page);
      const playTarget = footerTargets.find(t => /^play$/i.test(t.label.trim()) || /^choose$/i.test(t.name));
      if (playTarget) {
        await click(playTarget.fx, playTarget.fy);
      }
      return;
    }

    // Legacy fallback when UI target bridge is absent
    await click(geometry.portrait ? 0.5 : 0.55,
      geometry.portrait ? 1 - 680 * uiScale / geometry.height : 0.25);
    await page.waitForTimeout(1_000);
    await click(205 * uiScale / geometry.width, geometry.portrait ? 0.22 : 0.37);
    await page.waitForTimeout(1_000);
    await click(1 - 90 * uiScale / geometry.width, 1 - 82 * uiScale / geometry.height);
  }, () => graphql.waitFor("connectToGame", 5_000, connected => connected === true), 18);
  await page.waitForTimeout(5_000); // let the mulligan render so the match is genuinely under way
  return { userId, token };
}

type DriveGuestIntoMatch = (page: Page, graphql: Awaited<ReturnType<typeof watchGraphQL>>, touch?: boolean)
  => Promise<{ userId: string; token: string }>;

export const test = base.extend<{ driveGuestIntoMatch: DriveGuestIntoMatch }>({
  page: async ({ page, baseURL }, use) => {
    const localBuildDir = process.env.SPELLSOURCE_LOCAL_WEBGL_DIR;
    let staticServer: { url: string; close: () => Promise<void> } | null = null;
    if (localBuildDir && fs.existsSync(path.join(localBuildDir, "Build"))) {
      if (baseURL && page.context().browser()?.browserType().name() === "chromium") {
        await page.context().grantPermissions(["local-network-access"], { origin: new URL(baseURL).origin });
      }
      staticServer = await startLocalWebglStaticServer(localBuildDir);
      const descriptor = resolveLocalBuildFiles(localBuildDir, staticServer.url);
      await page.context().route("**/api/webgl/build*", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(descriptor),
        })
      );
    }
    try {
      await use(page);
    } finally {
      if (staticServer) {
        await staticServer.close();
      }
    }
  },
  driveGuestIntoMatch: async ({ request }, use) => {
    const guests: { origin: string; token: string }[] = [];
    await use((page, graphql, touch = false) =>
      startGuestMatch(page, graphql, touch, (origin, token) => guests.push({ origin, token })));

    // Bot matches have no inactivity timeout. Release each new guest's match
    // even if an assertion failed, the tab closed, or setup stopped at mulligan.
    for (const { origin, token } of guests) {
      if (!await currentGameId(request, origin, token)) continue;
      const response = await request.post(`${origin}/graphql`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { query: "mutation { concedeGame }" },
      });
      expect(response.ok()).toBeTruthy();
      expect((await response.json()).data?.concedeGame).toBe(true);
      await expect.poll(() => currentGameId(request, origin, token)).toBeFalsy();
    }
  },
});
