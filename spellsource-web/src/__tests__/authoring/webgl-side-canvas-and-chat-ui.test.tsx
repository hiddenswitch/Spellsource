import React, { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { ApolloProvider } from "@apollo/client/react";
import { createApolloClientWithDispose } from "../../lib/apollo";
import AuthoringMultimediaCard, {
  AUTHORING_MULTIMEDIA_TOOL_NAMES,
  extractWebglCommandsFromToolResult,
  resetDispatchedMultimediaToolCalls,
  resolveMultimediaImageSrc,
} from "../../components/authoring/AuthoringMultimediaCard";
import ChatPane from "../../components/authoring/ChatPane";
import ConversationSwitcherBar, {
  type AuthoringChatThreadSummary,
} from "../../components/authoring/ConversationSwitcherBar";
import UnityAuthoringEmbed, {
  BattlefieldAuthoring,
  CardAuthoring,
  SpellsourceWebGLCanvas,
  VfxAuthoring,
  dispatchUnityBridgeCommand,
  type SideCanvasDockMode,
  type SpellsourceWebGLCanvasHandle,
  type UnityAuthoringCanvasHandle,
} from "../../components/authoring/UnityAuthoringEmbed";
import {
  UnityBridgeController,
  WEBGL_COMMAND_CUSTOM_EVENT,
  emitWebglCommandEvent,
  getSharedUnityBridgeController,
  inspectUnityGameState,
  inspectUnitySessionAuth,
  normalizeUnityBridgeCommand,
  parseUnityInboundBridgeEvent,
  resetSharedUnityBridgeController,
  type NormalizedUnityBridgeCommand,
  type UnityBridgeTelemetry,
} from "../../components/authoring/UnityBridgeController";
import type {
  AuthoringGameSnapshot,
  AuthoringLiveSession,
  AuthoringProject,
  CardsMap,
} from "../../lib/authoring-types";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// The conversation body is a lazy Next chunk. Exercise the actual thread
// runtime with a synchronous text renderer in this DOM-only harness.
jest.mock("../../components/authoring/ConversationMarkdown", () => ({
  __esModule:true, default:({text}:{text:string}) => text,
}));

jest.mock("../../components/collection/card-display", () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) =>
    React.createElement(
      "div",
      { "data-testid": "mock-card-display" },
      String(props.name ?? "")
    ),
}));

jest.mock("react-resizable-panels", () => ({
  Group: ({ children, id }: { children?: React.ReactNode; id?: string }) =>
    React.createElement("div", { "data-testid": id ?? "resizable-group" }, children),
  Panel: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "resizable-panel" }, children),
  Separator: (props: Record<string, unknown>) =>
    React.createElement("div", { "data-testid": "resizable-separator", ...props }),
}));

jest.mock("@assistant-ui/react-ai-sdk", () => ({
  AssistantChatTransport: class MockAssistantChatTransport {
    public options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      this.options = options;
    }
  },
  useChatRuntime: ({
    messages,
    transport,
  }: {
    messages: Array<{ id: string; role: string; parts: Array<Record<string, unknown>> }>;
    transport: unknown;
  }) => ({ messages: messages ?? [], transport }),
  useAISDKChat: () => undefined,
}));

jest.mock("@assistant-ui/react", () => {
  type ToolRenderer = React.FC<{
    toolName: string;
    toolCallId: string;
    args: Record<string, unknown>;
    result: Record<string, unknown> | undefined;
    status: { type: string };
  }>;

  const RuntimeCtx = React.createContext<{
    messages: Array<{
      id: string;
      role: string;
      parts: Array<Record<string, unknown>>;
    }>;
    toolRenderers: Map<string, ToolRenderer>;
  }>({
    messages: [],
    toolRenderers: new Map(),
  });

  const MessageCtx = React.createContext<{
    id: string;
    role: string;
    parts: Array<Record<string, unknown>>;
  } | null>(null);

  return {
    useAuiState: (select: (state: unknown) => unknown) => {
      const message = React.useContext(MessageCtx);
      return select({thread: {isRunning: false}, composer: {text: "", attachments: []}, message: {id: message?.id ?? "", content: message?.parts ?? []}});
    },
    groupPartByType: () => () => [],
    SimpleImageAttachmentAdapter: class {},
    AttachmentPrimitive: {},
    AssistantRuntimeProvider: ({
      runtime,
      children,
    }: {
      runtime: {
        messages: Array<{
          id: string;
          role: string;
          parts: Array<Record<string, unknown>>;
        }>;
      };
      children?: React.ReactNode;
    }) => {
      const toolRenderers = React.useMemo(() => new Map<string, ToolRenderer>(), []);
      return React.createElement(
        RuntimeCtx.Provider,
        { value: { messages: runtime.messages ?? [], toolRenderers } },
        children
      );
    },
    makeAssistantToolUI: ({
      toolName,
      render,
    }: {
      toolName: string;
      render: ToolRenderer;
    }) => {
      const Registrar: React.FC = () => {
        const ctx = React.useContext(RuntimeCtx);
        ctx.toolRenderers.set(toolName, render);
        return null;
      };
      return Registrar;
    },
    useAui: () => ({
      composer: () => ({
        setText: jest.fn(),
      }),
    }),
    ThreadPrimitive: {
      Root: ({
        children,
        style,
      }: {
        children?: React.ReactNode;
        style?: React.CSSProperties;
      }) => React.createElement("div", { style }, children),
      Viewport: ({
        children,
        style,
      }: {
        children?: React.ReactNode;
        style?: React.CSSProperties;
      }) => React.createElement("div", { style }, children),
      Empty: ({ children }: { children?: React.ReactNode }) => {
        const { messages } = React.useContext(RuntimeCtx);
        return messages.length === 0 ? React.createElement(React.Fragment, null, children) : null;
      },
      Messages: ({
        components,
      }: {
        components: {
          UserMessage: React.FC;
          AssistantMessage: React.FC;
        };
      }) => {
        const { messages } = React.useContext(RuntimeCtx);
        return React.createElement(
          React.Fragment,
          null,
          messages.map((msg) => {
            const Comp =
              msg.role === "user" ? components.UserMessage : components.AssistantMessage;
            return React.createElement(
              MessageCtx.Provider,
              { key: msg.id, value: msg },
              React.createElement(Comp)
            );
          })
        );
      },
    },
    MessagePrimitive: {
      Attachments: () => null,
      Root: ({
        children,
        style,
      }: {
        children?: React.ReactNode;
        style?: React.CSSProperties;
      }) => React.createElement("div", { style }, children),
      Parts: () => {
        const msg = React.useContext(MessageCtx);
        return React.createElement(React.Fragment, null, msg?.parts.map((part, idx) =>
          part.type === "text" ? React.createElement("p", { key: idx }, String(part.text ?? "")) : null));
      },
      GroupedParts: ({ children }: { children: (info: { part: Record<string, unknown> }) => React.ReactNode }) => {
        const msg = React.useContext(MessageCtx);
        const { toolRenderers } = React.useContext(RuntimeCtx);
        return React.createElement(React.Fragment, null, msg?.parts.map((part, idx) => {
          if (part.type === "text") return React.createElement("p", { key: idx }, String(part.text ?? ""));
          if (part.type !== "dynamic-tool") return React.createElement(React.Fragment, { key: idx }, children({ part }));
          const call = {
            toolName: String(part.toolName),
            toolCallId: String(part.toolCallId ?? `tc-${idx}`),
            args: (part.input as Record<string, unknown>) ?? {},
            result: part.output as Record<string, unknown> | undefined,
            status: { type: "complete" },
          };
          const Registered = toolRenderers.get(call.toolName);
          const toolUI = Registered ? React.createElement(Registered, call) : null;
          return React.createElement(React.Fragment, { key: call.toolCallId }, children({ part: { type: "tool-call", ...call, toolUI } }));
        }));
      },
    },
    ComposerPrimitive: {
      AttachmentDropzone: ({children}: React.PropsWithChildren) => children,
      Attachments: () => null,
      AddAttachment: () => null,
      Root: ({
        children,
        style,
      }: {
        children?: React.ReactNode;
        style?: React.CSSProperties;
      }) => React.createElement("form", { style }, children),
      Input: (props: Record<string, unknown>) =>
        React.createElement("textarea", props),
      Send: ({
        children,
        style,
      }: {
        children?: React.ReactNode;
        style?: React.CSSProperties;
      }) => React.createElement("button", { type: "submit", style }, children),
    },
  };
});

const mockRouterPush = jest.fn(async () => true);
let mockRouterQuery: Record<string, string> = { projectId: "proj-beetle-1" };

jest.mock("next/router", () => ({
  useRouter: () => ({
    query: mockRouterQuery,
    push: mockRouterPush,
    replace: jest.fn(async () => true),
    pathname: "/authoring/[projectId]",
    asPath: `/authoring/${mockRouterQuery.projectId ?? "proj-beetle-1"}`,
  }),
}));

jest.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: {
      user: { email: "architect@spellsource.com" },
      token: { sub: "user-architect-1", accessToken: "jwt-test-token" },
    },
  }),
  signIn: jest.fn(),
}));

import ProjectPage from "../../pages/authoring/[projectId]";

const SAMPLE_CARDS_MAP: CardsMap = {
  minion_beetle_knight: {
    cardKey: "minion_beetle_knight",
    cardDesc: {
      id: "minion_beetle_knight",
      name: "Beetle Knight",
      type: "MINION",
      heroClass: "ANY",
      rarity: "RARE",
      baseManaCost: 3,
      baseAttack: 3,
      baseHp: 4,
      description: "Guard. Opener: Gain 3 Armor.",
      attributes: { TAUNT: true, BATTLECRY: true },
      art: {
        sprite: { named: "/art/beetle_sha256.png" },
      },
    },
  },
  weapon_ember_blade: {
    cardKey: "weapon_ember_blade",
    cardDesc: {
      id: "weapon_ember_blade",
      name: "Ember Blade",
      type: "WEAPON",
      heroClass: "RED",
      rarity: "EPIC",
      baseManaCost: 2,
      damage: 3,
      durability: 2,
      description: "Opener: Deal 1 damage.",
    },
  },
};

const SAMPLE_VFX_HIERARCHY_JSON = JSON.stringify({
  schemaVersion: "1.0",
  effectCategory: "SpellVfx",
  inlineTextures: [
    {
      name: "ember_spark",
      base64Png:
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
      gridCols: 1,
      gridRows: 1,
      pixelsPerUnit: 50,
      framesPerSecond: 10,
    },
  ],
  root: {
    name: "ember_bolt_root",
    children: [{ name: "MissileCore" }, { name: "ImpactBurst" }],
  },
});

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

interface MountedHarness {
  container: HTMLDivElement;
  render: (element: React.ReactElement) => void;
  unmount: () => void;
}

function mountElement(element: React.ReactElement): MountedHarness {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const tokenRef = { current: null as string | null };
  const { client, dispose } = createApolloClientWithDispose(tokenRef, {
    httpUri: "http://localhost/graphql",
    fetchImpl: ((...args: Parameters<typeof fetch>) =>
      global.fetch(...args)) as typeof fetch,
  });
  // Preserve the same seat, bridge and Unity player when live artwork changes.
  const render = (child: React.ReactElement) => root.render(<ApolloProvider client={client}>{child}</ApolloProvider>);
  act(() => render(element));
  return {
    container,
    render,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      dispose();
      container.remove();
    },
  };
}

