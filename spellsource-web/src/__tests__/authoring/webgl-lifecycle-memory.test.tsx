import React, { act } from "react";
import { createRoot } from "react-dom/client";
import SpellsourceWebGLCanvas, {
  VfxAuthoring,
  BattlefieldAuthoring,
  resetUnityBrowserGuardsStateForTesting,
} from "../../components/webgl/SpellsourceWebGLCanvas";
import { resetSharedUnityBridgeController, UnityBridgeController } from "../../components/authoring/UnityBridgeController";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const MOCK_BUILD = {
  buildId: "4.0.49",
  productVersion: "4.0.49",
  baseUrl: "/webgl/",
  loaderUrl: "/webgl/build.loader.js",
  dataUrl: "/webgl/build.data",
  frameworkUrl: "/webgl/build.framework.js",
  codeUrl: "/webgl/build.wasm",
};

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("SpellsourceWebGLCanvas lifecycle serialization & memory safety", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetUnityBrowserGuardsStateForTesting();
    resetSharedUnityBridgeController();
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => MOCK_BUILD,
    })) as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete window.createUnityInstance;
    delete window.__spellsourceUnityInstance;
    resetUnityBrowserGuardsStateForTesting();
  });

  test("a visible effect uses display cadence and scrubbing during boot only keeps the latest seek", async () => {
    const bridge = new UnityBridgeController("vfx_preview");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const boot = deferred<{Quit: () => Promise<void>}>();
    window.createUnityInstance = jest.fn(() => boot.promise);
    try {
      for (const tick of [0, 15, 20, 7]) {
        await act(async () => {
          root.render(<VfxAuthoring controller={bridge} hierarchyJson='{"root":{"name":"Arc"}}'
            target="Floating Eye" spellCardId="spell_arc" simulationTime={tick / 60}/>);
        });
      }
      expect(window.__spellsourceUnityPerfState?.targetFps).toBe(60);
      const commands = bridge.getQueuedCommands();
      expect(commands.filter(c => c.action === "set_authoring_mode")).toEqual([
        expect.objectContaining({target: "Floating Eye", spellCardId: "spell_arc"}),
      ]);
      expect(commands.filter(c => c.action === "control_particles")).toEqual([
        expect.objectContaining({playbackAction: "simulate", simulationTime: 7 / 60}),
      ]);
    } finally {
      await act(async () => {
        root.unmount();
        boot.resolve({Quit: async () => {}});
      });
      container.remove();
    }
  });

  test("serializes Quit() before starting a second createUnityInstance() on remount", async () => {
    const quitGate = deferred<void>();
    const events: string[] = [];
    let bootCount = 0;

    window.createUnityInstance = jest.fn(async () => {
      const id = ++bootCount;
      events.push(`boot:${id}`);
      return {
        Quit: async () => {
          events.push(`quit-start:${id}`);
          if (id === 1) await quitGate.promise;
          events.push(`quit-end:${id}`);
        },
      };
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    let root = createRoot(container);
    try {
      await act(async () => {
        root.render(<SpellsourceWebGLCanvas layout="embedded" />);
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(events).toEqual(["boot:1"]);

      // Unmount first canvas while Quit() is still pending, then immediately mount a second canvas.
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await act(async () => {
        root.render(<SpellsourceWebGLCanvas layout="embedded" />);
      });
      await act(async () => {
        await Promise.resolve();
      });

      // Second WASM instance MUST NOT start until first Quit() finishes.
      expect(events).toEqual(["boot:1", "quit-start:1"]);

      await act(async () => {
        quitGate.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(events).toEqual(["boot:1", "quit-start:1", "quit-end:1", "boot:2"]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  test("waits for an in-flight createUnityInstance() to quit before allowing the next boot", async () => {
    const firstBoot = deferred<{ Quit: () => Promise<void> }>();
    const events: string[] = [];
    let calls = 0;

    window.createUnityInstance = jest.fn(() => {
      const id = ++calls;
      events.push(`create:${id}`);
      if (id === 1) return firstBoot.promise;
      return Promise.resolve({
        Quit: async () => {
          events.push(`quit:${id}`);
        },
      });
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    let root = createRoot(container);
    try {
      await act(async () => {
        root.render(<SpellsourceWebGLCanvas layout="embedded" />);
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(events).toEqual(["create:1"]);

      // Unmount while boot #1 is still in flight, then mount #2 immediately.
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await act(async () => {
        root.render(<SpellsourceWebGLCanvas layout="embedded" />);
      });
      await act(async () => {
        await Promise.resolve();
      });

      // Boot #2 must wait until boot #1 resolves and quits.
      expect(events).toEqual(["create:1"]);

      await act(async () => {
        firstBoot.resolve({
          Quit: async () => {
            events.push("quit:1");
          },
        });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(events).toEqual(["create:1", "quit:1", "create:2"]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  test("BattlefieldAuthoring reuses the same Unity instance when switching between effect preview and live match", async () => {
    const createMock = jest.fn(async () => ({
      Quit: jest.fn(async () => undefined),
      SendMessage: jest.fn(),
    }));
    window.createUnityInstance = createMock;

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <BattlefieldAuthoring
            live={false}
            serverGameMessage={{ gameState: { entities: [] } }}
          />
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(createMock).toHaveBeenCalledTimes(1);

      // Flip from board_preview (effect preview) to live_match on the same portal host.
      await act(async () => {
        root.render(
          <BattlefieldAuthoring
            live={true}
            matchId="match-1"
            playerKey="pk"
            playerSecret="ps"
            accessToken="tok"
          />
        );
      });
      await act(async () => {
        await Promise.resolve();
      });

      // Must NOT tear down and allocate a second WASM heap.
      expect(createMock).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  test("BattlefieldAuthoring invokes onReplayMatch once per Unity replay_requested bridge event", async () => {
    const onReplayMatch = jest.fn();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <BattlefieldAuthoring
            live={true}
            matchId="match-replay-1"
            playerKey="pk"
            playerSecret="ps"
            accessToken="tok"
            onReplayMatch={onReplayMatch}
          />
        );
      });
      await act(async () => {
        await Promise.resolve();
      });

      const win = window as unknown as {
        onUnityWebComponentBridgeEvent?: (payload: string) => void;
      };
      expect(typeof win.onUnityWebComponentBridgeEvent).toBe("function");

      await act(async () => {
        win.onUnityWebComponentBridgeEvent?.(
          JSON.stringify({ ok: true, type: "replay_requested", action: "replay_requested", reason: "end_game" })
        );
      });
      expect(onReplayMatch).toHaveBeenCalledTimes(1);

      // Unrelated telemetry event must NOT re-trigger replay
      await act(async () => {
        win.onUnityWebComponentBridgeEvent?.(
          JSON.stringify({ ok: true, type: "fps_tick", fps: 60 })
        );
      });
      expect(onReplayMatch).toHaveBeenCalledTimes(1);

      // A second explicit replay click triggers a second replay
      await act(async () => {
        win.onUnityWebComponentBridgeEvent?.(
          JSON.stringify({ ok: true, type: "replay_requested", action: "replay_requested", reason: "overwatch_menu" })
        );
      });
      expect(onReplayMatch).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