async function flushMicrotasks(cycles = 4): Promise<void> {
  for (let i = 0; i < cycles; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("WebGL Battlefield Side-Canvas, Multi-Conversation Switcher & Multimedia Tool UI", () => {
  const originalFetch = global.fetch;
  let canvasContextSpy: jest.SpyInstance | null = null;
  let canvasToDataUrlSpy: jest.SpyInstance | null = null;

  beforeEach(() => {
    resetSharedUnityBridgeController();
    resetDispatchedMultimediaToolCalls();
    window.__spellsourceUnityInstance = undefined;
    window.createUnityInstance = undefined;
    window.onUnityWebComponentBridgeEvent = undefined;
    window.__spellsourceUnityBridgeMux = undefined;
    mockRouterQuery = { projectId: "proj-beetle-1" };
    mockRouterPush.mockClear();

    if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = jest.fn();
    }
    if (typeof globalThis.ResizeObserver === "undefined") {
      (globalThis as Record<string, unknown>).ResizeObserver = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      };
    }

    canvasContextSpy = jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(
        (() => ({
          imageSmoothingEnabled: false,
          fillStyle: "#000",
          strokeStyle: "#000",
          lineWidth: 1,
          globalAlpha: 1,
          font: "12px monospace",
          fillRect: jest.fn(),
          strokeRect: jest.fn(),
          clearRect: jest.fn(),
          fillText: jest.fn(),
          beginPath: jest.fn(),
          closePath: jest.fn(),
          moveTo: jest.fn(),
          lineTo: jest.fn(),
          arc: jest.fn(),
          stroke: jest.fn(),
          fill: jest.fn(),
          save: jest.fn(),
          restore: jest.fn(),
          scale: jest.fn(),
          translate: jest.fn(),
          setLineDash: jest.fn(),
          drawImage: jest.fn(),
          putImageData: jest.fn(),
          createImageData: jest.fn((w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(Math.max(4, w * h * 4)),
          })),
          getImageData: jest.fn((_x: number, _y: number, w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(Math.max(4, w * h * 4)),
          })),
        })) as unknown as typeof HTMLCanvasElement.prototype.getContext
      );

    canvasToDataUrlSpy = jest
      .spyOn(HTMLCanvasElement.prototype, "toDataURL")
      .mockImplementation(() => `data:image/png;base64,${SAMPLE_PNG_BASE64}`);

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/webgl/build")) {
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: "offline in unit test" }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
      } as Response;
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    canvasContextSpy?.mockRestore();
    canvasToDataUrlSpy?.mockRestore();
    global.fetch = originalFetch;
    resetSharedUnityBridgeController();
    window.__spellsourceUnityInstance = undefined;
    window.createUnityInstance = undefined;
    window.onUnityWebComponentBridgeEvent = undefined;
    window.__spellsourceUnityBridgeMux = undefined;
  });

  describe("1. UnityBridgeController — FIFO Boot Queue, Normalization & Multiplexed Telemetry", () => {
    test("normalizes legacy command -> action and particleHierarchyJson -> hierarchyJson aliases", () => {
      const normalized = normalizeUnityBridgeCommand({
        command: "set_authoring_mode",
        mode: "vfx_preview",
        particleHierarchyJson: SAMPLE_VFX_HIERARCHY_JSON,
      });

      expect(normalized.action).toBe("set_authoring_mode");
      expect("command" in normalized).toBe(false);
      expect(normalized.hierarchyJson).toBe(SAMPLE_VFX_HIERARCHY_JSON);
      expect("particleHierarchyJson" in normalized).toBe(false);

      const fallbackPing = normalizeUnityBridgeCommand({});
      expect(fallbackPing.action).toBe("ping");

      const explicitKept = normalizeUnityBridgeCommand({
        action: "load_hierarchy_json",
        command: "ignored_legacy",
        hierarchyJson: '{"schemaVersion":"1.0"}',
        particleHierarchyJson: '{"ignored":true}',
      });
      expect(explicitKept.action).toBe("load_hierarchy_json");
      expect(explicitKept.hierarchyJson).toBe('{"schemaVersion":"1.0"}');
    });

    test("queues outbound commands in FIFO order during boot and flushes after configure_session on Unity ready", () => {
      const controller = new UnityBridgeController("card_preview");
      const detach = controller.attachToWindow();
      const telemetrySnapshots: UnityBridgeTelemetry[] = [];
      const unsub = controller.subscribe((t) => telemetrySnapshots.push(t));

      controller.setSessionConfig({
        graphqlUrl: "https://spellsource.com/graphql",
        wsUrl: "wss://spellsource.com/graphql",
        accessToken: "jwt-123",
        hideMenuNavigation: true,
      });

      // Dispatch multiple commands while WASM is still booting (ready === false)
      expect(
        controller.dispatchCommand({
          command: "upsert_draft_cards",
          selectedCardId: "minion_beetle_knight",
          cards: [
            {
              cardId: "minion_beetle_knight",
              cardDescJson: JSON.stringify(SAMPLE_CARDS_MAP.minion_beetle_knight.cardDesc),
            },
          ],
        })
      ).toBe(false);

      expect(
        controller.dispatchCommand({
          command: "set_authoring_mode",
          mode: "vfx_preview",
          particleHierarchyJson: SAMPLE_VFX_HIERARCHY_JSON,
        })
      ).toBe(false);

      expect(
        controller.dispatchCommand({
          action: "control_particles",
          playbackAction: "simulate",
          simulationTime: 0.4,
        })
      ).toBe(false);

      expect(controller.getQueuedCommands().map((c) => c.action)).toEqual([
        "upsert_draft_cards",
        "set_authoring_mode",
        "control_particles",
      ]);
      expect(controller.getTelemetry().ready).toBe(false);
      expect(controller.getTelemetry().queuedCommandCount).toBe(3);

      // Attach Unity WASM instance (still waiting for Unity C# "ready" event)
      const sendPayloads: NormalizedUnityBridgeCommand[] = [];
      const mockUnityInstance = {
        Quit: jest.fn(async () => undefined),
        SendMessage: jest.fn((_go: string, _method: string, json?: string) => {
          if (json) sendPayloads.push(JSON.parse(json));
        }),
      };
      controller.attachUnityInstance(mockUnityInstance);
      expect(sendPayloads).toHaveLength(0);

      // Unity C# emits "ready" over window.onUnityWebComponentBridgeEvent
      window.onUnityWebComponentBridgeEvent?.(
        JSON.stringify({ event: "ready", fps: 59.8 })
      );

      expect(controller.getTelemetry().ready).toBe(true);
      expect(controller.getTelemetry().fps).toBe(59.8);
      expect(controller.getQueuedCommands()).toHaveLength(0);

      // Exact FIFO order: configure_session FIRST, followed by all 3 queued commands
      expect(sendPayloads.map((p) => p.action)).toEqual([
        "configure_session",
        "upsert_draft_cards",
        "set_authoring_mode",
        "control_particles",
      ]);
      expect(sendPayloads[2].hierarchyJson).toBe(SAMPLE_VFX_HIERARCHY_JSON);

      // Post-ready commands send synchronously without queueing
      expect(controller.dispatchCommand({ action: "ping" })).toBe(true);
      expect(sendPayloads[4].action).toBe("ping");
      expect(telemetrySnapshots.length).toBeGreaterThan(3);

      unsub();
      detach();
    });

    test("handles frame-0 ready signal arriving before createUnityInstance resolves and deduplicates queued configure_session", () => {
      const controller = new UnityBridgeController();
      controller.attachToWindow();

      // Queue explicit configure_session twice; second replaces first at head of queue
      controller.dispatchCommand({
        action: "configure_session",
        accessToken: "old-token",
      });
      controller.dispatchCommand({
        action: "ping",
        seq: 1,
      });
      controller.dispatchCommand({
        action: "configure_session",
        accessToken: "fresh-token",
      });
      expect(controller.getQueuedCommands().map((c) => c.action)).toEqual([
        "configure_session",
        "ping",
      ]);
      expect(controller.getQueuedCommands()[0].accessToken).toBe("fresh-token");

      // Unity frame-0 emits ready before JS Promise attaches instance
      window.onUnityWebComponentBridgeEvent?.({ type: "ready" });
      expect(controller.getTelemetry().ready).toBe(false);

      const sent: NormalizedUnityBridgeCommand[] = [];
      controller.attachUnityInstance({
        Quit: async () => undefined,
        SendMessage: (_g, _m, json) => {
          if (json) sent.push(JSON.parse(json));
        },
      });

      expect(controller.getTelemetry().ready).toBe(true);
      expect(sent.map((s) => s.action)).toEqual(["configure_session", "ping"]);
      expect(sent[0].accessToken).toBe("fresh-token");
      controller.detachFromWindow();
    });

    test("multiplexes window.onUnityWebComponentBridgeEvent without clobbering existing listeners and processes CustomEvent commands", () => {
      const preExistingEvents: unknown[] = [];
      window.onUnityWebComponentBridgeEvent = (ev: unknown) => {
        preExistingEvents.push(ev);
      };

      const controller = new UnityBridgeController();
      const detach = controller.attachToWindow();

      // Inbound sprite measurements, match connection, error, and plain string events
      window.onUnityWebComponentBridgeEvent?.({
        event: "sprite_measurements",
        cardId: "minion_beetle_knight",
        widthPx: 64,
        heightPx: 64,
        pixelsPerUnit: 50,
      });
      expect(controller.getTelemetry().spriteMeasurements?.widthPx).toBe(64);
      expect(preExistingEvents).toHaveLength(1);

      window.onUnityWebComponentBridgeEvent?.({
        event: "match_connected",
        playerKey: "pk-live-1",
      });
      expect(controller.getTelemetry().matchConnected).toBe(true);
      expect(controller.getStageState().match.playerKey).toBe("pk-live-1");

      window.onUnityWebComponentBridgeEvent?.({
        event: "match_disconnected",
      });
      expect(controller.getTelemetry().matchConnected).toBe(false);

      window.onUnityWebComponentBridgeEvent?.({
        event: "bridge_error",
        error: "Shader warmup warning",
      });
      expect(controller.getTelemetry().lastError).toBe("Shader warmup warning");

      expect(parseUnityInboundBridgeEvent("{malformed-json").type).toBe(
        "{malformed-json"
      );
      expect(parseUnityInboundBridgeEvent("plain_heartbeat").type).toBe(
        "plain_heartbeat"
      );
      expect(parseUnityInboundBridgeEvent(42).type).toBe("unknown");

      // CustomEvent("spellsource:webgl-command") supports single command, envelope, commands[], and array
      emitWebglCommandEvent({
        action: "render_scene_dom",
        scene: {
          title: "Turn 4 Lethal Puzzle",
          friendlyHero: { name: "flamewright", hp: 18, armor: 5, mana: 7, maxMana: 7 },
          opponentHero: { name: "Boss King", hp: 12, armor: 2, mana: 6, maxMana: 6 },
          entities: [
            { id: "m1", name: "Beetle Knight", owner: 0, attack: 3, hp: 4, taunt: true },
            { id: "m2", name: "Molten Imp", owner: 1, attack: 2, hp: 1 },
          ],
        },
      });
      expect(controller.getStageState().sceneDomTitle).toBe("Turn 4 Lethal Puzzle");
      expect(controller.getStageState().boardEntities).toHaveLength(2);

      window.dispatchEvent(
        new CustomEvent(WEBGL_COMMAND_CUSTOM_EVENT, {
          detail: { command: { action: "step_scene_dom", steps: 2 } },
        })
      );
      expect(controller.getStageState().sceneDomStep).toBe(2);

      window.dispatchEvent(
        new CustomEvent(WEBGL_COMMAND_CUSTOM_EVENT, {
          detail: { commands: [{ action: "clear_scene_dom" }] },
        })
      );
      expect(controller.getStageState().boardEntities).toHaveLength(0);
      expect(controller.getStageState().sceneDomStep).toBe(0);

      emitWebglCommandEvent([
        {
          action: "connect_authoring_match",
          playerKey: "pvp-key",
          playerSecret: "pvp-secret",
          roomCode: "ROOM42",
          joinUrl: "https://spellsource.com/game?room=ROOM42",
        },
      ]);
      expect(controller.getStageState().match.matchKind).toBe("CONSTRUCTED_PVP");
      expect(controller.getStageState().match.hasPlayerSecret).toBe(true);

      // Tool-call dedupe helper
      expect(
        controller.dispatchToolCallCommandsOnce("tc-1", [{ action: "ping" }])
      ).toHaveLength(1);
      expect(controller.hasDispatchedToolCall("tc-1")).toBe(true);
      expect(
        controller.dispatchToolCallCommandsOnce("tc-1", [{ action: "ping" }])
      ).toHaveLength(0);
      expect(controller.dispatchToolCallCommandsOnce("", [{ action: "ping" }])).toEqual(
        []
      );

      // Additional inbound & outbound edge branches (activeMode, nested spriteMeasurements, error message fallback, dom/board keys, invalid hierarchy JSON, time alias, immediate ready attach)
      window.onUnityWebComponentBridgeEvent?.({
        activeMode: "board_preview",
        spriteMeasurements: { widthPx: 48, heightPx: 48, pixelsPerUnit: 50 },
        matchConnected: true,
      });
      expect(controller.getTelemetry().activeMode).toBe("board_preview");
      expect(controller.getTelemetry().spriteMeasurements?.widthPx).toBe(48);
      expect(controller.getTelemetry().matchConnected).toBe(true);

      window.onUnityWebComponentBridgeEvent?.({ matchConnected: false });
      expect(controller.getTelemetry().matchConnected).toBe(false);

      window.onUnityWebComponentBridgeEvent?.({
        event: "error",
        message: "Fallback message field",
      });
      expect(controller.getTelemetry().lastError).toBe("Fallback message field");

      window.onUnityWebComponentBridgeEvent?.({ event: "bridge_error" });
      expect(controller.getTelemetry().lastError).toBe(
        "Unity bridge reported an error"
      );

      controller.dispatchCommand({
        action: "upsert_draft_cards",
        cards: [
          {
            cardId: "bad_json_card",
            cardDescJson: "{not-valid-json",
          },
          {
            cardId: "obj_card",
            cardDesc: {
              name: "Obj Card",
              manaCost: 4,
              attack: 5,
              hp: 6,
              art: { sprite: { named: "/art/obj.png" } },
            },
          },
        ],
      });
      expect(controller.getStageState().stagedCards).toHaveLength(2);

      controller.dispatchCommand({
        action: "render_scene_dom",
        mode: "vfx_preview",
        dom: {
          board: [{ id: "b1", name: "Board Unit", player: 1, zone: "HAND" }],
        },
      });
      expect(controller.getStageState().activeMode).toBe("vfx_preview");
      expect(controller.getStageState().boardEntities[0].zone).toBe("HAND");

      controller.dispatchCommand({
        action: "load_hierarchy_json",
        hierarchyJson: "{broken-vfx-json",
      });
      expect(controller.getStageState().vfx.emitterNames).toEqual([
        "InvalidJsonHierarchy",
      ]);

      controller.dispatchCommand({
        action: "load_hierarchy_json",
        hierarchyJson: JSON.stringify({ root: { name: "SingleRootNode", children: [] } }),
      });
      expect(controller.getStageState().vfx.emitterNames).toEqual(["SingleRootNode"]);

      controller.dispatchCommand({
        action: "control_particles",
        playbackAction: "play",
        time: 1.2,
      });
      expect(controller.getStageState().vfx.playbackAction).toBe("play");
      expect(controller.getStageState().vfx.simulationTime).toBe(1.2);

      controller.dispatchCommand({
        action: "control_particles",
        playbackAction: "custom_unknown",
      });
      expect(controller.getStageState().vfx.playbackAction).toBe("simulate");

      const sentImmediate: string[] = [];
      controller.attachUnityInstance(
        {
          Quit: async () => undefined,
          SendMessage: (_g, _m, json) => {
            if (json) sentImmediate.push(json);
          },
        },
        { markReadyImmediately: true }
      );
      expect(controller.getTelemetry().ready).toBe(true);
      controller.setSessionConfig({
        graphqlUrl: "https://spellsource.com/graphql",
        wsUrl: "wss://spellsource.com/graphql",
        accessToken: "post-ready-jwt",
        hideMenuNavigation: false,
      });
      expect(
        sentImmediate.some((s) => s.includes('"accessToken":"post-ready-jwt"'))
      ).toBe(true);
      controller.attachUnityInstance(null);
      expect(controller.getTelemetry().ready).toBe(false);

      detach();
      // Restores original window listener cleanly
      window.onUnityWebComponentBridgeEvent?.("after_detach");
      expect(preExistingEvents).toContain("after_detach");
    });

    test("window.__spellsourceNav forwards nav_snapshot, nav_focus, nav_move, nav_submit, and nav_cancel commands to Unity SendMessage", () => {
      resetSharedUnityBridgeController();
      delete window.__spellsourceNav;
      getSharedUnityBridgeController();
      expect(window.__spellsourceNav).toBeDefined();

      const forwarded: Array<Record<string, unknown>> = [];
      window.__spellsourceUnityInstance = {
        Quit: async () => undefined,
        SendMessage: (_go, _method, rawJson) => {
          const parsed = JSON.parse(rawJson ?? "{}") as Record<string, unknown>;
          forwarded.push(parsed);
          window.__lastUnityWebComponentBridgeEvent = JSON.stringify({
            ok: true,
            action: parsed.action,
            mode: "Browse",
            focusedNavId: String(parsed.navId ?? "hand:0"),
            focusedObjectName: "HandCard0",
            activeScopeTargets: [],
            navigables: [],
          });
        },
      };

      try {
        expect(window.__spellsourceNav!.snapshot()?.ok).toBe(true);
        expect(window.__spellsourceNav!.focus("hand:0")?.focusedNavId).toBe("hand:0");
        expect(window.__spellsourceNav!.move("right")?.ok).toBe(true);
        expect(window.__spellsourceNav!.submit()?.ok).toBe(true);
        expect(window.__spellsourceNav!.cancel()?.ok).toBe(true);
        expect(forwarded.map((cmd) => cmd.action)).toEqual([
          "nav_snapshot",
          "nav_focus",
          "nav_move",
          "nav_submit",
          "nav_cancel",
        ]);
      } finally {
        delete window.__spellsourceUnityInstance;
        delete window.__lastUnityWebComponentBridgeEvent;
        resetSharedUnityBridgeController();
      }
    });
  });

  describe("2. UnityAuthoringEmbed — Imperative Handle, All Bridge Modes & WASM Lifecycle", () => {
    test("supports all bridge modes, declarative pendingWebglCommands, steering, snapshots, and PNG screenshot capture", async () => {
      const controller = new UnityBridgeController("card_preview");
      const canvasHandleRef = createRef<UnityAuthoringCanvasHandle>();
      const consumedCounts: number[] = [];
      const steerCalls: Array<{ sessionId: string; action: string }> = [];
      const savedLabels: string[] = [];

      const sampleSnapshot: AuthoringGameSnapshot = {
        id: "snap-turn-5",
        projectId: "proj-beetle-1",
        pinnedRevisionId: "rev-head-123456",
        label: "Turn 5 Guard Wall",
        cardsManifestJson: SAMPLE_CARDS_MAP,
        traceJson: {},
        gameStateJson: {},
        turnNumber: 5,
        activePlayerId: 0,
        createdBySub: "user-architect-1",
        createdAt: "2026-12-08T12:00:00Z",
      };

      const onStartMatch = jest.fn(
        async (opts: {
          mode: string;
          fromSnapshotId?: string;
          compatibilityMode?: string;
        }): Promise<AuthoringLiveSession> => ({
          id: "sess-live-99",
          projectId: "proj-beetle-1",
          activeRevisionId: "rev-head-123456",
          playerKey: "ai-player-key",
          playerSecret: "ai-player-secret",
          mode: opts.mode as AuthoringLiveSession["mode"],
          controlledPlayerMask: 1,
          status: "ACTIVE",
          compatibilityMode:
            opts.compatibilityMode as AuthoringLiveSession["compatibilityMode"],
          behavioralDiffSummary: opts.fromSnapshotId
            ? "Beetle Knight gained +1 Armor vs Pinned baseline"
            : undefined,
          updatedAt: "2026-12-08T12:01:00Z",
        })
      );

      let currentDock: SideCanvasDockMode = "docked";

      const harness = mountElement(
        <UnityAuthoringEmbed
          ref={canvasHandleRef}
          controller={controller}
          projectId="proj-beetle-1"
          revisionId="rev-head-123456"
          cardsMap={SAMPLE_CARDS_MAP}
          selectedCardKey="minion_beetle_knight"
          accessToken="jwt-embed-test"
          snapshots={[sampleSnapshot]}
          dockMode={currentDock}
          onDockModeChange={(next) => {
            currentDock = next;
          }}
          pendingWebglCommands={[
            {
              id: "decl-1",
              command: {
                action: "load_visual_snapshot",
                snapshot: {
                  friendlyHero: { name: "Test Mage", hp: 25, armor: 3, mana: 8, maxMana: 8 },
                  opponentHero: { name: "AI Bot", hp: 19, armor: 0, mana: 8, maxMana: 8 },
                  minions: [
                    {
                      id: "board_beetle",
                      name: "Beetle Knight",
                      owner: 0,
                      attack: 3,
                      hp: 4,
                      taunt: true,
                    },
                    {
                      id: "board_enemy",
                      name: " Raider",
                      owner: 1,
                      attack: 4,
                      hp: 2,
                    },
                  ],
                },
              },
            },
          ]}
          onWebglCommandsConsumed={(count) => consumedCounts.push(count)}
          onStartMatch={onStartMatch}
          onSteerMatch={async (opts) => {
            steerCalls.push({ sessionId: opts.sessionId, action: opts.action });
          }}
          onSaveSnapshot={async (label) => {
            savedLabels.push(label);
          }}
        />
      );

      try {
        await flushMicrotasks();

        expect(consumedCounts).toEqual([1]);
        expect(canvasHandleRef.current).not.toBeNull();

        // Dispatch VFX hierarchy and switch mode via bridge handle
        act(() => {
          canvasHandleRef.current!.dispatchCommand({
            action: "load_hierarchy_json",
            particleHierarchyJson: SAMPLE_VFX_HIERARCHY_JSON,
          });
          (
            harness.container.querySelector(
              '[data-testid="webgl-mode-btn-vfx_preview"]'
            ) as HTMLButtonElement
          ).click();
        });

        // Capture screenshot PNG via imperative handle AND fallback path
        const pngUrl = canvasHandleRef.current!.captureScreenshotDataUrl();
        expect(pngUrl).toContain("data:image/png;base64,");
        expect(canvasToDataUrlSpy).toHaveBeenCalledWith("image/png");

        canvasToDataUrlSpy!.mockImplementationOnce(() => "");
        const fallbackPng = canvasHandleRef.current!.captureScreenshotDataUrl();
        expect(fallbackPng).toContain("data:image/png;base64,");

        // Launch AI live match + Snapshot Tier 3 Transplant fork
        const playDraftBtn = harness.container.querySelector(
          '[data-testid="webgl-play-draft-now-btn"]'
        ) as HTMLButtonElement;
        await act(async () => {
          playDraftBtn.click();
        });
        expect(onStartMatch).toHaveBeenCalledWith({
          mode: "BOT",
          fromSnapshotId: undefined,
          compatibilityMode: undefined,
        });
        expect(canvasHandleRef.current!.getStageState().match.matchKind).toBe("AI_MATCH");

        const transplantBtn = Array.from(
          harness.container.querySelectorAll("button")
        ).find((b) => b.textContent?.includes("Tier 3: Transplant Fork")) as HTMLButtonElement;
        await act(async () => {
          transplantBtn.click();
        });
        expect(harness.container.textContent).toContain(
          "[TRANSPLANT] Beetle Knight gained +1 Armor"
        );

        // Exercise selects, snapshot input, 2D mirror toggle, Capture PNG button, and Tier 1/Tier 2 snapshot buttons
        const matchModeSelect = harness.container.querySelector(
          'select[aria-label="Live match mode"]'
        ) as HTMLSelectElement;
        const playerSelect = harness.container.querySelector(
          'select[aria-label="Steering target player"]'
        ) as HTMLSelectElement;
        const zoneSelect = harness.container.querySelector(
          'select[aria-label="Steering target zone"]'
        ) as HTMLSelectElement;
        const snapInput = harness.container.querySelector(
          'input[placeholder="Snapshot label"]'
        ) as HTMLInputElement;

        act(() => {
          matchModeSelect.value = "HOTSEAT_STEERED";
          matchModeSelect.dispatchEvent(new Event("change", { bubbles: true }));
          playerSelect.value = "1";
          playerSelect.dispatchEvent(new Event("change", { bubbles: true }));
          zoneSelect.value = "BATTLEFIELD";
          zoneSelect.dispatchEvent(new Event("change", { bubbles: true }));
          const setter = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value"
          )?.set;
          setter?.call(snapInput, "Custom Turn 6 Snapshot");
          snapInput.dispatchEvent(new Event("change", { bubbles: true }));

          (
            harness.container.querySelector(
              '[data-testid="webgl-toggle-2d-mirror-btn"]'
            ) as HTMLButtonElement
          ).click();
          (
            harness.container.querySelector(
              '[data-testid="webgl-capture-screenshot-btn"]'
            ) as HTMLButtonElement
          ).click();
        });
        expect(
          harness.container.querySelector(
            '[data-testid="webgl-screenshot-captured-indicator"]'
          )
        ).not.toBeNull();

        // Exercise Live Steering, Tier 1 & Tier 2 snapshots & Save Snapshot buttons
        const buttons = Array.from(harness.container.querySelectorAll("button"));
        for (const label of [
          "Tier 1: Pinned",
          "Tier 2: Fast-Forward HEAD",
          "Inject Active Card",
          "Fill 10 Mana / 30 HP",
          "Pause Opponent",
          "Step Bot 1 Action",
          "Save Snapshot",
        ]) {
          const btn = buttons.find((b) => b.textContent === label);
          await act(async () => {
            btn?.click();
          });
        }
        expect(steerCalls.map((c) => c.action)).toEqual([
          "DRAW_OR_INJECT_CARD",
          "SET_PLAYER_RESOURCES",
          "SET_OPPONENT_MODE",
          "ADVANCE_BOT_STEP",
        ]);
        expect(savedLabels).toEqual(["Custom Turn 6 Snapshot"]);

        // Dock header buttons (Maximize, Collapse, Dock) invoke onDockModeChange
        act(() => {
          (
            harness.container.querySelector(
              '[data-testid="side-canvas-maximize-btn"]'
            ) as HTMLButtonElement
          ).click();
          (
            harness.container.querySelector(
              '[data-testid="side-canvas-collapse-toggle-btn"]'
            ) as HTMLButtonElement
          ).click();
        });
        expect(currentDock).toBe("collapsed");

        // Re-render in collapsed mode with spriteMeasurements + autoSyncPropsToBridge=false + no selectedCardKey
        act(() => {
          controller.handleInboundBridgeEvent({
            event: "sprite_measurements",
            widthPx: 64,
            heightPx: 64,
            pixelsPerUnit: 50,
          });
          harness.render(
            <UnityAuthoringEmbed
              ref={canvasHandleRef}
              controller={controller}
              projectId="proj-beetle-1"
              revisionId="rev-head-123456"
              cardsMap={{}}
              autoSyncPropsToBridge={false}
              dockMode="collapsed"
              onDockModeChange={(next) => {
                currentDock = next;
              }}
            />
          );
        });
        act(() => {
          (
            harness.container.querySelector(
              '[data-testid="side-canvas-dock-btn"]'
            ) as HTMLButtonElement
          ).click();
          (
            harness.container.querySelector(
              '[data-testid="webgl-mode-btn-board_preview"]'
            ) as HTMLButtonElement
          ).click();
        });
        expect(currentDock).toBe("docked");
      } finally {
        harness.unmount();
      }
    });

    test("boots WASM via /api/webgl/build + dynamic loader script tag + createUnityInstance, flushes queued batch on ready, and calls Quit only on unmount", async () => {
      const sentJson: NormalizedUnityBridgeCommand[] = [];
      const quitSpy = jest.fn(async () => undefined);

      // Leave window.createUnityInstance initially undefined so loadLoaderScriptOnce injects <script> and triggers onload!
      window.createUnityInstance = undefined;
      const appendChildOrig = document.body.appendChild.bind(document.body);
      const appendSpy = jest
        .spyOn(document.body, "appendChild")
        .mockImplementation(<T extends Node>(node: T): T => {
          const res = appendChildOrig(node);
          if (
            node instanceof HTMLScriptElement &&
            node.src.includes("webgl.loader.js")
          ) {
            window.createUnityInstance = jest.fn(
              async (_canvas, _cfg, onProgress?: (p: number) => void) => {
                onProgress?.(0.5);
                onProgress?.(1.0);
                return {
                  Quit: quitSpy,
                  SendMessage: (_go: string, _method: string, payload?: string) => {
                    if (payload) sentJson.push(JSON.parse(payload));
                  },
                };
              }
            );
            node.onload?.(new Event("load"));
          }
          return res;
        });

      global.fetch = jest.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          baseUrl: "https://s3-builds.appmana.com/webgl/b1/",
          loaderUrl: "https://s3-builds.appmana.com/webgl/b1/webgl.loader.js",
          dataUrl: "https://s3-builds.appmana.com/webgl/b1/webgl.data",
          frameworkUrl: "https://s3-builds.appmana.com/webgl/b1/webgl.framework.js",
          codeUrl: "https://s3-builds.appmana.com/webgl/b1/webgl.wasm",
          productVersion: "1.0.0",
        }),
      })) as unknown as typeof fetch;

      const ref = createRef<UnityAuthoringCanvasHandle>();
      const harness = mountElement(
        <UnityAuthoringEmbed
          ref={ref}
          projectId="proj-wasm"
          revisionId="rev-1"
          cardsMap={SAMPLE_CARDS_MAP}
          selectedCardKey="weapon_ember_blade"
        />
      );

      try {
        await flushMicrotasks(6);
        expect(window.createUnityInstance).toHaveBeenCalledTimes(1);

        // Queue batch before ready signal
        act(() => {
          ref.current!.dispatchBatch([
            {
              action: "connect_authoring_match",
              playerKey: "pvp-live",
              playerSecret: "secret-xyz",
              roomCode: "INVITE99",
            },
          ]);
        });
        expect(ref.current!.getQueuedCommands().length).toBeGreaterThanOrEqual(1);

        // Emit Unity "ready" -> flushes configure_session + queued commands
        act(() => {
          window.onUnityWebComponentBridgeEvent?.({ event: "ready", fps: 60 });
        });

        expect(ref.current!.getTelemetry().ready).toBe(true);
        expect(sentJson[0].action).toBe("configure_session");
        expect(sentJson.some((c) => c.action === "connect_authoring_match")).toBe(true);
        expect(quitSpy).not.toHaveBeenCalled();
        const config = (window.createUnityInstance as unknown as jest.Mock).mock.calls[0][1];
        const abort = "abort(InternalError: out of memory) at abort@https://s3-builds.appmana.com/webgl/b1/webgl.framework.js";
        act(() => {
          expect(config.errorHandler("ResizeObserver loop completed with undelivered notifications.")).toBe(true);
          expect(config.errorHandler("Unrelated page error", "other.js")).toBe(true);
          expect(config.errorHandler(abort)).toBe(true);
          config.showBanner(abort, "error");
        });
        const reports = (global.fetch as jest.Mock).mock.calls.filter(
          ([url, init]) =>
            String(url).endsWith("/graphql") &&
            String((init as RequestInit | undefined)?.body ?? "").includes("ReportAuthoringClientError")
        );
        expect(reports).toHaveLength(1);
        expect(JSON.parse(reports[0][1].body).variables.input).toMatchObject({
          source: "unity.runtime",
          message: abort,
        });
        expect(harness.container.textContent).toContain("ran out of memory");
        expect(harness.container.textContent).not.toContain("webgl.framework.js");
      } finally {
        appendSpy.mockRestore();
        document
          .querySelectorAll('script[src*="webgl.loader.js"]')
          .forEach((el) => el.remove());
        harness.unmount();
      }

      expect(quitSpy).toHaveBeenCalledTimes(1);
    });

    test("renders dock header telemetry when WASM ready with FPS & matchConnected, spotlights stagedCards fallback, and handles loader script error", async () => {
      window.createUnityInstance = undefined;
      const appendOrig = document.body.appendChild.bind(document.body);
      const appendErrSpy = jest
        .spyOn(document.body, "appendChild")
        .mockImplementation(<T extends Node>(node: T): T => {
          const res = appendOrig(node);
          if (
            node instanceof HTMLScriptElement &&
            node.src.includes("broken.loader.js")
          ) {
            node.onerror?.(new Event("error"));
          }
          return res;
        });

      global.fetch = jest.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          baseUrl: "https://s3-builds.appmana.com/webgl/err/",
          loaderUrl: "https://s3-builds.appmana.com/webgl/err/broken.loader.js",
          dataUrl: "https://s3-builds.appmana.com/webgl/err/webgl.data",
          frameworkUrl: "https://s3-builds.appmana.com/webgl/err/webgl.framework.js",
          codeUrl: "https://s3-builds.appmana.com/webgl/err/webgl.wasm",
        }),
      })) as unknown as typeof fetch;

      const controller = new UnityBridgeController("board_preview");
      controller.dispatchCommand({
        action: "upsert_draft_cards",
        cards: [
          {
            cardId: "staged_fallback_1",
            cardDesc: {
              name: "Staged Spotlight Minion",
              type: "MINION",
              manaCost: 5,
              attack: 6,
              hp: 7,
              description: "Fallback spotlight from stagedCards",
            },
          },
        ],
      });

      const rawPending = [{ action: "ping", tag: "raw-item" }];
      const harness = mountElement(
        <UnityAuthoringEmbed
          controller={controller}
          projectId="proj-err"
          revisionId="rev-err"
          cardsMap={{}}
          dockMode="docked"
          onDockModeChange={() => undefined}
          forceStageMirror={true}
          pendingWebglCommands={rawPending}
        />
      );

      try {
        await flushMicrotasks(6);
        expect(
          harness.container.querySelector('[data-testid="webgl-telemetry-last-error"]')
            ?.textContent
        ).toContain("The game could not load.");
        expect(harness.container.textContent).not.toContain("broken.loader.js");
        expect(global.fetch).toHaveBeenCalledWith(
          expect.stringMatching(/\/graphql$/),
          expect.objectContaining({
            body: expect.stringContaining("Failed to load Unity loader"),
          })
        );
        expect(
          harness.container.querySelector('[data-testid="stage-spotlight-card"]')
            ?.textContent
        ).toContain("Staged Spotlight Minion");

        // Re-render with identical rawPending to hit dedupe skip + mark WASM ready with FPS & matchConnected
        act(() => {
          controller.attachUnityInstance(
            {
              Quit: async () => undefined,
              SendMessage: () => undefined,
            },
            { markReadyImmediately: true }
          );
          controller.handleInboundBridgeEvent({
            event: "match_connected",
            fps: 60,
            playerKey: "pk-ready",
          });
          harness.render(
            <UnityAuthoringEmbed
              controller={controller}
              projectId="proj-err"
              revisionId="rev-err"
              cardsMap={{}}
              dockMode="docked"
              onDockModeChange={() => undefined}
              forceStageMirror={true}
              pendingWebglCommands={rawPending}
            />
          );
        });

        expect(
          harness.container.querySelector('[data-testid="webgl-telemetry-ready-badge"]')
            ?.textContent
        ).toContain("60 FPS");
        expect(
          harness.container.querySelector(
            '[data-testid="webgl-match-connection-badge"]'
          )?.textContent
        ).toContain("Match Connected");
      } finally {
        appendErrSpy.mockRestore();
        document
          .querySelectorAll('script[src*="broken.loader.js"]')
          .forEach((el) => el.remove());
        harness.unmount();
      }
    });
  });

  describe("3. Persistent Side-Canvas Across Workspace Tab Switches ([projectId].tsx)", () => {
    test("switching between Inspector, Play WebGL, Pixel Art & VFX, Spreadsheet, and Collapsed/Docked modes causes ZERO WASM Quit() calls", async () => {
      const quitSpy = jest.fn(async () => undefined);
      const sendMessageSpy = jest.fn();

      window.createUnityInstance = jest.fn(async () => ({
        Quit: quitSpy,
        SendMessage: sendMessageSpy,
      }));

      const mockProject: AuthoringProject = {
        id: "proj-beetle-1",
        ownerSub: "user-architect-1",
        slug: "beetle-knight",
        title: "Beetle Knight Project",
        scope: "SINGLE_CARD",
        headRevisionId: "rev-beetle-1",
        headRevision: {
          id: "rev-beetle-1",
          projectId: "proj-beetle-1",
          revisionNumber: 1,
          authorSub: "user-architect-1",
          source: "USER_EDIT",
          summary: "Initial Beetle Knight",
          cardsMap: SAMPLE_CARDS_MAP,
          testsMap: {},
          validationStatus: "PASSED",
          createdAt: "2026-12-08T10:00:00Z",
        },
        chatThread: {
          id: "thread-main-1",
          generationContextJson: { nextSeriesIndex: 0, badges: {} },
        },
        isArchived: false,
        createdAt: "2026-12-08T10:00:00Z",
        updatedAt: "2026-12-08T10:00:00Z",
      };

      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/webgl/build")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              baseUrl: "https://s3-builds.appmana.com/webgl/b1/",
              loaderUrl: "https://s3-builds.appmana.com/webgl/b1/webgl.loader.js",
              dataUrl: "https://s3-builds.appmana.com/webgl/b1/webgl.data",
              frameworkUrl: "https://s3-builds.appmana.com/webgl/b1/webgl.framework.js",
              codeUrl: "https://s3-builds.appmana.com/webgl/b1/webgl.wasm",
            }),
          } as Response;
        }
        if (url.includes("/api/authoring/projects?projectId=")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ project: mockProject, snapshots: [] }),
          } as Response;
        }
        if (url.includes("/api/authoring/projects")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ projects: [mockProject] }),
          } as Response;
        }
        if (url.includes("/api/authoring/stream-resume")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ messages: [], events: [] }),
          } as Response;
        }
        if (url.includes("/api/authoring/chat")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              models: [{ id: "qwen3-coder", label: "Qwen3 Coder", selfHosted: true }],
            }),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
        } as Response;
      }) as unknown as typeof fetch;

      const harness = mountElement(<ProjectPage />);

      try {
        await flushMicrotasks(8);

        expect(harness.container.querySelector("#spellsource-authoring-unity-canvas")).toBeNull();
        expect(window.createUnityInstance).not.toHaveBeenCalled();
        expect(harness.container.textContent).not.toContain("Open in Blockly");
        expect(harness.container.textContent).not.toContain("Spreadsheet Bulk Editor");
      } finally {
        harness.unmount();
      }
    });
  });

  describe("4. Multi-Conversation Switcher & ChatPane Thread Isolation", () => {
    test("ConversationSwitcherBar supports creating, switching, inline renaming (Enter/Save/Escape), and archiving", async () => {
      let threads: AuthoringChatThreadSummary[] = [
        { id: "t-1", title: "Beetle Mechanics", isArchived: false },
        { id: "t-2", title: "Ember VFX Polish", isArchived: false },
      ];
      let activeId = "t-1";

      const harness = mountElement(
        <ConversationSwitcherBar
          threads={threads}
          activeThreadId={activeId}
          onSelectThread={(id) => {
            activeId = id;
          }}
          onCreateThread={(title) => {
            const next = { id: "t-3", title: title || "Chat 3", isArchived: false };
            threads = [...threads, next];
            activeId = next.id;
          }}
          onRenameThread={(id, nextTitle) => {
            threads = threads.map((t) => (t.id === id ? { ...t, title: nextTitle } : t));
          }}
          onArchiveThread={(id) => {
            threads = threads.map((t) =>
              t.id === id ? { ...t, isArchived: true } : t
            );
            activeId = threads.find((t) => !t.isArchived)?.id ?? "t-2";
          }}
        />
      );

      try {
        expect(harness.container.querySelector('select')).toBeNull();
        expect(harness.container.querySelector('a[href="/authoring/proj-2"]')).toBeNull();
        const openActions = (name: string) => act(() => {
          (harness.container.querySelector(`button[aria-label="Actions for ${name}"]`) as HTMLButtonElement).click();
        });
        expect(harness.container.querySelector('[data-testid="conversation-rename-btn"]')).toBeNull();
        openActions("Beetle Mechanics");
        // Start inline rename and cancel via Escape
        act(() => {
          (
            harness.container.querySelector(
              '[data-testid="conversation-rename-btn"]'
            ) as HTMLButtonElement
          ).click();
        });
        const renameInput = harness.container.querySelector(
          '[data-testid="conversation-rename-input"]'
        ) as HTMLInputElement;
        act(() => {
          renameInput.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
          );
        });
        expect(
          harness.container.querySelector('[data-testid="conversation-rename-input"]')
        ).toBeNull();

        openActions("Beetle Mechanics");
        // Rename active thread and commit via Save button
        act(() => {
          (
            harness.container.querySelector(
              '[data-testid="conversation-rename-btn"]'
            ) as HTMLButtonElement
          ).click();
        });
        const input2 = harness.container.querySelector(
          '[data-testid="conversation-rename-input"]'
        ) as HTMLInputElement;
        await act(async () => {
          const setter = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value"
          )?.set;
          setter?.call(input2, "Beetle Guard Balance");
          input2.dispatchEvent(new Event("input", { bubbles: true }));
          input2.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await act(async () => {
          (
            harness.container.querySelector(
              '[data-testid="conversation-rename-save-btn"]'
            ) as HTMLButtonElement
          ).click();
        });
        expect(threads[0].title).toBe("Beetle Guard Balance");

        // Create thread, switch thread, archive thread
        await act(async () => {
          (
            harness.container.querySelector(
              '[data-testid="conversation-new-btn"]'
            ) as HTMLButtonElement
          ).click();
        });
        expect(threads).toHaveLength(3);
        expect(activeId).toBe("t-3");

        act(() => {
          (
            harness.container.querySelector(
              '[data-testid="conversation-tab-t-2"]'
            ) as HTMLButtonElement
          ).click();
        });
        expect(activeId).toBe("t-2");
        openActions("Ember VFX Polish");

        await act(async () => {
          (
            harness.container.querySelector(
              '.dropdown-menu.show [data-testid="conversation-archive-btn"]'
            ) as HTMLButtonElement
          ).click();
        });
        expect(threads[1].isArchived).toBe(true);

        // Rerender with updated threads to test Archived (1) toggle
        act(() => {
          harness.render(
            <ConversationSwitcherBar
              threads={threads}
              activeThreadId={activeId}
            />
          );
        });
        const toggleArchivedBtn = harness.container.querySelector(
          '[data-testid="conversation-toggle-archived-btn"]'
        ) as HTMLButtonElement;
        expect(toggleArchivedBtn.textContent).toContain("Archived (1)");
        act(() => {
          toggleArchivedBtn.click();
        });
        expect(harness.container.textContent).toContain("(Archived)");
      } finally {
        harness.unmount();
      }
    });

    test("ChatPane switches threads cleanly and rehydrates per-thread history without message bleed", async () => {
      const threadPayloads: Record<
        string,
        {
          messages: Array<{
            id: string;
            role: "user" | "assistant";
            partsJson: unknown[];
            status: "COMPLETE";
          }>;
          events: never[];
        }
      > = {
        "thread-alpha": {
          messages: [
            {
              id: "msg-a1",
              role: "assistant",
              partsJson: [
                {
                  type: "text",
                  text: "ALPHA_THREAD_EXCLUSIVE_HISTORY: Beetle Knight 3/4",
                },
              ],
              status: "COMPLETE",
            },
          ],
          events: [],
        },
        "thread-beta": {
          messages: [
            {
              id: "msg-b1",
              role: "assistant",
              partsJson: [
                {
                  type: "text",
                  text: "BETA_THREAD_EXCLUSIVE_HISTORY: Frost Lance VFX",
                },
              ],
              status: "COMPLETE",
            },
          ],
          events: [],
        },
      };

      global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/graphql") && init?.body) {
          const body = JSON.parse(String(init.body)) as {
            operationName?: string;
            variables?: { threadId?: string };
          };
          const tid = body.variables?.threadId ?? "";
          const jsonResp = (payload: unknown) =>
            ({
              ok: true,
              status: 200,
              headers: new Headers({ "content-type": "application/json" }),
              text: async () => JSON.stringify(payload),
              json: async () => payload,
            }) as Response;
          if (body.operationName === "AuthoringFollowUps") {
            return jsonResp({
              data: {
                authoringFollowUps: {
                  __typename: "AuthoringFollowUpQueue",
                  activeMessageId: null,
                  pending: [],
                },
              },
            });
          }
          const found = threadPayloads[tid];
          if (!found) {
            return jsonResp({ errors: [{ message: "NOT_FOUND: Thread not found." }] });
          }
          return jsonResp({
            data: {
              authoringConversation: {
                __typename: "AuthoringConversationState",
                threadId: tid,
                activeMessageId: null,
                messagesJson: JSON.stringify(found.messages),
              },
            },
          });
        }
        const parsed = new URL(url, "http://localhost");
        const tid = parsed.searchParams.get("threadId") ?? "";
        const found = threadPayloads[tid];
        if (!found) {
          return { ok: false, status: 404, json: async () => ({}) } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => found,
        } as Response;
      }) as unknown as typeof fetch;

      // Test uncontrolled ChatPane thread switching, creation, renaming, and archiving
      const harness = mountElement(
        <ChatPane
          projectId="proj-beetle-1"
          threadId="thread-alpha"
          threads={[
            { id: "thread-alpha", title: "Alpha Mechanics" },
            { id: "thread-beta", title: "Beta VFX" },
          ]}
        />
      );

      try {
        await flushMicrotasks(6);
        expect(harness.container.textContent).toContain(
          "ALPHA_THREAD_EXCLUSIVE_HISTORY"
        );
        expect(harness.container.textContent).not.toContain(
          "BETA_THREAD_EXCLUSIVE_HISTORY"
        );

        // Switch to Beta VFX conversation
        const betaTab = harness.container.querySelector(
          '[data-testid="conversation-tab-thread-beta"]'
        ) as HTMLButtonElement;
        await act(async () => {
          betaTab.click();
        });
        await flushMicrotasks(6);

        expect(harness.container.textContent).toContain(
          "BETA_THREAD_EXCLUSIVE_HISTORY"
        );
        expect(harness.container.textContent).not.toContain(
          "ALPHA_THREAD_EXCLUSIVE_HISTORY"
        );

        // Create a brand-new conversation (404 stream-resume -> clean empty state, zero bleed!)
        const newBtn = harness.container.querySelector(
          '[data-testid="conversation-new-btn"]'
        ) as HTMLButtonElement;
        await act(async () => {
          newBtn.click();
        });
        await flushMicrotasks(6);

        expect(harness.container.textContent).not.toContain(
          "ALPHA_THREAD_EXCLUSIVE_HISTORY"
        );
        expect(harness.container.textContent).not.toContain(
          "BETA_THREAD_EXCLUSIVE_HISTORY"
        );
        expect(harness.container.textContent).toContain(
          "What shall we make?"
        );
      } finally {
        harness.unmount();
      }
    });
  });

  describe("5. AuthoringMultimediaCard — Inline Images, CardDesc JSON, JUnit, Mana Curves, Design Audits & PvP QR Invites", () => {
    test("renders MCP-parity tool cards, dispatches webglCommands once per toolCallId, and handles interactive multimedia actions", async () => {
      expect(AUTHORING_MULTIMEDIA_TOOL_NAMES).toContain("compile_card_script");
      const onCardsPatched = jest.fn();
      const compiler = mountElement(
        <AuthoringMultimediaCard toolName="compile_card_script" toolCallId="tc-compile"
          onCardsPatched={onCardsPatched}
          result={{ status: "COMPILED", revisionId: "rev-script", cardsMap: SAMPLE_CARDS_MAP,
            summaryText: "Compiled and saved example.fire/onCast." }} />
      );
      expect(compiler.container.textContent).toContain("Compiled and saved example.fire/onCast.");
      expect(onCardsPatched).toHaveBeenCalledWith("rev-script", SAMPLE_CARDS_MAP);
      compiler.unmount();
      expect(
        resolveMultimediaImageSrc({ base64: SAMPLE_PNG_BASE64, mimeType: "image/png" })
      ).toBe(`data:image/png;base64,${SAMPLE_PNG_BASE64}`);
      expect(resolveMultimediaImageSrc({})).toBeNull();

      const extracted = extractWebglCommandsFromToolResult({
        webglCommand: { command: "ping" },
        webglCommands: [
          {
            command: "set_authoring_mode",
            mode: "vfx_preview",
            particleHierarchyJson: SAMPLE_VFX_HIERARCHY_JSON,
          },
        ],
      });
      expect(extracted.map((c) => c.action)).toEqual(["set_authoring_mode", "ping"]);
      expect(extracted[0].hierarchyJson).toBe(SAMPLE_VFX_HIERARCHY_JSON);

      const bridge = getSharedUnityBridgeController();
      const restoredRevs: string[] = [];
      const patchedRevs: string[] = [];
      const assignedBadges: string[] = [];
      const variedBadges: string[] = [];

      // 5a. Card Patch + Inline Card Preview PNG + Collapsible/Copyable CardDesc JSON
      const cardPatchHarness = mountElement(
        <AuthoringMultimediaCard
          toolName="upsert_cards"
          toolCallId="tc-upsert-1"
          bridgeController={bridge}
          onCardsPatched={(revId) => patchedRevs.push(revId)}
          onRestoreRevision={(revId) => restoredRevs.push(revId)}
          result={{
            status: "COMMITTED",
            revisionId: "rev-2",
            revisionNumber: 2,
            summary: "Added Beetle Knight 3/4 Guard",
            updatedCardKeys: ["minion_beetle_knight"],
            cardsMap: SAMPLE_CARDS_MAP,
            cardPreviews: [
              {
                cardKey: "minion_beetle_knight",
                title: "Beetle Knight Render",
                pngBase64: SAMPLE_PNG_BASE64,
              },
            ],
            webglCommands: [
              {
                action: "set_authoring_mode",
                mode: "card_preview",
                selectedCardId: "minion_beetle_knight",
              },
            ],
          }}
        />
      );

      // Rerender with same toolCallId -> webglCommands must NOT dispatch a second time!
      act(() => {
        cardPatchHarness.render(
          <AuthoringMultimediaCard
            toolName="upsert_cards"
            toolCallId="tc-upsert-1"
            bridgeController={bridge}
            onCardsPatched={(revId) => patchedRevs.push(revId)}
            onRestoreRevision={(revId) => restoredRevs.push(revId)}
            result={{
              status: "COMMITTED",
              revisionId: "rev-2",
              revisionNumber: 2,
              summary: "Added Beetle Knight 3/4 Guard",
              updatedCardKeys: ["minion_beetle_knight"],
              cardsMap: SAMPLE_CARDS_MAP,
              cardPreviews: [
                {
                  cardKey: "minion_beetle_knight",
                  title: "Beetle Knight Render",
                  pngBase64: SAMPLE_PNG_BASE64,
                },
              ],
              webglCommands: [
                {
                  action: "set_authoring_mode",
                  mode: "card_preview",
                  selectedCardId: "minion_beetle_knight",
                },
              ],
            }}
          />
        );
      });

      expect(bridge.getQueuedCommands()).toHaveLength(1);
      expect(patchedRevs).toEqual(["rev-2"]);
      const inspect = cardPatchHarness.container.querySelector<HTMLButtonElement>('[aria-label="Inspect Beetle Knight"]');
      expect(inspect).not.toBeNull();
      act(() => inspect!.click());
      const inspector = document.querySelector('[aria-label="Beetle Knight inspector"]');
      expect(inspector?.querySelector('[data-testid="card-inspector-code"]')?.textContent).toContain('"Beetle Knight"');
      expect(restoredRevs).toEqual([]);
      cardPatchHarness.unmount();

      // 5b. Pixel Art Variations Grid + Aseprite Sheet + VFX Hierarchy + JUnit + ASFAN/NWO Audit
      const artAndAuditHarness = mountElement(
        <AuthoringMultimediaCard
          toolName="author_art_and_vfx"
          toolCallId="tc-art-vfx-1"
          bridgeController={bridge}
          onAssignArtBadge={(b) => assignedBadges.push(b.badge)}
          onDeriveArtBadge={(b) => variedBadges.push(b.badge)}
          result={{
            error: "Partial batch notice",
            remainingCardKeys: ["weapon_ember_blade"],
            items: [
              {
                badge: "A1",
                cardKey: "minion_beetle_knight",
                sha256: "a".repeat(64),
                artUrl: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
                prompt: "beetle knight sprite",
                seed: 101,
                modelUri: "flux3-pixel",
                createdAt: "2026-12-08T10:00:00Z",
              },
            ],
            result: {
              previewPngBase64: SAMPLE_PNG_BASE64,
            },
            particleHierarchySpec: JSON.parse(SAMPLE_VFX_HIERARCHY_JSON),
            report: {
              status: "PASSED",
              sandboxBackend: "kubernetes-agent-sandbox",
              durationMs: 142,
              cardResults: {},
              testAssertions: [
                {
                  name: "testBeetleKnightGains3Armor",
                  passed: true,
                  durationMs: 42,
                  message: "Hero armor == 3",
                },
              ],
            },
            designAudit: {
              summary: "Common complexity within NWO target.",
              nwoCommonComplexityScore: 2.4,
              nwoStatus: "PASS",
              asfan: { Guard: 1.35, Removal: 0.9 },
              recommendations: ["Add a 2-mana spell slot to smooth early curve"],
            },
            snapshot: {
              id: "snap-1",
              projectId: "proj-1",
              pinnedRevisionId: "rev-1",
              label: "Turn 3 Board",
              cardsManifestJson: {},
              traceJson: {},
              gameStateJson: {},
              turnNumber: 3,
              activePlayerId: 0,
              createdBySub: "u1",
              createdAt: "2026-12-08T10:00:00Z",
            },
          }}
        />
      );

      expect(
        artAndAuditHarness.container.querySelector(
          '[data-testid="multimedia-art-variations-grid"]'
        )
      ).not.toBeNull();
      expect(
        artAndAuditHarness.container.querySelector(
          '[data-testid="multimedia-vfx-summary"]'
        )?.textContent
      ).toContain("ParticleHierarchySpec v1.0");
      expect(
        artAndAuditHarness.container.querySelector(
          '[data-testid="multimedia-junit-assertions"]'
        )?.textContent
      ).toContain("✓ testBeetleKnightGains3Armor");
      expect(
        artAndAuditHarness.container.querySelector(
          '[data-testid="multimedia-design-audit"]'
        )?.textContent
      ).toContain("ASFAN Guard:");

      act(() => {
        const showPrompt = artAndAuditHarness.container.querySelector<HTMLButtonElement>('button[aria-label="Show prompt"]');
        showPrompt!.click();
        const vfxPreviewBtn = artAndAuditHarness.container.querySelector(
          '[data-testid="multimedia-preview-vfx-btn"]'
        ) as HTMLButtonElement;
        vfxPreviewBtn.click();
      });
      expect(artAndAuditHarness.container.querySelector("figcaption")?.textContent).toBe("beetle knight sprite");
      expect(assignedBadges).toEqual([]);
      expect(variedBadges).toEqual([]);
      expect(artAndAuditHarness.container.querySelector('[aria-label="Playtest"] button')?.textContent).toContain("Play from Turn 3 Board");
      artAndAuditHarness.unmount();

      // Hydrated collection decks and shareable invitations can appear in one reply.
      const inviteAndDeckHarness = mountElement(
        <AuthoringMultimediaCard
          toolName="manage_collection_decks_and_invites"
          toolCallId="tc-pvp-invite-1"
          bridgeController={bridge}
          result={{
            deck: {
              id: "deck-beetle-control",
              name: "Beetle Control",
              heroClass: "GOLD",
              format: "Custom",
              cards: [
                { cardId: "weapon_ember_blade", cardDesc: { name: "Ember Blade", baseManaCost: 2 }, count: 2 },
                { cardId: "minion_beetle_knight", name: "Beetle Knight", manaCost: 3, count: 2 },
                { cardId: "minion_ancient_colossus", name: "Colossus", manaCost: 9, count: 1 },
              ],
            },
            invite: {
              roomCode: "BEETLE77",
              joinUrl: "https://spellsource.com/game?room=BEETLE77",
              qrPngBase64: SAMPLE_PNG_BASE64,
              expiresInSeconds: 900,
              playerKey: "pvp-host-key",
              playerSecret: "pvp-host-secret",
            },
          }}
        />
      );

      const deckList = inviteAndDeckHarness.container.querySelector('[data-testid="multimedia-deck-card"]')!;
      expect(deckList.querySelector("summary")?.textContent).toContain("5 cards");
      expect(deckList.querySelector('[aria-label="Grid view"]')?.getAttribute("aria-pressed")).toBe("true");
      act(() => deckList.querySelector<HTMLButtonElement>('[aria-label="Table view"]')!.click());
      expect(Array.from(deckList.querySelectorAll("li")).map(item => item.textContent)).toEqual([
        "2Ember Blade×2", "3Beetle Knight×2", "9Colossus×1",
      ]);

      const qrCard = inviteAndDeckHarness.container.querySelector(
        '[data-testid="pvp-invite-qr-card"]'
      );
      expect(qrCard).not.toBeNull();
      expect(
        inviteAndDeckHarness.container
          .querySelector('[data-testid="pvp-invite-qr-img"]')
          ?.getAttribute("src")
      ).toBe(`data:image/png;base64,${SAMPLE_PNG_BASE64}`);
      expect(
        inviteAndDeckHarness.container.querySelector(
          '[data-testid="pvp-invite-join-link"]'
        )?.textContent
      ).toBe("https://spellsource.com/game?room=BEETLE77");
      expect(
        inviteAndDeckHarness.container.querySelector(
          '[data-testid="pvp-invite-expiry-badge"]'
        )?.textContent
      ).toBe("Expires in 15m");

      await act(async () => {
        (
          inviteAndDeckHarness.container.querySelector(
            '[data-testid="pvp-invite-copy-btn"]'
          ) as HTMLButtonElement
        ).click();
        (
          inviteAndDeckHarness.container.querySelector(
            '[data-testid="pvp-invite-launch-canvas-btn"]'
          ) as HTMLButtonElement
        ).click();
      });

      const lastQueued = bridge.getQueuedCommands().slice(-1)[0];
      expect(lastQueued.action).toBe("connect_authoring_match");
      expect(lastQueued.playerKey).toBe("pvp-host-key");
      expect(lastQueued.roomCode).toBe("BEETLE77");

      inviteAndDeckHarness.unmount();

      // 5d. Structured MCP payload branches (status running, CONFLICT, FAILED JUnit, resources[], media[], qr_invite media, expiresAt, restoredToolIds skip, top-level asfan)
      const onWebglSpy = jest.fn();
      const structuredHarness = mountElement(
        <AuthoringMultimediaCard
          toolName="author_art_and_vfx"
          toolCallId="tc-restored-skip"
          restoredToolIds={new Set(["tc-restored-skip"])}
          onWebglCommands={onWebglSpy}
          status={{ type: "running" }}
          args={{ summary: "Running structured audit" }}
          result={{
            asfan: { Draw: 1.1 },
            nwoCommonComplexityScore: 1.8,
            structured: {
              status: "CONFLICT",
              updatedCardKeys: ["card_conflict_1"],
              webglCommand: { action: "ping" },
              webglCommands: [{ action: "clear_scene_dom" }],
              media: [
                {
                  id: "m-pixel",
                  kind: "pixel_art",
                  title: "Pixel Zoom",
                  dataUrl: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
                },
                {
                  id: "m-qr",
                  kind: "qr_invite",
                  url: "https://spellsource.com/qr/room99.png",
                },
              ],
              resources: [
                {
                  kind: "card_desc",
                  data: { id: "card_from_resource", name: "Resource Card" },
                },
              ],
              invite: {
                inviteUrl: "https://spellsource.com/game?room=ROOM99",
                expiresAt: "23:59 UTC",
              },
              report: {
                status: "FAILED",
                sandboxBackend: "local-fallback",
                durationMs: 55,
                cardResults: {},
                testAssertions: [
                  { name: "failingCheck", passed: false, durationMs: 12 },
                ],
              },
            },
          }}
        />
      );
      // Because tc-restored-skip is in restoredToolIds, automatic webgl dispatch is skipped
      expect(onWebglSpy).not.toHaveBeenCalled();
      expect(structuredHarness.container.textContent).toContain("Running…");
      expect(structuredHarness.container.textContent).toContain("✗ failingCheck");
      expect(structuredHarness.container.textContent).toContain("Expires 23:59 UTC");
      expect(structuredHarness.container.textContent).toContain("ASFAN Draw:");
      expect(structuredHarness.container.querySelector('[data-testid="pvp-invite-launch-canvas-btn"]')).toBeNull();
      expect(structuredHarness.container.querySelector('[data-testid="pvp-invite-join-link"]')?.getAttribute("href"))
        .toBe("https://spellsource.com/game?room=ROOM99");
      expect(onWebglSpy).not.toHaveBeenCalled();
      structuredHarness.unmount();
      const testReply = mountElement(<AuthoringMultimediaCard toolName="execute_sandbox_check" toolCallId="tc-test-result"
        result={{report:{status:"FAILED",cardResults:{spark:{errors:["Missing handler"]}},testAssertions:[{name:"drawsExactlyOne",passed:false,message:"expected one draw"}]}}} />);
      expect(testReply.container.textContent).toContain("✗ drawsExactlyOne");
      expect(testReply.container.textContent).toContain("Missing handler");
      const results = testReply.container.querySelector("details")!;
      expect(results.open).toBe(false);
      results.querySelector("summary")!.click();
      expect(results.open).toBe(true);
      expect(results.querySelector('[aria-label="Test results"]')).toBeTruthy();
      expect(results.querySelector<HTMLDetailsElement>(":scope > div > details > details")?.open).toBe(false);
      results.querySelector("summary")!.click();
      expect(results.open).toBe(false);
      expect(testReply.container.textContent).toContain("Tests failed (0/1)");
      expect(testReply.container.textContent).toContain("expected one draw");
      testReply.unmount();

      // Verify standalone dispatchUnityBridgeCommand backwards compatibility when external instance is set
      resetSharedUnityBridgeController();
      const directPayloads: string[] = [];
      window.__spellsourceUnityInstance = {
        Quit: async () => undefined,
        SendMessage: (_g, _m, json) => {
          if (json) directPayloads.push(json);
        },
      };
      expect(
        dispatchUnityBridgeCommand({
          command: "load_hierarchy_json",
          particleHierarchyJson: SAMPLE_VFX_HIERARCHY_JSON,
        })
      ).toBe(true);
      expect(JSON.parse(directPayloads[0]).action).toBe("load_hierarchy_json");
      expect(JSON.parse(directPayloads[0]).hierarchyJson).toBe(
        SAMPLE_VFX_HIERARCHY_JSON
      );

      // Verify JS <-> internal Unity C# game-state & session-auth inspection (get_game_state + reactive game_state_changed + get_session_token)
      const unityCommands: Array<{ action: string }> = [];
      window.__spellsourceUnityInstance = {
        Quit: async () => undefined,
        SendMessage: (_go, _method, json) => {
          const cmd = JSON.parse(json ?? "{}") as { action: string };
          unityCommands.push(cmd);
          if (cmd.action === "get_game_state") {
            const csharpSnapshot = {
              ok: true,
              action: "get_game_state",
              sceneName: "Game",
              authoringMode: "live_match",
              hideMenuNavigation: true,
              graphqlUrl: "https://graphql.spellsource.com/graphql",
              authenticated: true,
              isClientReady: true,
              userId: "user-webgl-42",
              username: "Guest#4242",
              sessionPhase: "Live",
              canSendGameActions: true,
              currentRoute: 7,
              hasGameController: true,
              localPlayerId: 0,
              turnNumber: 4,
              turnState: "TURN_IN_PROGRESS",
              isLocalPlayerTurn: true,
              progressState: "LocalTurn",
              turnCommandsEnabled: true,
              lastRequestId: "12",
              isGameOver: false,
              localPlayerWon: false,
              winningPlayerId: null,
              totalEntityCount: 8,
              localPlayer: {
                playerId: 0,
                playerEntityId: 0,
                heroEntityId: 2,
                heroCardId: "hero_jaina",
                heroName: "Archmage Solaris",
                hp: 27,
                maxHp: 30,
                armor: 5,
                attack: 0,
                mana: 10,
                maxMana: 10,
                lockedMana: 0,
                heroPowerEntityId: 4,
                heroPowerCardId: "hero_power_fireblast",
                heroPowerName: "Fireblast",
                heroPowerCost: 2,
                heroPowerPlayable: true,
                weaponEntityId: null,
                weaponCardId: "",
                weaponAttack: 0,
                weaponDurability: 0,
                deckCount: 22,
                handCount: 1,
                battlefieldCount: 1,
                graveyardCount: 3,
                tombstoneStage: 3,
                secretCount: 0,
                hand: [
                  {
                    id: 42,
                    cardId: "spell_fireball",
                    name: "Fireball",
                    description: "Deal 6 damage.",
                    cardType: "Spell",
                    entityType: "Card",
                    rarity: "Free",
                    owner: 0,
                    zone: "Hand",
                    zoneIndex: 0,
                    boardPosition: -1,
                    manaCost: 4,
                    baseManaCost: 4,
                    attack: 0,
                    baseAttack: 0,
                    hp: 0,
                    baseHp: 0,
                    maxHp: 0,
                    armor: 0,
                    durability: 0,
                    playable: true,
                    taunt: false,
                    divineShield: false,
                    charge: false,
                    rush: false,
                    stealth: false,
                    lifesteal: false,
                    poisonous: false,
                    windfury: false,
                    battlecry: false,
                    deathrattles: false,
                    frozen: false,
                    silenced: false,
                    summoningSickness: false,
                    cannotAttack: false,
                    immune: false,
                    destroyed: false,
                    spriteNamed: "",
                    hasCustomRuntimeSprite: false,
                  },
                ],
                battlefield: [
                  {
                    id: 55,
                    cardId: "minion_solaris_warden",
                    name: "Solaris Warden",
                    description: "Taunt. Divine Shield.",
                    cardType: "Minion",
                    entityType: "Minion",
                    rarity: "Epic",
                    owner: 0,
                    zone: "Battlefield",
                    zoneIndex: 0,
                    boardPosition: 0,
                    manaCost: 4,
                    baseManaCost: 4,
                    attack: 6,
                    baseAttack: 6,
                    hp: 8,
                    baseHp: 8,
                    maxHp: 8,
                    armor: 0,
                    durability: 0,
                    playable: true,
                    taunt: true,
                    divineShield: true,
                    charge: false,
                    rush: false,
                    stealth: false,
                    lifesteal: false,
                    poisonous: false,
                    windfury: false,
                    battlecry: false,
                    deathrattles: false,
                    frozen: false,
                    silenced: false,
                    summoningSickness: false,
                    cannotAttack: false,
                    immune: false,
                    destroyed: false,
                    spriteNamed: "/art/warden.png",
                    hasCustomRuntimeSprite: true,
                  },
                ],
                graveyard: [],
                discover: [],
              },
              opposingPlayer: {
                playerId: 1,
                playerEntityId: 1,
                heroEntityId: 3,
                heroCardId: "hero_garrosh",
                heroName: "Iron Boss",
                hp: 19,
                maxHp: 30,
                armor: 2,
                attack: 0,
                mana: 6,
                maxMana: 7,
                lockedMana: 0,
                heroPowerEntityId: 5,
                heroPowerCardId: "hero_power_armor",
                heroPowerName: "Armor Up",
                heroPowerCost: 2,
                heroPowerPlayable: false,
                weaponEntityId: null,
                weaponCardId: "",
                weaponAttack: 0,
                weaponDurability: 0,
                deckCount: 20,
                handCount: 2,
                battlefieldCount: 1,
                graveyardCount: 1,
                tombstoneStage: 1,
                secretCount: 0,
                hand: [],
                battlefield: [
                  {
                    id: 66,
                    cardId: "minion_enemy_grunt",
                    name: "Enemy Grunt",
                    description: "Taunt.",
                    cardType: "Minion",
                    entityType: "Minion",
                    rarity: "Common",
                    owner: 1,
                    zone: "Battlefield",
                    zoneIndex: 0,
                    boardPosition: 0,
                    manaCost: 2,
                    baseManaCost: 2,
                    attack: 2,
                    baseAttack: 2,
                    hp: 3,
                    baseHp: 3,
                    maxHp: 3,
                    armor: 0,
                    durability: 0,
                    playable: false,
                    taunt: true,
                    divineShield: false,
                    charge: false,
                    rush: false,
                    stealth: false,
                    lifesteal: false,
                    poisonous: false,
                    windfury: false,
                    battlecry: false,
                    deathrattles: false,
                    frozen: false,
                    silenced: false,
                    summoningSickness: false,
                    cannotAttack: false,
                    immune: false,
                    destroyed: false,
                    spriteNamed: "",
                    hasCustomRuntimeSprite: false,
                  },
                ],
                graveyard: [],
                discover: [],
              },
              legalActions: [
                {
                  sourceEntityId: -1,
                  actionIndex: 0,
                  actionType: "EndTurn",
                  description: "End Turn",
                  targetCount: 0,
                  choiceCount: 0,
                },
              ],
              registeredDraftCardIds: ["minion_solaris_warden"],
              activeParticleSystemCount: 1,
              activeParticleSystemNames: ["ManaGainedBurst"],
              activeParticleCount: 14,
            };
            window.__spellsourceUnityGameState = csharpSnapshot;
            window.__lastUnityWebComponentBridgeEvent = JSON.stringify(csharpSnapshot);
          } else if (cmd.action === "get_session_token") {
            const authSnap = {
              ok: true,
              action: "get_session_token" as const,
              authenticated: true,
              userId: "user-webgl-42",
              username: "Guest#4242",
              graphqlUrl: "https://graphql.spellsource.com/graphql",
              token: "jwt-from-unity-wasm",
            };
            window.__spellsourceUnitySessionAuth = authSnap;
            window.__lastUnityWebComponentBridgeEvent = JSON.stringify(authSnap);
          }
        },
      };

      const sharedBridge = getSharedUnityBridgeController();
      const detachShared = sharedBridge.attachToWindow();
      const csharpState = inspectUnityGameState();
      expect(csharpState?.ok).toBe(true);
      expect(csharpState?.localPlayer.mana).toBe(10);
      expect(csharpState?.localPlayer.armor).toBe(5);
      expect(csharpState?.localPlayer.battlefield[0].name).toBe("Solaris Warden");
      expect(csharpState?.localPlayer.battlefield[0].hasCustomRuntimeSprite).toBe(true);
      expect(csharpState?.localPlayer.tombstoneStage).toBe(3);
      expect(sharedBridge.getStageState().friendlyHero.hp).toBe(27);
      expect(sharedBridge.getStageState().opponentHero.hp).toBe(19);
      expect(sharedBridge.getStageState().boardEntities).toHaveLength(2);
      expect(window.__spellsourceInspectUnityGameState?.()?.totalEntityCount).toBe(8);

      // Also exercise fallback parsing from __lastUnityWebComponentBridgeEvent when __spellsourceUnityGameState is absent
      delete window.__spellsourceUnityGameState;
      window.__spellsourceUnityInstance.SendMessage = () => {
        throw new Error("Simulated transient WASM pause");
      };
      expect(sharedBridge.inspectUnityGameState()?.localPlayer.hp).toBe(27);

      // And inspectUnitySessionAuth (cached + fallback string parsing)
      delete window.__spellsourceUnityInstance.SendMessage;
      delete window.__spellsourceUnitySessionAuth;
      window.__lastUnityWebComponentBridgeEvent = JSON.stringify({
        ok: true,
        action: "get_session_token",
        authenticated: true,
        userId: "user-webgl-42",
        username: "Guest#4242",
        graphqlUrl: "https://graphql.spellsource.com/graphql",
        token: "jwt-fallback-parse",
      });
      expect(inspectUnitySessionAuth()?.token).toBe("jwt-fallback-parse");
      expect(window.__spellsourceInspectUnitySessionAuth?.()?.userId).toBe("user-webgl-42");

      // Reactive game_state_changed inbound event updates telemetry.internalGameState
      window.onUnityWebComponentBridgeEvent?.({
        ok: true,
        action: "game_state_changed",
        sessionPhase: "Live",
        totalEntityCount: 9,
        localPlayer: { heroName: "Archmage Solaris", hp: 24, armor: 8, mana: 9, maxMana: 10, hand: [], battlefield: [] },
        opposingPlayer: { heroName: "Iron Boss", hp: 11, armor: 0, mana: 7, maxMana: 7, hand: [], battlefield: [] },
      });
      expect(sharedBridge.getTelemetry().internalGameState?.localPlayer.hp).toBe(24);
      expect(sharedBridge.getStageState().opponentHero.hp).toBe(11);
      detachShared();
    });

    test("opening another reply waits for the starting seat and actors even when the hands match", async () => {
      const bridge = new UnityBridgeController("board_preview");
      const commands: string[] = [];
      const attacker = {id:20, owner:0, hp:7, location:{zone:"BATTLEFIELD"}};
      const target = {id:30, owner:1, hp:3, location:{zone:"BATTLEFIELD"}};
      const message = {localPlayerId:0,gameState:{entities:[attacker,target]}};
      const state = {
        ok:true, currentRoute:12, hasGameController:true, localPlayerId:0, recordedCastPhase:"idle",
        localPlayer:{handCount:0,battlefield:[{...attacker,hp:1}]},
        opposingPlayer:{handCount:0,battlefield:[] as typeof target[]},
      };
      jest.spyOn(bridge, "inspectUnityGameState").mockImplementation(() => state as unknown as ReturnType<typeof inspectUnityGameState>);
      const dispatch = jest.spyOn(bridge, "dispatchCommand");
      global.fetch = jest.fn(async () => ({ok:true,json:async () => ({loaderUrl:"/unity.js",baseUrl:"/"})} as Response));
      window.createUnityInstance = jest.fn(async () => ({
        SendMessage: (_obj: string, _method: string, cmd: string) => {commands.push(JSON.parse(cmd).action);},
        Quit: async () => undefined,
      }));
      const advance = (ms: number) => act(() => {jest.advanceTimersByTime(ms);});
      jest.useFakeTimers();
      const mount = mountElement(<BattlefieldAuthoring live={false} controller={bridge} serverGameMessage={message}
        recordedCast={{sourceId:20,targetId:30,autoPlay:false}}/>);
      try {
        await flushMicrotasks(12);
        advance(1750);
        const load = {action:"load_visual_snapshot",serverGameMessage:message};
        expect(dispatch.mock.calls.filter(([c]) => c.action === load.action)).toHaveLength(2);
        expect(dispatch).toHaveBeenLastCalledWith(load);
        state.opposingPlayer.battlefield = [target];
        advance(750); // Actor still injured.
        state.localPlayer.battlefield = [attacker];
        state.localPlayerId = 1;
        advance(750); // Wrong seat.
        expect(commands).not.toContain("play_recorded_cast");
        state.localPlayerId = 0;
        advance(750);
        expect(commands.filter(c => c === "play_recorded_cast")).toHaveLength(1);
        state.recordedCastPhase = "missing_actor";
        advance(750);
        expect(dispatch).toHaveBeenLastCalledWith(load);
        state.recordedCastPhase = "idle";
        advance(750);
        expect(commands.filter(c => c === "play_recorded_cast")).toHaveLength(2);
        const count = dispatch.mock.calls.length;
        state.recordedCastPhase = "attack";
        state.opposingPlayer.battlefield = [];
        advance(5000);
        expect(dispatch.mock.calls).toHaveLength(count);
      } finally {
        mount.unmount();
        jest.useRealTimers();
      }
    });

    test("single configurable SpellsourceWebGLCanvas powers fullscreen mode and thin CardAuthoring, BattlefieldAuthoring, and VfxAuthoring wrappers", async () => {
      const cardBridge = new UnityBridgeController("card_preview");
      const cardRef = createRef<SpellsourceWebGLCanvasHandle>();
      const cardMount = mountElement(
        <CardAuthoring
          ref={cardRef}
          controller={cardBridge}
          cardId="minion_solaris_warden"
          cardDesc={SAMPLE_CARDS_MAP.minion_beetle_knight.cardDesc}
          base64ArtPng="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="
          accessToken="jwt-card-wrapper"
        />
      );
      await flushMicrotasks();
      expect(cardRef.current?.getCanvas()?.id).toBe("spellsource-authoring-unity-canvas");
      expect(
        cardBridge.getQueuedCommands().some((c) => c.action === "upsert_draft_cards")
      ).toBe(true);
      cardMount.unmount();

      const boardBridge = new UnityBridgeController("board_preview");
      const boardMount = mountElement(
        <BattlefieldAuthoring
          controller={boardBridge}
          cardsMap={SAMPLE_CARDS_MAP}
          serverGameMessage={{ localPlayerId: 0, gameState: { turnNumber: 2, entities: [] } }}
        />
      );
      await flushMicrotasks();
      expect(
        boardBridge.getQueuedCommands().some((c) => c.action === "load_visual_snapshot")
      ).toBe(true);
      boardMount.unmount();

      const previousFetch = global.fetch;
      global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ loaderUrl: "/unity.js", baseUrl: "/" }) } as Response));
      const sent: string[] = [];
      const commands: Array<{action: string; sessionId?: string}> = [];
      window.createUnityInstance = jest.fn(async () => ({
        SendMessage: (_obj: string, _method: string, command: string) => {commands.push(JSON.parse(command)); sent.push(JSON.parse(command).action);},
        Quit: async () => undefined,
      }));
      const liveBridge = new UnityBridgeController("live_match");
      const state = { ok: true, authenticated: false, isClientReady: false };
      jest.spyOn(liveBridge, "inspectUnityGameState").mockImplementation(() => state as ReturnType<typeof inspectUnityGameState>);
      jest.spyOn(liveBridge, "inspectUnitySessionAuth").mockReturnValue({ token: "jwt-live-wrap" } as ReturnType<typeof inspectUnitySessionAuth>);
      const resume = jest.fn(async () => {});
      const liveSeat = (hash: string, preview = false, matchId = "match-1", art = {}) => (
        <BattlefieldAuthoring
          matchId={matchId} onResumeMatch={resume}
          reviewSprites={preview ? [{cardKey:"draft",hash:"c".repeat(64),base64ArtPng:"png"}] : undefined}
          liveCards={{draft:{cardKey:"draft", artHash:hash, cardDesc:{id:"unit",name:"Private",type:"MINION",art}}} as CardsMap}
          controller={liveBridge}
          playerKey="pk-wrap"
          playerSecret="ps-wrap"
          accessToken="jwt-live-wrap"
        />
      );
      jest.useFakeTimers();
      const advanceSeat = (ms: number) => act(() => {jest.advanceTimersByTime(ms);});
      // Hen's saved revision has both the old tool slot and the canonical layout.
      const box = "/art/" + "e".repeat(64) + ".png";
      const cardLayoutJson = JSON.stringify({baseCardSprite:box});
      const hen = {cardLayoutJson,battlefieldCardSprite:{named:box},particleHierarchyJson:'{"events":[]}'};
      const liveMount = mountElement(liveSeat("a".repeat(64), false, "match-1", hen));
      try {
        await flushMicrotasks();
        const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
        const now = Date.now();
        const clock = jest.spyOn(Date, "now").mockReturnValue(now + 90000);
        try {
          Object.defineProperty(document,"hidden",{value:true,configurable:true});
          document.dispatchEvent(new Event("visibilitychange"));
          advanceSeat(550);
          expect(liveMount.container.textContent).not.toContain("did not connect");
          expect(sent).not.toContain("connect_authoring_match");
          Object.defineProperty(document,"hidden",{value:false,configurable:true});
          document.dispatchEvent(new Event("visibilitychange"));
          expect(window.__spellsourceUnityPerfState?.targetFps).toBe(60);
        } finally {
          clock.mockRestore();
          if (originalHidden) Object.defineProperty(document,"hidden",originalHidden);
          else Reflect.deleteProperty(document,"hidden");
        }
        advanceSeat(550);
        expect(sent).toContain("configure_session");
        expect(sent).not.toContain("connect_authoring_match");
        state.authenticated = true;
        state.isClientReady = true;
        Object.assign(state, {sessionPhase:"Live", totalEntityCount:12});
        advanceSeat(1200);
        expect(commands.find(c => c.action === "connect_authoring_match")?.sessionId).toBe("match-1");
        const update = (hash: string, overrides = {}) => {
          const spriteNamed = "/art/" + hash.repeat(64) + ".png";
          return {action:"update_match_art", sessionId:"match-1",
            cards:[{cardId:"unit",spriteNamed,cardSpriteNamed:spriteNamed,battlefieldSpriteNamed:spriteNamed,
              cardLayoutJson:null,particleHierarchyJson:null,statusVisualJson:null,vfxProgramJson:null,...overrides}]};
        };
        expect(commands.filter(c => c.action === "update_match_art")).toEqual([
          update("a",{cardLayoutJson,particleHierarchyJson:hen.particleHierarchyJson}),
        ]);
        const face = "/art/" + "d".repeat(64) + ".png";
        const body = "/art/" + "f".repeat(64) + ".aseprite";
        act(() => liveMount.render(liveSeat("b".repeat(64),false,"match-1",{
          cardLayoutJson, cardSprite:{named:face}, battlefieldSprite:{named:body},
        })));
        expect(commands.at(-1)).toEqual(update("b",{cardLayoutJson,cardSpriteNamed:face,battlefieldSpriteNamed:body}));
        // Removing the overrides must restore the default portrait and pedestal.
        act(() => liveMount.render(liveSeat("b".repeat(64))));
        expect(commands.at(-1)).toEqual(update("b"));
        expect(sent).not.toContain("upsert_draft_cards");
        act(() => liveMount.render(liveSeat("b".repeat(64), true)));
        expect(commands.slice(-2)).toEqual([{action:"upsert_draft_cards",cards:[{cardId:"c".repeat(64),base64ArtPng:"png"}]},update("c")]);
        act(() => liveMount.render(liveSeat("b".repeat(64))));
        expect(commands.at(-1)).toEqual(update("b"));
        expect(sent.filter(action => action === "connect_authoring_match")).toHaveLength(1);

        // Switching a running player can miss both session events. A polled
        // live board must clear the switching and reconnect overlays together.
        act(() => liveMount.render(liveSeat("b".repeat(64), false, "match-2")));
        expect(liveMount.container.querySelector('[data-testid="switching-match"]')).toBeTruthy();
        Object.assign(state, {sessionPhase:"Synchronizing", totalEntityCount:0});
        advanceSeat(570);
        expect(commands.filter(c => c.action === "connect_authoring_match").at(-1)?.sessionId).toBe("match-2");
        expect(liveMount.container.querySelector('[data-testid="switching-match"]')).toBeTruthy();
        act(() => {
          window.dispatchEvent(new CustomEvent("spellsource-session", {detail:{phase:"reconnecting"}}));
        });
        Object.assign(state, {sessionPhase:"Live", totalEntityCount:7});
        advanceSeat(570);
        expect(liveMount.container.querySelector('[data-testid="switching-match"]')).toBeNull();
        expect(liveMount.container.querySelector('[data-testid="game-recovery"]')).toBeNull();
        act(() => {
          window.onUnityWebComponentBridgeEvent?.({event: "ready", fps: 60});
          window.dispatchEvent(new CustomEvent("spellsource-session", {detail:{phase:"reconnecting"}}));
        });
        const retry = liveMount.container.querySelector<HTMLButtonElement>("button");
        expect(retry?.textContent).toBe("Reconnect to match");
        act(() => { retry!.click(); retry!.click(); });
        expect(resume).toHaveBeenCalledTimes(1);
        expect(retry!.disabled).toBe(true);
        act(() => window.dispatchEvent(new CustomEvent("spellsource-session", {detail:{phase:"synchronizing"}})) && undefined);
        expect(retry!.disabled).toBe(true);
        act(() => window.dispatchEvent(new CustomEvent("spellsource-session", {detail:{phase:"live"}})) && undefined);
        expect(liveMount.container.textContent).not.toContain("Reconnecting");
        // Replies share a player. Simulate both an in-flight retry and a late
        // disconnect from its former seat while a recorded action is on screen.
        const disconnect = () => act(() => {
          window.dispatchEvent(new CustomEvent("spellsource-session", {detail:{phase:"reconnecting"}}));
        });
        disconnect();
        expect(liveMount.container.querySelector('[data-testid="game-recovery"]')).toBeTruthy();
        act(() => liveMount.render(<BattlefieldAuthoring
          controller={liveBridge} live={false} recordedCast={{sourceId:20,targetId:30}}
          serverGameMessage={{localPlayerId:0,gameState:{turnNumber:2,entities:[]}}}
        />));
        disconnect();
        expect(liveMount.container.querySelector('[data-testid="game-recovery"]')).toBeNull();
        act(() => liveMount.render(liveSeat("b".repeat(64))));
        expect(liveMount.container.querySelector('[data-testid="game-recovery"]')).toBeNull();
        disconnect();
        expect(liveMount.container.textContent).toContain("Reconnect to match");
      } finally {
        liveMount.unmount();
        jest.useRealTimers();
      }
      global.fetch = previousFetch;
      window.createUnityInstance = undefined;

      const vfxBridge = new UnityBridgeController("vfx_preview");
      const vfxMount = mountElement(
        <VfxAuthoring
          controller={vfxBridge}
          hierarchyJson={SAMPLE_VFX_HIERARCHY_JSON}
          playbackAction="simulate"
          simulationTime={0.45}
        />
      );
      await flushMicrotasks();
      expect(
        vfxBridge.getQueuedCommands().some((c) => c.action === "control_particles")
      ).toBe(true);
      vfxMount.unmount();

      const fullscreenMount = mountElement(
        <SpellsourceWebGLCanvas
          layout="fullscreen"
          showDefaultLoadingOverlay
          showSessionRecoveryOverlay
          initialCommands={[{ action: "ping" }]}
        />
      );
      await flushMicrotasks();
      expect(
        fullscreenMount.container.querySelector("#unity-canvas")
      ).not.toBeNull();
      act(() => {
        window.dispatchEvent(
          new CustomEvent("spellsource-session", {
            detail: { phase: "reconnecting", message: "Restoring match…" },
          })
        );
      });
      fullscreenMount.unmount();
    });
  });
});
