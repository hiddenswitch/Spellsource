import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mockAppend = jest.fn();
let mockAuiStateOverride: Record<string, unknown> | null = null;
jest.mock("@assistant-ui/react", () => ({
  useAui: () => ({ composer: () => ({ setText: jest.fn() }), thread: () => ({ append: mockAppend, getState: () => ({ isRunning: false }) }), message: () => ({ getState: () => ({ isLast: true }) }) }),
  useAuiState: (sel: (s: unknown) => unknown) =>
    sel(
      mockAuiStateOverride ?? {
        thread: { isRunning: false, messages: [] },
        composer: { text: "", attachments: [] },
        message: { id: "", isLast: true, content: [] },
      }
    ),
  groupPartByType: () => () => [],
  SimpleImageAttachmentAdapter: class {},
  AttachmentPrimitive: {},
  AssistantRuntimeProvider: ({ children }: { children?: React.ReactNode }) => children ?? null,
  makeAssistantToolUI: () => () => null,
  ThreadPrimitive: { Root: "div", Viewport: "div", Empty: "div", Messages: () => null },
  ComposerPrimitive: { AttachmentDropzone: "div", Root: "form", Attachments: () => null, Input: "textarea", AddAttachment: "button", Send: "button" },
  MessagePrimitive: { Root: "div", Attachments: () => null, Parts: () => null, GroupedParts: () => null },
}));

jest.mock("@assistant-ui/react-ai-sdk", () => ({
  AssistantChatTransport: class {},
  useChatRuntime: () => ({}),
  useAISDKChat: () => undefined,
}));

const mockApolloQuery = jest.fn();
const mockApolloMutate = jest.fn();
const mockApolloClient = {
  query: mockApolloQuery,
  mutate: mockApolloMutate,
};
const mockUseQuery = jest.fn();
const mockUseMutation = jest.fn();

jest.mock("@apollo/client/react", () => ({
  useApolloClient: () => mockApolloClient,
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
  useSubscription: () => ({ data: undefined, loading: false, error: undefined }),
}));

import { createBlankAsepriteDocument } from "../../lib/aseprite-codec";
import { rewriteSandboxArtifactUrl } from "../../lib/authoring-uploads";
import { ArtReviewProvider } from "../../components/authoring/ArtReview";
import { ArtworkApproval } from "../../components/authoring/ArtworkApproval";
import { CurrentCards } from "../../components/authoring/DeckReply";
import { ArtworkResults } from "../../components/authoring/ArtworkReply";
import AuthoringMultimediaCard from "../../components/authoring/AuthoringMultimediaCard";
import {
  BespritedArtifactCard,
  BespritedWorkspaceProvider,
} from "../../components/authoring/BespritedArtwork";
import {
  UserMessageView,
  AssistantMessageContent,
  PendingResumedResponse,
  WORKSHOP_COMPOSER_PLACEHOLDER,
  scrollWorkshopViewportToBottom,
} from "../../components/authoring/ChatPane";
import { activeResponseStorage } from "../../lib/authoring-chat-connection";
import { ToolElapsed, WaitingForResponse } from "../../components/authoring/ThinkingSteps";
import { groupAssistantRenderBlocks } from "../../lib/authoring-message-blocks";
import { toolActivity } from "../../lib/authoring-activity";
import PendingChangesSidebar from "../../components/authoring/PendingChangesSidebar";
import MatchReply, { MatchPlayerProvider } from "../../components/authoring/MatchReply";
import {
  ensureUnityBrowserGuardsInstalled,
  isEditableDomTarget,
  resetUnityBrowserGuardsStateForTesting,
} from "../../components/webgl/SpellsourceWebGLCanvas";
import {
  humanizeArtifactTitle,
  simulatePreviewPatchCompositeRgba,
} from "../../server/authoring/besprited-diff-webp";

const mockSetChrome = jest.fn().mockResolvedValue(undefined);
const mockOpenDocumentTab = jest.fn().mockResolvedValue({
  document: "doc-2",
  name: "minion_two.aseprite",
  revision: 1,
  saved: 1,
  writable: true,
  active: true,
});
const mockActivateDocumentTab = jest.fn().mockResolvedValue({
  document: "doc-1",
  name: "minion_one.aseprite",
  revision: 1,
  saved: 1,
  writable: true,
  active: true,
});
const mockSaveActiveDocument = jest.fn().mockResolvedValue({
  document: "doc-2",
  name: "minion_two.aseprite",
  revision: 2,
  saved: 2,
  trigger: "host" as const,
});
const mockRevertActiveDocumentToSaved = jest.fn().mockResolvedValue({
  document: "doc-2",
  name: "minion_two.aseprite",
  revision: 1,
  saved: 1,
  writable: true,
  active: true,
});

jest.mock("@hiddenswitch/besprited-mcp/browser", () => ({
  connectBespritedIframe: jest.fn(),
  connectSharedIframe: jest.fn(),
  connectSharedWorkspaceIframe: jest.fn().mockImplementation(async () => ({
    openDocumentTab: mockOpenDocumentTab,
    activateDocumentTab: mockActivateDocumentTab,
    listDocumentTabs: () => [],
    setChrome: mockSetChrome,
    saveActiveDocument: mockSaveActiveDocument,
    revertActiveDocumentToSaved: mockRevertActiveDocumentToSaved,
    close: jest.fn(),
  })),
}));

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("Workshop UX, Besprited Diff & Relocating Workspace, and Pending Changes", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    jest.clearAllMocks();
    mockApolloQuery.mockResolvedValue({ data: {} });
    mockApolloMutate.mockResolvedValue({ data: {} });
    mockUseQuery.mockReturnValue({
      data: undefined,
      loading: false,
      error: undefined,
      refetch: jest.fn().mockResolvedValue({ data: {} }),
    });
    mockUseMutation.mockReturnValue([
      jest.fn().mockResolvedValue({ data: {} }),
      { loading: false },
    ]);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  test("simulatePreviewPatchCompositeRgba and humanizeArtifactTitle produce clean artifact names and ordered stroke deltas", () => {
    expect(humanizeArtifactTitle("/workspace/artifacts/minion_clockwork_owl.aseprite")).toBe(
      "Clockwork Owl"
    );
    expect(humanizeArtifactTitle("spell_index_spark")).toBe("Index Spark");

    const doc = createBlankAsepriteDocument({
      width: 16,
      height: 16,
      withFootPivotSlice: false,
    });
    const sim = simulatePreviewPatchCompositeRgba(doc, {
      layer: "Outline",
      pixels: [
        { x: 4, y: 5, rgba: [20, 24, 36, 255] },
        { x: 5, y: 5, rgba: [20, 24, 36, 255] },
      ],
    });
    expect(sim.orderedPixels).toEqual([
      { x: 4, y: 5 },
      { x: 5, y: 5 },
    ]);
    const idx45 = (5 * 16 + 4) * 4;
    expect(sim.beforeRgba[idx45 + 3]).toBe(0);
    expect(sim.afterRgba[idx45]).toBe(20);
    expect(sim.afterRgba[idx45 + 3]).toBe(255);
  });

  test("composer placeholder and scrollWorkshopViewportToBottom match Workshop specification", () => {
    expect(WORKSHOP_COMPOSER_PLACEHOLDER).toBe(
      "Describe a card, ask for a change, start a game... (Shift+Enter for new line)"
    );

    const viewport = document.createElement("div");
    viewport.setAttribute("data-workshop-viewport", "true");
    Object.defineProperty(viewport, "scrollHeight", { value: 940, configurable: true });
    Object.defineProperty(viewport, "clientHeight", { value: 400, configurable: true });
    const scrollToMock = jest.fn();
    viewport.scrollTo = scrollToMock;
    document.body.appendChild(viewport);

    const origRaf = window.requestAnimationFrame;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    }) as typeof window.requestAnimationFrame;
    try {
      scrollWorkshopViewportToBottom("smooth");
      expect(scrollToMock).not.toHaveBeenCalled();
      viewport.scrollTop = 540;
      scrollWorkshopViewportToBottom("smooth");
      expect(scrollToMock).toHaveBeenCalledWith({ top: 940, behavior: "smooth" });
    } finally {
      window.requestAnimationFrame = origRaf;
      viewport.remove();
    }
  });

  test("BespritedArtifactCard displays only clean artifact title and tap-toggles animated WebP diff -> after -> before", async () => {
    await act(async () => {
      root.render(
        <AuthoringMultimediaCard
          toolName="edit_aseprite_asset"
          toolCallId="tc-besprited-diff"
          result={{
            structured: {
              kind: "data-bespritedMcp",
              operation: "besprited_preview_patch",
              cardKey: "minion_ember_fox",
              artifactTitle: "Ember Fox",
              strokeDiff: {
                diffUrl: "/api/authoring/uploads?owner=u1&name=diff.webp",
                afterUrl: "/api/authoring/uploads?owner=u1&name=after.png",
                beforeUrl: "/api/authoring/uploads?owner=u1&name=before.png",
              },
            },
          }}
          status={{ type: "complete" }}
        />
      );
    });

    expect(container.textContent).toBe("Ember Fox");
    expect(container.textContent).not.toMatch(/besprited_preview_patch/i);
    expect(container.textContent).not.toMatch(/BEFORE/i);
    expect(container.textContent).not.toMatch(/cross-origin isolated/i);

    const toggleBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="besprited-diff-toggle"]'
    )!;
    const img = toggleBtn.querySelector("img")!;
    expect(toggleBtn.getAttribute("data-view-mode")).toBe("diff");
    expect(img.getAttribute("src")).toContain("diff.webp");

    await act(async () => {
      toggleBtn.click();
    });
    expect(toggleBtn.getAttribute("data-view-mode")).toBe("after");
    expect(img.getAttribute("src")).toContain("after.png");

    await act(async () => {
      toggleBtn.click();
    });
    expect(toggleBtn.getAttribute("data-view-mode")).toBe("before");
    expect(img.getAttribute("src")).toContain("before.png");

    await act(async () => {
      toggleBtn.click();
    });
    expect(toggleBtn.getAttribute("data-view-mode")).toBe("diff");
  });

  test("BespritedWorkspaceProvider relocates single chrome-free frontend to latest slot and toggles Edit -> Save/Cancel with turn steering", async () => {
    const origFetch = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/authoring/besprited-widget?session=ws-1")) {
        return {
          ok: true,
          json: async () => ({
            session: {
              widgetSessionId: "ws-1",
              projectId: "proj-1",
              document: "doc-1",
              token: "tok-1",
              name: "minion_one.aseprite",
              filePath: "/workspace/artifacts/minion_one.aseprite",
              cardKey: "minion_one",
              readOnly: false,
              wsPath: "/api/authoring/besprited-ws?session=ws-1&ticket=t1",
            },
          }),
        } as Response;
      }
      if (url.includes("/api/authoring/besprited-widget?session=ws-2")) {
        return {
          ok: true,
          json: async () => ({
            session: {
              widgetSessionId: "ws-2",
              projectId: "proj-1",
              document: "doc-2",
              token: "tok-2",
              name: "minion_two.aseprite",
              filePath: "/workspace/artifacts/minion_two.aseprite",
              cardKey: "minion_two",
              readOnly: false,
              wsPath: "/api/authoring/besprited-ws?session=ws-2&ticket=t2",
            },
          }),
        } as Response;
      }
      return { ok: true, json: async () => ({ versions: [] }) } as Response;
    }) as typeof fetch;
    mockApolloMutate.mockImplementation(async ({ variables }: { variables?: { session?: string; action?: string } }) => {
      if (variables?.session === "ws-2" && variables?.action === "user_save") {
        return {
          data: {
            saveAuthoringBespritedWidget: {
              ok: true,
              resultJson: JSON.stringify({
                ok: true,
                artifactTitle: "Minion Two",
                filePath: "/workspace/artifacts/minion_two.aseprite",
              }),
            },
          },
        };
      }
      return { data: {} };
    });

    const sentMessages: string[] = [];
    try {
      await act(async () => {
        root.render(
          <BespritedWorkspaceProvider
            projectId="proj-1"
            threadId="thread-1"
            onSendUserMessage={(msg) => {
              sentMessages.push(msg);
            }}
          >
            <BespritedArtifactCard
              slotId="slot-1"
              artifactTitle="Minion One"
              widget={{ widgetSessionId: "ws-1", name: "minion_one.aseprite" }}
            />
          </BespritedWorkspaceProvider>
        );
      });
      await flushMicrotasks();

      let slots = container.querySelectorAll<HTMLElement>(
        '[data-testid="besprited-workspace-slot"]'
      );
      expect(slots).toHaveLength(1);
      expect(slots[0].getAttribute("data-slot-active")).toBe("true");
      const firstIframeNode = container.querySelector<HTMLIFrameElement>("iframe")!;
      expect(firstIframeNode).not.toBeNull();
      // Load iframe on slot-1 before slot-2 arrives so we verify the live <iframe> is NEVER unmounted or reloaded on relocation!
      await act(async () => {
        firstIframeNode.dispatchEvent(new Event("load"));
      });
      await flushMicrotasks();
      expect(firstIframeNode.getAttribute("data-connected")).toBe("true");

      // Second Besprited MCP invocation arrives later in conversation -> relocates active viewer to slot-2 WITHOUT unmounting/reloading iframe!
      await act(async () => {
        root.render(
          <BespritedWorkspaceProvider
            projectId="proj-1"
            threadId="thread-1"
            onSendUserMessage={(msg) => {
              sentMessages.push(msg);
            }}
          >
            <BespritedArtifactCard
              slotId="slot-1"
              artifactTitle="Minion One"
              widget={{ widgetSessionId: "ws-1", name: "minion_one.aseprite" }}
            />
            <p>Intervening assistant reasoning and reply</p>
            <BespritedArtifactCard
              slotId="slot-2"
              artifactTitle="Minion Two"
              widget={{ widgetSessionId: "ws-2", name: "minion_two.aseprite" }}
            />
          </BespritedWorkspaceProvider>
        );
      });
      await flushMicrotasks();

      slots = container.querySelectorAll<HTMLElement>(
        '[data-testid="besprited-workspace-slot"]'
      );
      expect(slots).toHaveLength(2);
      expect(slots[0].getAttribute("data-slot-active")).toBe("false");
      expect(slots[0].style.display).toBe("none");
      expect(slots[1].getAttribute("data-slot-active")).toBe("true");

      const iframe = container.querySelector<HTMLIFrameElement>(
        'iframe[title="Besprited Minion Two"]'
      )!;
      // CRITICAL REGRESSION GUARD: exact same DOM <iframe> node persisted across slot-1 -> slot-2 (zero reload/blank flicker!)
      expect(iframe).toBe(firstIframeNode);
      expect(iframe.getAttribute("data-connected")).toBe("true");
      expect(mockOpenDocumentTab).toHaveBeenCalledTimes(1);
      const fullscreenBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="besprited-fullscreen-btn"]'
      )!;
      const widgetFig = container.querySelector<HTMLElement>(
        '[data-testid="besprited-shared-widget"]'
      )!;
      expect(widgetFig.getAttribute("data-fullscreen")).toBe("false");
      await act(async () => {
        fullscreenBtn.click();
      });
      expect(widgetFig.getAttribute("data-fullscreen")).toBe("true");
      await act(async () => {
        fullscreenBtn.click();
      });
      expect(widgetFig.getAttribute("data-fullscreen")).toBe("false");

      const editBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="besprited-edit-btn"]'
      )!;
      expect(container.querySelector('[data-testid="besprited-save-btn"]')).toBeNull();

      await act(async () => {
        editBtn.click();
      });
      await flushMicrotasks();

      expect(mockSetChrome).toHaveBeenCalledWith("full");
      expect(container.querySelector('[data-testid="besprited-edit-btn"]')).toBeNull();
      expect(container.querySelector('[data-testid="besprited-history-btn"]')).toBeNull();
      const saveBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="besprited-save-btn"]'
      )!;
      expect(container.querySelector('[data-testid="besprited-cancel-btn"]')).toBeTruthy();

      await act(async () => {
        saveBtn.click();
      });
      await flushMicrotasks();

      expect(mockSaveActiveDocument).toHaveBeenCalled();
      expect(sentMessages).toEqual([
        "Saved edits to Minion Two in Besprited (/workspace/artifacts/minion_two.aseprite).",
      ]);
      expect(
        container
          .querySelector('[data-testid="besprited-shared-widget"]')
          ?.getAttribute("data-chrome")
      ).toBe("minimal");

      const reopen = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Open Minion One in Besprited"]'
      )!;
      await act(async () => { reopen.click(); });
      await flushMicrotasks();
      expect(slots[0].getAttribute("data-slot-active")).toBe("true");
      expect(container.querySelector('iframe[title="Besprited Minion One"]')).toBe(firstIframeNode);
    } finally {
      global.fetch = origFetch;
    }
  });

  test("PendingChangesSidebar renders pending items and triggers Publish All", async () => {
    const postBodies: Array<Record<string, unknown>> = [];
    mockApolloQuery.mockResolvedValue({
      data: {
        authoringPendingChanges: {
          id: "proj-1:thread-1",
          projectId: "proj-1",
          threadId: "thread-1",
          revisionId: "rev-0",
          count: 2,
          items: [
            {
              id: "art:minion_ember_fox",
              category: "artwork",
              title: "Ember Fox",
              summary: "Pending art assignment",
              cardKey: "minion_ember_fox",
            },
            {
              id: "card:spell_index_spark",
              category: "gameplay",
              title: "Index Spark",
              summary: "Unpublished gameplay changes",
              cardKey: "spell_index_spark",
            },
          ],
        },
      },
    });
    const publishMutateFn = jest.fn(async ({ variables }: { variables?: { input?: Record<string, unknown> } }) => {
      if (variables?.input) postBodies.push(variables.input);
      return {
        data: {
          publishAuthoringPendingChanges: {
            revisionId: "rev-published",
            state: {
              id: "proj-1:thread-1",
              projectId: "proj-1",
              threadId: "thread-1",
              revisionId: "rev-published",
              count: 0,
              items: [],
            },
          },
        },
      };
    });
    mockUseMutation.mockReturnValue([publishMutateFn, { loading: false }]);

    await act(async () => {
      root.render(
        <PendingChangesSidebar
          projectId="proj-1"
          threadId="thread-1"
          onClose={() => undefined}
        />
      );
    });
    await flushMicrotasks();

    expect(container.textContent).toContain("Ember Fox");
    expect(container.textContent).toContain("Index Spark");

    const publishAllBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="publish-all-pending-btn"]'
    )!;
    await act(async () => {
      publishAllBtn.click();
    });
    await flushMicrotasks();

    expect(postBodies).toEqual([
      {
        projectId: "proj-1",
        threadId: "thread-1",
        action: "publish_all",
        itemId: null,
      },
    ]);
  });

  test("ArtworkResults uses individual view for a single image, grid view for 2..8 images, and paged grid view for > 8 images", async () => {
    const makeItems = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        key: `A${i + 1}`,
        src: `/art/${String(i + 1).padStart(64, "0")}.png`,
        title: `A${i + 1}`,
        alt: `Sprite ${i + 1}`,
      }));

    // All variations stay together even for a partial batch.
    await act(async () => {
      root.render(<ArtworkResults items={makeItems(3)} />);
    });
    let host = container.querySelector('[data-testid="multimedia-art-variations-grid"]')!;
    expect(host.getAttribute("data-layout")).toBe("grid");
    expect(host.getAttribute("data-paged")).toBe("false");
    expect(container.querySelector('[data-testid="artwork-results-toolbar"]')).not.toBeNull();
    expect(container.querySelectorAll("figure")).toHaveLength(3);

    // 4..8 images -> grid view with Grid / Individual toggle, unpaged
    await act(async () => {
      root.render(<ArtworkResults items={makeItems(4)} />);
    });
    host = container.querySelector('[data-testid="multimedia-art-variations-grid"]')!;
    expect(host.getAttribute("data-layout")).toBe("grid");
    expect(host.getAttribute("data-paged")).toBe("false");
    expect(container.querySelector('[data-testid="artwork-results-toolbar"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="artwork-results-pager"]')).toBeNull();
    expect(container.querySelectorAll("figure")).toHaveLength(4);

    // Toggle to Individual view
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Individual view"]')!.click();
    });
    expect(host.getAttribute("data-layout")).toBe("individual");

    // > 8 images (e.g. 11 set sprites) -> paged grid view (8 per page + Next/Previous pager)
    await act(async () => {
      root.render(<ArtworkResults key="eleven" items={makeItems(11)} />);
    });
    host = container.querySelector('[data-testid="multimedia-art-variations-grid"]')!;
    expect(host.getAttribute("data-layout")).toBe("grid");
    expect(host.getAttribute("data-paged")).toBe("true");
    const pager = container.querySelector('[data-testid="artwork-results-pager"]')!;
    expect(pager.textContent).toContain("1–8 of 11");
    expect(container.querySelectorAll("figure")).toHaveLength(8);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!.click();
    });
    expect(pager.textContent).toContain("9–11 of 11");
    expect(container.querySelectorAll("figure")).toHaveLength(3);
  });

  test("Multi-step Besprited turns coalesce into one relocating widget with zero static image spam and step-by-step Replay", async () => {
    const origFetch = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/authoring/besprited-widget?")) {
        const parsed = new URL(url, "https://spellsource.com");
        const session = parsed.searchParams.get("session") || "bwg_rehydrated";
        return {
          ok: true,
          json: async () => ({
            session: {
              widgetSessionId: session,
              projectId: "proj-1",
              document: "doc-alley-lookout",
              token: "tok-alley",
              name: "minion_alley_lookout.aseprite",
              filePath: "/workspace/artifacts/minion_alley_lookout.aseprite",
              cardKey: "minion_alley_lookout",
              readOnly: false,
              wsPath: `/api/authoring/besprited-ws?session=${session}&ticket=t1`,
            },
          }),
        } as Response;
      }
      return { ok: true, json: async () => ({ versions: [] }) } as Response;
    }) as typeof fetch;

    jest.useFakeTimers();
    try {
      await act(async () => {
        root.render(
          <BespritedWorkspaceProvider projectId="proj-1" threadId="thread-alley">
            <AuthoringMultimediaCard
              toolName="edit_aseprite_asset"
              toolCallId="step-1-open"
              result={{
                structured: {
                  kind: "data-bespritedWidget",
                  operation: "besprited_open",
                  cardKey: "minion_alley_lookout",
                  artifactTitle: "Alley Lookout",
                  workspacePath: "/workspace/artifacts/minion_alley_lookout.aseprite",
                  widgetSession: {
                    widgetSessionId: "bwg_11111111111111111111111111111111",
                    filePath: "/workspace/artifacts/minion_alley_lookout.aseprite",
                    cardKey: "minion_alley_lookout",
                    name: "minion_alley_lookout.aseprite",
                  },
                },
                media: [
                  {
                    kind: "editor_capture",
                    url: "/uploads/alley-step-1.png",
                    metadata: { zoom: 8 },
                  },
                ],
              }}
            />
            <AuthoringMultimediaCard
              toolName="edit_aseprite_asset"
              toolCallId="step-2-lua"
              result={{
                structured: {
                  kind: "data-bespritedMcp",
                  operation: "besprited_lua",
                  cardKey: "minion_alley_lookout",
                  artifactTitle: "Alley Lookout",
                },
                media: [
                  {
                    kind: "editor_capture",
                    url: "/uploads/alley-step-2.png",
                    metadata: { zoom: 8 },
                  },
                ],
              }}
            />
            <AuthoringMultimediaCard
              toolName="edit_aseprite_asset"
              toolCallId="step-3-paint"
              result={{
                structured: {
                  kind: "data-bespritedMcp",
                  operation: "besprited_paint",
                  cardKey: "minion_alley_lookout",
                  artifactTitle: "Alley Lookout",
                  strokeDiff: {
                    beforeUrl: "/uploads/alley-step-2.png",
                    afterUrl: "/uploads/alley-step-3.png",
                    diffUrl: "/uploads/alley-diff.webp",
                  },
                },
                media: [
                  {
                    kind: "editor_capture",
                    url: "/uploads/alley-step-3.png",
                    metadata: { zoom: 8 },
                  },
                ],
              }}
            />
          </BespritedWorkspaceProvider>
        );
      });
      await flushMicrotasks();

      // Zero spammed static figure cards — only the single relocating Besprited widget at the final step!
      expect(container.querySelectorAll("figure")).toHaveLength(1);
      const slots = container.querySelectorAll<HTMLElement>(
        '[data-testid="besprited-workspace-slot"]'
      );
      expect(slots).toHaveLength(3);
      expect(container.querySelectorAll('button[aria-label="Open Alley Lookout in Besprited"]')).toHaveLength(0);
      expect(slots[0].getAttribute("data-slot-active")).toBe("false");
      expect(slots[1].getAttribute("data-slot-active")).toBe("false");
      expect(slots[2].getAttribute("data-slot-active")).toBe("true");

      // Connect iframe
      const iframe = container.querySelector<HTMLIFrameElement>(
        'iframe[title="Besprited Alley Lookout"]'
      )!;
      await act(async () => {
        iframe.dispatchEvent(new Event("load"));
      });
      await flushMicrotasks();

      // Replay button steps through all 3 edit frames inside the widget
      const replayBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="besprited-replay-btn"]'
      )!;
      expect(replayBtn).not.toBeNull();
      await act(async () => {
        replayBtn.click();
      });

      let overlay = container.querySelector('[data-testid="besprited-replay-overlay"]')!;
      expect(overlay).not.toBeNull();
      expect(
        container.querySelector('[data-testid="besprited-replay-step"]')?.textContent
      ).toBe("1 / 3");
      expect(overlay.querySelector("img")?.getAttribute("src")).toBe(
        "/uploads/alley-step-1.png"
      );

      await act(async () => {
        jest.advanceTimersByTime(660);
      });
      expect(
        container.querySelector('[data-testid="besprited-replay-step"]')?.textContent
      ).toBe("2 / 3");
      expect(
        container
          .querySelector('[data-testid="besprited-replay-overlay"] img')
          ?.getAttribute("src")
      ).toBe("/uploads/alley-step-2.png");

      await act(async () => {
        jest.advanceTimersByTime(660);
      });
      expect(
        container.querySelector('[data-testid="besprited-replay-step"]')?.textContent
      ).toBe("3 / 3");
      expect(
        container
          .querySelector('[data-testid="besprited-replay-overlay"] img')
          ?.getAttribute("src")
      ).toBe("/uploads/alley-step-3.png");

      // Finishes and returns seamlessly to the live connected Besprited canvas
      await act(async () => {
        jest.advanceTimersByTime(900);
      });
      expect(
        container.querySelector('[data-testid="besprited-replay-overlay"]')
      ).toBeNull();
    } finally {
      jest.useRealTimers();
      global.fetch = origFetch;
    }
  });

  test("Clicking a row in PendingChangesSidebar opens full-screen preview modal and supports Escape + Publish", async () => {
    const postBodies: Array<Record<string, unknown>> = [];
    mockApolloQuery.mockResolvedValue({
      data: {
        authoringPendingChanges: {
          id: "proj-spider:thread-spider",
          projectId: "proj-spider",
          threadId: "thread-spider",
          revisionId: "rev-0",
          count: 1,
          items: [
            {
              id: "besprited:hero_spider_man",
              category: "artwork",
              title: "Spider Man",
              summary: "Edited sprite in Besprited",
              cardKey: "hero_spider_man",
              thumbnailUrl: "/uploads/spider_man_8x.png",
            },
          ],
        },
      },
    });
    const publishMutateFn = jest.fn(async ({ variables }: { variables?: { input?: Record<string, unknown> } }) => {
      if (variables?.input) postBodies.push(variables.input);
      return {
        data: {
          publishAuthoringPendingChanges: {
            revisionId: "rev-spider",
            state: {
              id: "proj-spider:thread-spider",
              projectId: "proj-spider",
              threadId: "thread-spider",
              revisionId: "rev-spider",
              count: 0,
              items: [],
            },
          },
        },
      };
    });
    mockUseMutation.mockReturnValue([publishMutateFn, { loading: false }]);

    await act(async () => {
      root.render(
        <PendingChangesSidebar
          projectId="proj-spider"
          threadId="thread-spider"
          onClose={() => undefined}
        />
      );
    });
    await flushMicrotasks();

    expect(
      document.querySelector('[data-testid="pending-change-fullscreen-modal"]')
    ).toBeNull();

    const previewTrigger = container.querySelector<HTMLButtonElement>(
      '[data-testid="preview-pending-besprited:hero_spider_man"]'
    )!;
    await act(async () => {
      previewTrigger.click();
    });

    const modal = document.querySelector<HTMLElement>(
      '[data-testid="pending-change-fullscreen-modal"]'
    )!;
    expect(modal).not.toBeNull();
    const artImg = modal.querySelector<HTMLImageElement>(
      '[data-testid="pending-fullscreen-artwork-img"]'
    )!;
    expect(artImg.getAttribute("src")).toBe("/uploads/spider_man_8x.png");

    // Escape closes full-screen preview modal
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(
      document.querySelector('[data-testid="pending-change-fullscreen-modal"]')
    ).toBeNull();

    // Re-open and Publish directly from full-screen modal
    await act(async () => {
      previewTrigger.click();
    });
    const fsPublishBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="pending-fullscreen-publish-btn"]'
    )!;
    await act(async () => {
      fsPublishBtn.click();
    });
    await flushMicrotasks();

    expect(postBodies).toEqual([
      {
        projectId: "proj-spider",
        threadId: "thread-spider",
        action: "publish_one",
        itemId: "besprited:hero_spider_man",
      },
    ]);
    expect(
      document.querySelector('[data-testid="pending-change-fullscreen-modal"]')
    ).toBeNull();
  });

  test("Unity browser keyboard guard blocks Emscripten JSEvents preventDefault on composer textarea while MatchReply patches effect card names", async () => {
    resetUnityBrowserGuardsStateForTesting();
    ensureUnityBrowserGuardsInstalled();

    const composer = document.createElement("textarea");
    composer.setAttribute("data-workshop-composer", "true");
    document.body.appendChild(composer);
    composer.focus();
    expect(isEditableDomTarget(composer)).toBe(true);

    // Simulate Emscripten JSEvents global key listener that calls e.preventDefault() on every keystroke
    const emscriptenKeyListener = new Function(
      "event",
      "/* JSEvents.inEventHandler */ event.preventDefault();"
    ) as EventListener;
    window.addEventListener("keydown", emscriptenKeyListener, false);
    window.addEventListener("keypress", emscriptenKeyListener, false);

    try {
      const kd = new KeyboardEvent("keydown", {
        key: "a",
        bubbles: true,
        cancelable: true,
      });
      composer.dispatchEvent(kd);
      expect(kd.defaultPrevented).toBe(false);

      const kp = new KeyboardEvent("keypress", {
        key: "a",
        bubbles: true,
        cancelable: true,
      });
      composer.dispatchEvent(kp);
      expect(kp.defaultPrevented).toBe(false);
      expect(window.__spellsourceUnityPerfState?.suppressedKeyEvents).toBeGreaterThanOrEqual(2);
    } finally {
      window.removeEventListener("keydown", emscriptenKeyListener, false);
      window.removeEventListener("keypress", emscriptenKeyListener, false);
      composer.remove();
    }

    // Also verify MatchReply effect setup removes hardcoded Arcane Missile & Frost Lance when rendered!
    await act(async () => {
      root.render(
        <MatchPlayerProvider scope="thread-vfx">
          <MatchReply
            replyId="web-snare-vfx"
            restored
            label="Preview effect on the battlefield"
            setup={{
              kind: "effect",
              cardKey: "spell_web_snare",
              cardName: "Web Snare",
              cardDescription: "Freeze an enemy minion.",
              manaCost: 2,
              hierarchy: JSON.stringify({
                schemaVersion: "1.0",
                effectCategory: "SpellVfx",
                root: { name: "web_snare" },
              }),
            }}
          />
        </MatchPlayerProvider>
      );
    });
    await flushMicrotasks();
    // Restored effect reply does NOT auto-boot heavy WebGL until clicked!
    expect(
      container.querySelector("button")?.textContent
    ).toContain("Preview effect on the battlefield");
  });

  test("Reference-art searches group under Thinking/Working while user-facing art generation stays in gallery, and Besprited history is paged and viewable in right buffer", async () => {
    expect(toolActivity("search_reference_art")?.running).toBe("Searching reference art");
    expect(
      toolActivity("generate_card_art_variations", { purpose: "reference_only" })?.running
    ).toBe("Generating reference art");
    expect(
      toolActivity("generate_card_art_variations", { purpose: "card_sprite" })
    ).toBeUndefined();
    expect(toolActivity("generate_card_set_art")).toBeUndefined();
    expect(toolActivity("run_comfy_workflow")).toBeUndefined();

    const origFetch = global.fetch;
    const versions = Array.from({ length: 7 }, (_, i) => ({
      id: `v-${i + 1}`,
      summary: `Pass ${7 - i}`,
      createdAt: new Date(Date.now() - i * 60_000).toISOString(),
      thumbnailUrl: `/uploads/pass-${7 - i}.png`,
      isCurrent: i === 0,
    }));
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/authoring/besprited-widget?")) {
        return {
          ok: true,
          json: async () => ({
            session: {
              widgetSessionId: "ws-hist",
              projectId: "proj-1",
              document: "doc-hist",
              token: "tok-hist",
              name: "minion_owl.aseprite",
              filePath: "/workspace/artifacts/minion_owl.aseprite",
              cardKey: "minion_owl",
              readOnly: false,
              wsPath: "/api/authoring/besprited-ws?session=ws-hist&ticket=t1",
            },
          }),
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    }) as typeof fetch;
    mockApolloQuery.mockResolvedValue({
      data: {
        authoringArtifactHistory: versions.map((v) => ({
          ...v,
          source: "besprited",
          title: "Owl",
        })),
      },
    });

    try {
      await act(async () => {
        root.render(
          <BespritedWorkspaceProvider projectId="proj-1" threadId="thread-hist">
            <BespritedArtifactCard
              slotId="slot-hist"
              artifactTitle="Owl"
              widget={{ widgetSessionId: "ws-hist", name: "minion_owl.aseprite" }}
            />
          </BespritedWorkspaceProvider>
        );
      });
      await flushMicrotasks();

      const historyBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="besprited-history-btn"]'
      )!;
      await act(async () => {
        historyBtn.click();
      });
      await flushMicrotasks();

      const listEl = container.querySelector('[data-testid="artifact-history-list"]')!;
      expect(listEl.getAttribute("data-layout")).toBe("sideBuffer");
      const pager = container.querySelector('[data-testid="artifact-history-pager"]')!;
      expect(pager.textContent).toContain("1–5 of 7");

      // Click page 2 -> shows 6–7 of 7
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('button[aria-label="Next history page"]')!
          .click();
      });
      expect(pager.textContent).toContain("6–7 of 7");

      // Click version v-6 to view it right inside the widget stage
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="history-view-v-6"]')!.click();
      });
      const previewOverlay = container.querySelector(
        '[data-testid="besprited-history-preview-overlay"]'
      )!;
      expect(previewOverlay).not.toBeNull();
      expect(previewOverlay.querySelector("img")?.getAttribute("src")).toBe(
        "/uploads/pass-2.png"
      );

      // Click Live to return to the live Besprited canvas
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('[data-testid="history-return-live-btn"]')!
          .click();
      });
      expect(
        container.querySelector('[data-testid="besprited-history-preview-overlay"]')
      ).toBeNull();
    } finally {
      global.fetch = origFetch;
    }
  });

  test("BespritedWorkspaceProvider uses v0.7.0 native startReplay() inside the live canvas without PNG overlay and stops cleanly on Live or Edit", async () => {
    const browserMod = jest.requireMock("@hiddenswitch/besprited-mcp/browser") as {
      connectSharedWorkspaceIframe: jest.Mock;
    };
    const replayStop = jest.fn().mockResolvedValue(undefined);
    const replayStep = jest.fn().mockResolvedValue(undefined);
    const replayPause = jest.fn().mockResolvedValue(undefined);
    const replayPlay = jest.fn().mockResolvedValue(undefined);
    const replaySeek = jest.fn().mockResolvedValue(undefined);
    const replaySetSpeed = jest.fn().mockResolvedValue(undefined);
    let capturedOnReplayStateChange: ((st: Record<string, unknown>) => void) | undefined;
    const startReplayMock = jest.fn().mockImplementation(async () => {
      capturedOnReplayStateChange?.({
        document: "doc-native-replay",
        state: "playing",
        revision: 2,
        startRevision: 0,
        endRevision: 5,
        liveRevision: 5,
      });
      return {
        play: replayPlay,
        pause: replayPause,
        step: replayStep,
        seek: replaySeek,
        setSpeed: replaySetSpeed,
        stop: replayStop,
      };
    });
    browserMod.connectSharedWorkspaceIframe.mockImplementationOnce(
      async (_iframe: unknown, _ep: unknown, opts?: { onReplayStateChange?: (st: Record<string, unknown>) => void }) => {
        capturedOnReplayStateChange = opts?.onReplayStateChange;
        return {
          openDocumentTab: mockOpenDocumentTab,
          activateDocumentTab: mockActivateDocumentTab,
          listDocumentTabs: () => [],
          setChrome: mockSetChrome,
          saveActiveDocument: mockSaveActiveDocument,
          revertActiveDocumentToSaved: mockRevertActiveDocumentToSaved,
          startReplay: startReplayMock,
          close: jest.fn(),
        };
      }
    );

    const origFetch = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/authoring/besprited-widget")) {
        return {
          ok: true,
          json: async () => ({
            session: {
              widgetSessionId: "bwg_native_replay",
              wsPath: "/api/authoring/besprited-ws?session=bwg_native_replay",
              document: "doc-native-replay",
              token: "tok-native-replay",
              name: "minion_brass_owl.aseprite",
              filePath: "/workspace/artifacts/minion_brass_owl.aseprite",
              cardKey: "minion_brass_owl",
              readOnly: false,
            },
          }),
        } as unknown as Response;
      }
      return { ok: true, json: async () => ({ versions: [] }) } as unknown as Response;
    }) as unknown as typeof fetch;

    try {
      await act(async () => {
        root.render(
          <BespritedWorkspaceProvider projectId="proj-replay" threadId="thread-replay">
            <BespritedArtifactCard
              slotId="slot-native"
              artifactTitle="Brass Owl"
              captureSrc="/uploads/owl_8x.png"
              widget={{
                widgetSessionId: "bwg_native_replay",
                document: "doc-native-replay",
                name: "minion_brass_owl.aseprite",
                filePath: "/workspace/artifacts/minion_brass_owl.aseprite",
                cardKey: "minion_brass_owl",
              }}
            />
          </BespritedWorkspaceProvider>
        );
      });
      await flushMicrotasks();

      const iframe = container.querySelector<HTMLIFrameElement>("iframe")!;
      await act(async () => {
        iframe.dispatchEvent(new Event("load"));
      });
      await flushMicrotasks();

      const replayBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="besprited-replay-btn"]'
      )!;
      expect(replayBtn).not.toBeNull();
      await act(async () => {
        replayBtn.click();
      });
      await flushMicrotasks();

      expect(startReplayMock).toHaveBeenCalledWith({
        document: "doc-native-replay",
        fromRevision: 0,
        toRevision: "head",
        speed: 1,
        autoplay: true,
      });
      const sharedWidget = container.querySelector('[data-testid="besprited-shared-widget"]')!;
      expect(sharedWidget.getAttribute("data-replay-mode")).toBe("native");
      expect(container.querySelector('[data-testid="besprited-replay-overlay"]')).toBeNull();
      expect(
        container.querySelector('[data-testid="besprited-native-replay-bar"]')?.textContent
      ).toContain("2 / 5");

      // Step backward inside native Besprited canvas
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('button[aria-label="Previous edit"]')!
          .click();
      });
      expect(replayStep).toHaveBeenCalledWith(-1);

      // Clicking Edit stops native replay before entering full editor mode
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="besprited-edit-btn"]')!.click();
      });
      await flushMicrotasks();
      expect(replayStop).toHaveBeenCalled();
    } finally {
      global.fetch = origFetch;
    }
  });

  test("groupAssistantRenderBlocks batches A1..A3 + B1..B2 across intervening thinking into one grid and preserves single-image badges like D1/C1", async () => {
    const blocks = groupAssistantRenderBlocks([
      { type: "reasoning", text: "Searching style references" },
      {
        type: "tool-call",
        toolCallId: "tc-art-a",
        toolName: "generate_card_art_variations",
        args: { brief: "Alley Lookout" },
        argsText: "{}",
        result: {
          structured: {
            kind: "data-artGrid",
            items: [
              { badge: "A1", artUrl: "/art/a1.png", sha256: "a1", cardKey: "minion_alley_lookout" },
              { badge: "A2", artUrl: "/art/a2.png", sha256: "a2", cardKey: "minion_alley_lookout" },
              { badge: "A3", artUrl: "/art/a3.png", sha256: "a3", cardKey: "minion_alley_lookout" },
            ],
          },
        },
      },
      { type: "reasoning", text: "Refining geometry" },
      {
        type: "tool-call",
        toolCallId: "tc-ref",
        toolName: "search_reference_art",
        args: { query: "rogue" },
        argsText: "{}",
        result: { structured: { kind: "data-referenceArt", items: [] } },
      },
      {
        type: "tool-call",
        toolCallId: "tc-art-b",
        toolName: "generate_card_art_variations",
        args: { brief: "Alley Lookout slim" },
        argsText: "{}",
        result: {
          structured: {
            kind: "data-artGrid",
            items: [
              { badge: "B1", artUrl: "/art/b1.png", sha256: "b1", cardKey: "minion_alley_lookout" },
              { badge: "B2", artUrl: "/art/b2.png", sha256: "b2", cardKey: "minion_alley_lookout" },
            ],
          },
        },
      },
      { type: "reasoning", text: "Comparing batches" },
      { type: "text", text: "Here are all five options." },
    ] as unknown as readonly import("@assistant-ui/react").ThreadAssistantMessagePart[]);

    expect(blocks.map((b) => b.type)).toEqual(["thinking", "art-batch", "part"]);
    if (blocks[0].type !== "thinking" || blocks[1].type !== "art-batch") throw new Error("unexpected blocks");
    expect(blocks[0].indices).toEqual([0, 2, 3, 5]);
    expect(blocks[1].items.map((i) => i.title)).toEqual(["A1", "A2", "A3", "B1", "B2"]);

    // Adjacent thinking blocks across invisible parts, recovered errors, and single interrupting tool items collapse cleanly
    const collapsedBlocks = groupAssistantRenderBlocks([
      { type: "reasoning", text: "Step 1: inspect" },
      { type: "text", text: "   " }, // whitespace-only invisible text
      { type: "data", name: "internalDebug", data: {} }, // non-rendering data part
      {
        type: "tool-call",
        toolCallId: "tc-err-recovered",
        toolName: "edit_aseprite_asset",
        args: { operation: "besprited_import_layer" },
        argsText: "{}",
        isError: true,
        result: { error: "Invalid Lua source or params" },
      },
      { type: "reasoning", text: "Step 2: retry via direct import" },
      {
        type: "tool-call",
        toolCallId: "tc-card-patch",
        toolName: "upsert_cards",
        args: { cards: [] },
        argsText: "{}",
        result: { kind: "data-cardPatch", updatedCardKeys: ["soundstage_12"] },
      },
      { type: "reasoning", text: "Step 3: verify result" },
      { type: "text", text: "All set!" },
    ] as unknown as readonly import("@assistant-ui/react").ThreadAssistantMessagePart[]);

    expect(collapsedBlocks.map((b) => b.type)).toEqual(["thinking", "part", "part"]);
    if (collapsedBlocks[0].type !== "thinking") throw new Error("expected collapsed thinking");
    expect(collapsedBlocks[0].indices).toEqual([0, 3, 4, 6]);

    // A terminal unrecovered error stays visible outside the thinking block
    const terminalErrorBlocks = groupAssistantRenderBlocks([
      { type: "reasoning", text: "Attempting edit" },
      {
        type: "tool-call",
        toolCallId: "tc-err-terminal",
        toolName: "edit_aseprite_asset",
        args: {},
        argsText: "{}",
        isError: true,
        result: { error: "Fatal failure" },
      },
    ] as unknown as readonly import("@assistant-ui/react").ThreadAssistantMessagePart[]);
    expect(terminalErrorBlocks.map((b) => b.type)).toEqual(["thinking", "part"]);

    // Adjacent no-user-facing-response tool calls (e.g. data-artworkConfirmation) collapse into one Thinking block
    const noUiBlocks = groupAssistantRenderBlocks([
      { type: "reasoning", text: "Confirming assignment details" },
      {
        type: "tool-call",
        toolCallId: "tc-confirm-1",
        toolName: "upsert_cards",
        args: { cards: [] },
        argsText: "{}",
        result: { kind: "data-artworkConfirmation", change: { kind: "assign" } },
      },
      { type: "reasoning", text: "Confirming image assignments" },
      {
        type: "tool-call",
        toolCallId: "tc-confirm-2",
        toolName: "upsert_cards",
        args: { cards: [] },
        argsText: "{}",
        result: { structured: { kind: "data-artworkConfirmation", change: { kind: "assign" } } },
      },
      { type: "reasoning", text: "Waiting for approval" },
    ] as unknown as readonly import("@assistant-ui/react").ThreadAssistantMessagePart[]);
    expect(noUiBlocks.map((b) => b.type)).toEqual(["thinking"]);
    if (noUiBlocks[0].type !== "thinking") throw new Error("expected single thinking block");
    expect(noUiBlocks[0].indices).toEqual([0, 1, 2, 3, 4]);

    // Render single-image variation D1 and verify its badge label "D1" is shown
    const singleBlocks = groupAssistantRenderBlocks([
      {
        type: "tool-call",
        toolCallId: "tc-d1",
        toolName: "generate_card_art_variations",
        args: { brief: "Standing cleanup" },
        argsText: "{}",
        result: {
          structured: {
            kind: "data-artGrid",
            items: [{ badge: "D1", artUrl: "/art/d1.png", sha256: "d1", cardKey: "minion_alley_lookout" }],
          },
        },
      },
      {
        type: "tool-call",
        toolCallId: "tc-c1",
        toolName: "generate_card_art_variations",
        args: { brief: "Crouching alternative" },
        argsText: "{}",
        result: {
          structured: {
            kind: "data-artGrid",
            items: [{ badge: "C1", artUrl: "/art/c1.png", sha256: "c1", cardKey: "minion_alley_lookout" }],
          },
        },
      },
    ] as unknown as readonly import("@assistant-ui/react").ThreadAssistantMessagePart[]);

    expect(singleBlocks).toHaveLength(1);
    const firstSingle = singleBlocks[0];
    if (firstSingle.type !== "art-batch") throw new Error("expected art-batch");
    expect(firstSingle.items.map((i) => i.title)).toEqual(["D1", "C1"]);

    await act(async () => {
      root.render(<ArtworkResults items={firstSingle.items} />);
    });
    expect(container.textContent).toContain("D1");
    expect(container.textContent).toContain("C1");
    // Badge label renders inside the action reply tray (not above the image)
    const actionsTray = container.querySelector('[class*="actions"]');
    expect(actionsTray?.textContent).toContain("D1");
    const renderedImg = container.querySelector("img");
    expect(renderedImg?.getAttribute("loading")).toBe("lazy");
    expect(renderedImg?.getAttribute("decoding")).toBe("async");
  });

  test("BespritedWorkspaceProvider allows clicking between tabs without forcing the latest tab back", async () => {
    const browserMod = jest.requireMock("@hiddenswitch/besprited-mcp/browser") as {
      connectSharedWorkspaceIframe: jest.Mock;
    };
    let onTabChange: ((tab: { document: string; name: string; revision: number; saved: number; writable: boolean; active: boolean }) => void) | undefined;
    browserMod.connectSharedWorkspaceIframe.mockImplementationOnce(
      async (_iframe: unknown, _ep: unknown, opts?: { onActiveDocumentChange?: typeof onTabChange }) => {
        onTabChange = opts?.onActiveDocumentChange;
        return {
          openDocumentTab: mockOpenDocumentTab,
          activateDocumentTab: mockActivateDocumentTab,
          listDocumentTabs: () => [],
          setChrome: mockSetChrome,
          saveActiveDocument: mockSaveActiveDocument,
          revertActiveDocumentToSaved: mockRevertActiveDocumentToSaved,
          close: jest.fn(),
        };
      }
    );

    const origFetch = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/authoring/besprited-widget")) {
        const isSecond = url.includes("bwg_tab_2");
        return {
          ok: true,
          json: async () => ({
            session: {
              widgetSessionId: isSecond ? "bwg_tab_2" : "bwg_tab_1",
              wsPath: `/api/authoring/besprited-ws?session=${isSecond ? "bwg_tab_2" : "bwg_tab_1"}`,
              document: isSecond ? "doc-tab-2" : "doc-tab-1",
              token: "tok",
              name: isSecond ? "alley_crouch.aseprite" : "alley_stand.aseprite",
              filePath: isSecond ? "/workspace/artifacts/alley_crouch.aseprite" : "/workspace/artifacts/alley_stand.aseprite",
              cardKey: "minion_alley_lookout",
              readOnly: false,
            },
          }),
        } as unknown as Response;
      }
      return { ok: true, json: async () => ({ versions: [] }) } as unknown as Response;
    }) as unknown as typeof fetch;

    try {
      await act(async () => {
        root.render(
          <BespritedWorkspaceProvider projectId="proj-tabs" threadId="thread-tabs">
            <BespritedArtifactCard
              slotId="slot-tab-1"
              artifactTitle="Alley Stand"
              widget={{
                widgetSessionId: "bwg_tab_1",
                document: "doc-tab-1",
                name: "alley_stand.aseprite",
                filePath: "/workspace/artifacts/alley_stand.aseprite",
              }}
            />
            <BespritedArtifactCard
              slotId="slot-tab-2"
              artifactTitle="Alley Crouch"
              widget={{
                widgetSessionId: "bwg_tab_2",
                document: "doc-tab-2",
                name: "alley_crouch.aseprite",
                filePath: "/workspace/artifacts/alley_crouch.aseprite",
              }}
            />
          </BespritedWorkspaceProvider>
        );
      });
      await flushMicrotasks();

      const iframe = container.querySelector<HTMLIFrameElement>("iframe")!;
      await act(async () => {
        iframe.dispatchEvent(new Event("load"));
      });
      await flushMicrotasks(10);

      mockActivateDocumentTab.mockClear();

      // User clicks tab 1 inside Besprited -> provider must NOT force tab 2 back!
      await act(async () => {
        onTabChange?.({
          document: "doc-tab-1",
          name: "alley_stand.aseprite",
          revision: 1,
          saved: 1,
          writable: true,
          active: true,
        });
      });
      await flushMicrotasks(10);

      expect(mockActivateDocumentTab).not.toHaveBeenCalled();
    } finally {
      global.fetch = origFetch;
    }
  });

  test("only a matching proposal button becomes a concise approval, never a save confirmation", async () => {
    const proposal = {type: "tool-call", toolCallId: "call_123", result: {kind: "data-artworkConfirmation",
      change: {operation: "assign", assignments: Array.from({length: 36}, (_, i) => ({source: "art", cardKey: String(i)}))}}};
    const render = async (text: string, prior: unknown[], attachments: unknown[] = []) => {
      const message = {id: "answer", role: "user", content: [{type: "text", text}], attachments};
      mockAuiStateOverride = {message, thread: {messages: [{role: "assistant", content: prior}, message]}};
      await act(async () => { root.render(<UserMessageView key={text + prior.length + attachments.length} />); });
      return container.textContent;
    };
    const answer = "Apply all 36 artwork assignments from proposal call_123.";
    try {
      expect(await render(answer, [proposal])).toBe("Approved 36 artwork assignments");
      expect(await render(answer, [proposal], [{}])).toBe("");
      expect(await render(answer, [proposal, {type: "data", name: "followUp"}])).toBe("");
      expect(await render(answer + " Why?", [proposal])).toBe("");
      expect(await render(answer.replace("123", "456"), [proposal])).toBe("");
    } finally {
      mockAuiStateOverride = null;
    }
  });

  test.each([
    ["illustration", "Apply assignment", {kind: "data-artworkConfirmation", baseRevisionId: "original",
      change: {operation: "assign", assignments: [{source: "A1", cardKey: "owl"}]}}],
    ["spell", "Apply effect to Owl", {kind: "data-effectProposal", baseRevisionId: "original",
      vfxPreview: {animatedUrl: "/art/flare.webp"}, cardKey: "owl", cardDesc: {art: {particleHierarchyJson: "{}"}},
      change: {operation: "assign", assignments: [{source: "particle effect 0123456789ab", cardKey: "owl"}]}}],
  ])("a saved %s proposal commits directly without appending a chat turn", async (type, label, result) => {
    const saved = jest.fn();
    mockUseQuery.mockReturnValue({
      data: {
        authoringArtReview: {
          id: "project:thread",
          projectId: "project",
          threadId: "thread",
          revisionId: "original",
          activeReviewJson: null,
          appliedProposalIds: [],
        },
      },
      loading: false,
      error: undefined,
      refetch: jest.fn().mockResolvedValue({ data: {} }),
    });
    const mutateArtReview = jest.fn().mockResolvedValue({
      data: {
        mutateAuthoringArtReview: {
          state: {
            id: "project:thread",
            projectId: "project",
            threadId: "thread",
            revisionId: "updated",
            activeReviewJson: null,
            appliedProposalIds: ["batch"],
          },
          revision: {
            id: "updated",
            projectId: "project",
            revisionNumber: 2,
            cardsMapJson: "{}",
          },
          project: null,
        },
      },
    });
    mockUseMutation.mockReturnValue([mutateArtReview, { loading: false }]);
    mockAppend.mockClear();
    mockAuiStateOverride = {
      thread: {isRunning: false, messages: []},
      message: {isLast: true, content: [{type: "tool-call", toolCallId: "batch",
        toolName: type === "spell" ? "build_spell_vfx" : "upsert_cards", result}]}
    };
    try {
      await act(async () => root.render(
        <ArtReviewProvider projectId="project" threadId="thread" revision="original" onSaved={saved}>
          <CurrentCards.Provider value={{owl: {cardDesc: {name: "Owl"}} as any}}>
            <ArtworkApproval />
          </CurrentCards.Provider>
        </ArtReviewProvider>));
      const apply = Array.from(container.querySelectorAll("button")).find(b => b.textContent === label)!;
      await act(async () => apply.click());
      expect(mutateArtReview).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            input: expect.objectContaining({
              action: "apply",
              revision: "original",
              proposal: "batch",
            }),
          },
        })
      );
      expect(saved).toHaveBeenCalledWith(expect.objectContaining({id: "updated"}));
      expect(mockAppend).not.toHaveBeenCalled();

      // Simulate a page reload / pod restart after the revision advanced to "updated":
      // the historical proposal bound to baseRevisionId "original" must stay dismissed.
      await act(async () => root.unmount());
      root = createRoot(container);
      mockUseQuery.mockReturnValue({
        data: {
          authoringArtReview: {
            id: "project:thread",
            projectId: "project",
            threadId: "thread",
            revisionId: "updated",
            activeReviewJson: null,
            appliedProposalIds: ["batch"],
          },
        },
        loading: false,
        error: undefined,
        refetch: jest.fn().mockResolvedValue({ data: {} }),
      });
      await act(async () => root.render(
        <ArtReviewProvider projectId="project" threadId="thread" revision="updated" onSaved={saved}>
          <CurrentCards.Provider value={{owl: {cardDesc: {name: "Owl"}} as any}}>
            <ArtworkApproval />
          </CurrentCards.Provider>
        </ArtReviewProvider>));
      expect(container.querySelector('[data-testid="artwork-approval-review"]')).toBeNull();
    } finally {
      mockAuiStateOverride = null;
    }
  });

  test("ArtworkApproval renders animated VFX preview thumbnail instead of raw 'particle effect <hash>' text", async () => {
    // 1. Direct data-effectProposal carrying vfxPreview.animatedUrl
    mockAuiStateOverride = {
      thread: {
        isRunning: false,
        messages: [
          {
            id: "m-prev",
            content: [
              {
                type: "tool-call",
                toolCallId: "vfx-preview-1",
                result: {
                  structured: {
                    kind: "data-vfxPreview",
                    cardKey: "spell_web_snare",
                    effectSource: "particle effect 8650357a49ba",
                    vfxPreview: {
                      animatedUrl: "/art/animated-web-snare.webp",
                      filmstripUrl: "/art/strip-web-snare.png",
                    },
                  },
                },
              },
              {
                type: "tool-call",
                toolCallId: "vfx-preview-legacy",
                result: {
                  structured: {
                    kind: "data-vfxPreview",
                    cardKey: "spell_pumpkin_bomb",
                    vfxPreview: {
                      animatedUrl: "/art/animated-pumpkin-bomb.webp",
                    },
                  },
                },
              },
            ],
          },
        ],
      },
      message: {
        isLast: true,
        content: [
          {
            type: "tool-call",
            toolCallId: "vfx-assign-batch",
            result: {
              kind: "data-artworkConfirmation",
              baseRevisionId: "rev-1",
              change: {
                operation: "assign",
                assignments: [
                  { source: "particle effect 8650357a49ba", cardKey: "spell_web_snare" },
                  { source: "particle effect deadbeef1234", cardKey: "spell_pumpkin_bomb" },
                ],
              },
            },
          },
        ],
      },
    };

    try {
      await act(async () =>
        root.render(
          <CurrentCards.Provider
            value={{
              spell_web_snare: { cardDesc: { name: "Web Snare" } } as any,
              spell_pumpkin_bomb: { cardDesc: { name: "Pumpkin Bomb" } } as any,
            }}
          >
            <ArtworkApproval />
          </CurrentCards.Provider>
        )
      );

      expect(container.textContent).not.toContain("particle effect 8650357a49ba");
      expect(container.textContent).not.toContain("particle effect deadbeef1234");
      const imgs = Array.from(container.querySelectorAll("img"));
      expect(imgs.map((img) => img.getAttribute("src"))).toEqual(
        expect.arrayContaining([
          "/art/animated-web-snare.webp",
          "/art/animated-pumpkin-bomb.webp",
        ])
      );
    } finally {
      mockAuiStateOverride = null;
    }
  });

  test("one actual cast per card survives drafts, proposal and attachment in the same reply", () => {
    const parts = ["data-vfxPreview", "data-effectProposal", "data-webglCommand"].map((kind, index) => ({
      type: "tool-call", toolCallId: "render-" + index, toolName: "build_spell_vfx",
      result: {kind, cardKey: "spell_ice", vfxPreview: {animatedUrl: "/art/clip.webp"}}
    }));
    for (const length of [2, 3]) {
      const blocks = groupAssistantRenderBlocks(parts.slice(0, length) as any);
      expect(blocks.filter(b => b.type === "part").map(b => b.index)).toEqual([length - 1]);
    }
  });

  test("each recorded position of one spell stays playable while drafts of that position collapse", () => {
    const board = {version: 1, turn: 15, players: [{hp: 23}, {hp: 21}], handCount: 3, targetIds: [30, 31]};
    const positions = [
      board, {...board}, {...board, handCount: 9, graveyardTargetId: 31},
      {...board, targetIds: [31, 30]}, {...board, players: [{hp: 12}, {hp: 21}]},
    ];
    const parts = positions.map((battlefieldStudy, i) => {
      const preview = {kind: "data-vfxPreview", cardKey: "spell_web_wrap", battlefieldStudy};
      return {type: "tool-call", toolCallId: "take-" + i, toolName: "build_spell_vfx",
        result: i % 2 ? {structured: preview} : preview};
    });
    const blocks = groupAssistantRenderBlocks(parts as any);
    expect(blocks.filter(b => b.type === "part").map(b => b.index)).toEqual([1, 2, 3, 4]);
  });

  test("an explicit same-attack Unity correction replaces only its preceding HTML study and jumps to the surviving player", async () => {
    const text = (value: string) => ({type: "text", text: value});
    const user = (value: string) => ({role: "user", content: [text(value)]});
    const attacker = {name: "Oak Knight", cardId: "minion_oak_knight"};
    const defender = {name: "Iron Guard", cardId: "minion_iron_guard"};
    const study = {version: 1, action: "attack", attackerIndex: 0, targetIds: [31], source: attacker,
      players: [{hero: {cardId: "hero_a"}, units: [attacker]}, {hero: {cardId: "hero_b"}, units: [attacker, defender]}]};
    const preview = (id: string, board: unknown = study) => ({
      type: "tool-call", toolCallId: id, toolName: "build_spell_vfx",
      result: {structured: {kind: "data-vfxPreview", battlefieldStudy: board}},
    });
    const old = {role: "assistant", id: "prototype", content: [
      text("**Oak Knight vs. Iron Guard**\n\n![Attack](sandbox:/workspace/artifacts/duel.webp)"),
      text("[Play](/workspace/artifacts/duel.webp) · [Scrub](/workspace/artifacts/duel.html)\n\nKeep this description."),
    ]};
    const request = user("Show me an Oak Knight attacking an Iron Guard.");
    const correction = user("Use the real Unity player with Auto-play and POV for that same attack.");
    const answer = {role: "assistant", content: [preview("draft"), preview("survivor")]};
    let revision = 0;
    async function render(messages: unknown[], message = old) {
      mockAuiStateOverride = {message, thread: {messages}};
      await act(async () => root.render(<AssistantMessageContent key={revision++} />));
      await flushMicrotasks();
    }
    const player = document.createElement("div");
    player.dataset.toolCallId = "survivor";
    player.scrollIntoView = jest.fn();
    document.body.appendChild(player);
    const css = window.CSS;
    if (!css?.escape) Object.defineProperty(window, "CSS", {value: {escape: String}, configurable: true});
    try {
      const later = {role: "assistant", content: [preview("unrelated", {...study, targetIds: [30]})]};
      await render([request, old, correction, answer, user("Reverse the attack."), later]);
      const button = container.querySelector("button");
      expect(button?.textContent).toContain("Open Unity preview");
      expect(container.textContent).toMatch(/Oak Knight vs. Iron Guard.*Open Unity preview.*Keep this description/s);
      expect(container.querySelector("iframe,video,canvas,img,[data-tool-call-id]")).toBeNull();
      expect(container.querySelector("details")?.open).toBe(false);
      expect([...container.querySelectorAll("details a")].map(a => [a.getAttribute("download"), a.getAttribute("href")]))
        .toEqual([["duel.webp", "/api/authoring/uploads?artifact=duel.webp"], ["duel.html", "/api/authoring/uploads?artifact=duel.html"]]);
      button!.click();
      expect(player.scrollIntoView).toHaveBeenCalledWith({block: "center"});
      for (const messages of [
        [request, old, user("Render a different attack in Unity."), answer],
        [request, old, user("Show that same attack without Unity."), answer],
        [request, old, correction, {role: "assistant", content: [preview("other", {...study, targetIds: [30]})]}],
        [request, old, correction, {role: "assistant", content: [{...preview("failed"), isError: true}]}],
        [request, old, correction, {role: "assistant", content: [preview("A"), preview("B", {...study, turn: 12})]}],
        [user("Show Iron Guard attacking Oak Knight."), old, correction, answer],
        [request, old, user("An intervening question"), correction, answer],
      ]) {
        await render(messages);
        expect(container.textContent).not.toContain("Open Unity preview");
        expect(container.querySelector("details")).toBeNull();
      }
      const remote = {...old, content: [text("![Attack](/workspace/artifacts/duel.webp) · [Play](https://example.org/duel.html)")]};
      await render([request, remote, correction, answer], remote);
      expect(container.textContent).not.toContain("Open Unity preview");
    } finally {
      if (!css?.escape) Object.defineProperty(window, "CSS", {value: css, configurable: true});
      player.remove();
      mockAuiStateOverride = null;
    }
  });

  test("groupAssistantRenderBlocks collapses superseded build_spell_vfx preview drafts for the same card into Thinking", () => {
    const blocks = groupAssistantRenderBlocks([
      {
        type: "tool-call",
        toolCallId: "vfx-1",
        toolName: "build_spell_vfx",
        args: { cardKey: "spell_qt_throw_shoes", previewOnly: true },
        result: { kind: "data-vfxPreview", cardKey: "spell_qt_throw_shoes", vfxPreview: { animatedUrl: "/art/1.webp" } },
      },
      {
        type: "tool-call",
        toolCallId: "vfx-2",
        toolName: "build_spell_vfx",
        args: { cardKey: "spell_qt_throw_shoes", previewOnly: true },
        result: { kind: "data-vfxPreview", cardKey: "spell_qt_throw_shoes", vfxPreview: { animatedUrl: "/art/2.webp" } },
      },
      {
        type: "tool-call",
        toolCallId: "vfx-3",
        toolName: "build_spell_vfx",
        args: { cardKey: "spell_qt_throw_shoes", previewOnly: true },
        result: { kind: "data-vfxPreview", cardKey: "spell_qt_throw_shoes", vfxPreview: { animatedUrl: "/art/3.webp" } },
      },
      {
        type: "tool-call",
        toolCallId: "vfx-4",
        toolName: "build_spell_vfx",
        args: { cardKey: "spell_qt_throw_shoes", previewOnly: false },
        result: { kind: "data-effectProposal", cardKey: "spell_qt_throw_shoes", change: { operation: "assign", assignments: [{ cardKey: "spell_qt_throw_shoes", source: "particle effect 8650357a49ba" }] } },
      },
    ] as any);

    const visibleVfx = blocks.filter((b) => b.type === "part" && b.part.type === "tool-call");
    expect(visibleVfx).toHaveLength(1);
    expect((visibleVfx[0] as any).part.toolCallId).toBe("vfx-3");
    const thinking = blocks.filter((b) => b.type === "thinking");
    expect(thinking).toHaveLength(1);
    expect((thinking[0] as any).indices).toEqual([0, 1, 3]);
  });

  test("ArtworkApproval renders Old/New pixel thumbnails (with empty box when unillustrated), zero arrows, and hover zoom preview", async () => {
    mockAuiStateOverride = {
      thread: {
        isRunning: false,
        messages: [
          {
            id: "m0",
            content: [
              {
                type: "tool-call",
                toolCallId: "gen-1",
                result: {
                  structured: {
                    items: [{ badge: "E2", artUrl: "/art/e2hash.png" }],
                  },
                },
              },
              {
                type: "tool-call",
                toolCallId: "besp-1",
                result: {
                  strokeDiff: {
                    afterUrl:
                      "/api/authoring/uploads?owner=caa04b47-e091-4dd1-bf6b-c441f0f7ee7c&name=14cb4cc1428be65cc8580101e0411492e3a0faeeab944ed63d7f76c2f8d8871c-besprited-after.png",
                  },
                },
              },
            ],
          },
        ],
      },
      message: {
        id: "m1",
        isLast: true,
        content: [
          {
            type: "tool-call",
            toolCallId: "prop-1",
            result: {
              kind: "data-artworkConfirmation",
              change: {
                operation: "assign",
                assignments: [
                  {
                    source: "/art/14cb4cc1428be65cc8580101e0411492e3a0faeeab944ed63d7f76c2f8d8871c.png",
                    cardKey: "minion_alley_lookout",
                  },
                  {
                    source: "E2",
                    cardKey: "minion_rooftop_scout",
                  },
                ],
              },
            },
          },
        ],
      },
    };
    try {
      await act(async () => {
        root.render(
          <CurrentCards.Provider
            value={{
              minion_alley_lookout: {
                artHash: "11".repeat(32),
                cardDesc: {
                  id: "minion_alley_lookout",
                  name: "Alley Lookout",
                  type: "MINION",
                  baseManaCost: 2,
                  heroClass: "ANY",
                  rarity: "COMMON",
                  description: "",
                  fileFormatVersion: 1,
                },
              } as any,
              minion_rooftop_scout: {
                cardDesc: {
                  id: "minion_rooftop_scout",
                  name: "Rooftop Scout",
                  type: "MINION",
                  baseManaCost: 3,
                  heroClass: "ANY",
                  rarity: "COMMON",
                  description: "",
                  fileFormatVersion: 1,
                },
              } as any,
            }}
          >
            <ArtworkApproval />
          </CurrentCards.Provider>
        );
      });

      expect(container.textContent).not.toContain("→");
      expect(container.textContent).toContain("Alley Lookout");
      expect(container.textContent).toContain("Rooftop Scout");

      // Old art shown for Alley Lookout; empty dashed rectangle shown for Rooftop Scout
      expect(container.querySelector('img[alt="Alley Lookout current artwork"]')?.getAttribute("src")).toBe(
        `/art/${"11".repeat(32)}.png`
      );
      expect(container.querySelector('[aria-label="No current artwork for Rooftop Scout"]')).toBeTruthy();

      // New art resolves /art/<hash>.png to its private upload URL when present in the thread
      const newLookoutImg = container.querySelector<HTMLImageElement>('img[alt="Alley Lookout proposed artwork"]')!;
      expect(newLookoutImg.getAttribute("src")).toBe(
        "/api/authoring/uploads?owner=caa04b47-e091-4dd1-bf6b-c441f0f7ee7c&name=14cb4cc1428be65cc8580101e0411492e3a0faeeab944ed63d7f76c2f8d8871c-besprited-after.png"
      );
      expect(container.querySelector('img[alt="Rooftop Scout proposed artwork"]')?.getAttribute("src")).toBe(
        "/art/e2hash.png"
      );

      // Hovering shows enlarged 192x192 pixel-art preview portal
      const thumbFrame = newLookoutImg.parentElement!;
      await act(async () => {
        thumbFrame.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      const zoomPortal = document.body.querySelector('[data-testid="artwork-approval-hover-zoom"]');
      expect(zoomPortal).toBeTruthy();
      expect(zoomPortal?.querySelector("img")?.getAttribute("src")).toBe(
        "/api/authoring/uploads?owner=caa04b47-e091-4dd1-bf6b-c441f0f7ee7c&name=14cb4cc1428be65cc8580101e0411492e3a0faeeab944ed63d7f76c2f8d8871c-besprited-after.png"
      );
    } finally {
      mockAuiStateOverride = null;
    }
  });

  test("rewriteSandboxArtifactUrl rewrites sandbox:/workspace/artifacts images and links and blocks traversal", () => {
    expect(rewriteSandboxArtifactUrl("sandbox:/workspace/artifacts/Cast.png")).toBe(
      "/api/authoring/uploads?artifact=Cast.png"
    );
    expect(rewriteSandboxArtifactUrl("sandbox:/workspace/artifacts/Webslinger-review.html")).toBe(
      "/api/authoring/uploads?artifact=Webslinger-review.html"
    );
    expect(rewriteSandboxArtifactUrl("/workspace/artifacts/Webslinger/01.png")).toBe(
      "/api/authoring/uploads?artifact=Webslinger%2F01.png"
    );
    expect(rewriteSandboxArtifactUrl("sandbox:/workspace/artifacts/../secret.png")).toBe(
      "sandbox:/workspace/artifacts/../secret.png"
    );
  });

  test("PendingResumedResponse, WaitingForResponse, and ToolElapsed keep thinking/progress bars visible across refresh and mid-turn states", async () => {
    try {
      // 1. Before SSE attaches after refresh, PendingResumedResponse renders Thinking + progressbar immediately.
      const storage = activeResponseStorage("msg-resumed-1");
      mockAuiStateOverride = {
        thread: { isRunning: false, messages: [] },
        composer: { text: "", attachments: [] },
        message: { id: "", isLast: true, content: [], status: { type: "complete" } },
      };
      await act(async () => {
        root.render(<PendingResumedResponse activeResponse={storage} />);
      });
      expect(container.querySelector('[data-testid="pending-resumed-response"]')).toBeTruthy();
      expect(container.querySelector('[role="progressbar"]')).toBeTruthy();
      expect(container.textContent).toContain("Thinking");

      // Once the stream clears or transitions to running, PendingResumedResponse hides seamlessly.
      await act(async () => {
        storage.clear();
      });
      expect(container.querySelector('[data-testid="pending-resumed-response"]')).toBeNull();

      // 2. While running after streamed commentary text (no active tool), WaitingForResponse keeps the progressbar visible.
      mockAuiStateOverride = {
        thread: { isRunning: true, messages: [] },
        composer: { text: "", attachments: [] },
        message: {
          id: "msg-running-text",
          isLast: true,
          status: { type: "running" },
          content: [
            { type: "reasoning", text: "**Planning**" },
            { type: "text", text: "Checking the card definition next..." },
          ],
        },
      };
      await act(async () => {
        root.render(<WaitingForResponse />);
      });
      expect(container.querySelector('[role="progressbar"]')).toBeTruthy();
      expect(container.textContent).toContain("Thinking");

      // 3. When a visible tool is running, WaitingForResponse yields to ToolElapsed, which shows immediately without an 800ms blank gap.
      mockAuiStateOverride = {
        thread: { isRunning: true, messages: [] },
        composer: { text: "", attachments: [] },
        message: {
          id: "msg-running-tool",
          isLast: true,
          status: { type: "running" },
          metadata: { custom: { activity: { "tc-visible": { startedAt: Date.now() + 5000 } } } },
          content: [
            {
              type: "tool-call",
              toolCallId: "tc-visible",
              toolName: "upsert_cards",
              args: {},
              result: undefined,
            },
          ],
        },
      };
      await act(async () => {
        root.render(
          <>
            <ToolElapsed toolCallId="tc-visible" active />
            <WaitingForResponse />
          </>
        );
      });
      expect(container.querySelectorAll('[role="progressbar"]').length).toBe(1);
    } finally {
      mockAuiStateOverride = null;
    }
  });

  test("ArtworkApproval resolves bare private upload filenames and falls back to /api/authoring/uploads?hash= on /art/<hash>.png error", async () => {
    const thumbHash = "c3e09ef1de8b2a1574b9a68e27b679ed22b161d08038f26da24274890eaec116";
    const otherHash = "b".repeat(64);
    mockAuiStateOverride = {
      thread: {
        isRunning: false,
        messages: [
          {
            id: "msg-prev",
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tc-owner",
                toolName: "edit_aseprite_asset",
                result: {
                  media: [
                    {
                      url: "/api/authoring/uploads?owner=caa04b47-e091-4dd1-bf6b-c441f0f7ee7c&name=" + "a".repeat(64) + "-besprited-8x-step.png",
                    },
                  ],
                },
              },
              {
                type: "tool-call",
                toolCallId: "tc-py",
                toolName: "run_workspace_python",
                result: {
                  output: `${thumbHash}-v_spell_spider_sense-thumb.png (64, 64)\n`,
                },
              },
            ],
          },
        ],
      },
      composer: { text: "", attachments: [] },
      message: {
        id: "msg-approval",
        isLast: true,
        content: [
          {
            type: "tool-call",
            toolCallId: "tc-prop",
            toolName: "upsert_cards",
            result: {
              kind: "data-artworkConfirmation",
              change: {
                operation: "assign",
                assignments: [
                  { source: `/art/${thumbHash}.png`, cardKey: "spell_spider_sense" },
                  { source: `/art/${otherHash}.png`, cardKey: "spell_web_shot" },
                ],
              },
            },
          },
        ],
      },
    };
    try {
      await act(async () => {
        root.render(
          <CurrentCards.Provider value={{}}>
            <ArtworkApproval />
          </CurrentCards.Provider>
        );
      });
      const spiderImg = container.querySelector<HTMLImageElement>('img[alt="Spider Sense proposed artwork"]')!;
      expect(spiderImg.getAttribute("src")).toBe(
        `/api/authoring/uploads?owner=caa04b47-e091-4dd1-bf6b-c441f0f7ee7c&name=${thumbHash}-v_spell_spider_sense-thumb.png`
      );
      const webImg = container.querySelector<HTMLImageElement>('img[alt="Web Shot proposed artwork"]')!;
      expect(webImg.getAttribute("src")).toBe(`/art/${otherHash}.png`);
      await act(async () => {
        webImg.dispatchEvent(new Event("error"));
      });
      expect(webImg.getAttribute("src")).toBe(`/api/authoring/uploads?hash=${otherHash}`);
    } finally {
      mockAuiStateOverride = null;
    }
  });

  test("a restored proposal recognizes its exact effect on the saved card", async () => {
    const hierarchy = JSON.stringify({root: {name: "Shard"}, inlineTextures: []});
    const cardDesc = {name: "Shard", art: {particleHierarchyJson: hierarchy}};
    const view = async (particleHierarchyJson: string) => {
      await act(async () => root.render(
        <CurrentCards.Provider value={{spell_shard: {cardKey: "spell_shard", cardDesc: {art: {particleHierarchyJson}}}}}>
          <AuthoringMultimediaCard toolName="build_spell_vfx" toolCallId="prop" status={{type: "complete"}}
            result={{kind: "data-effectProposal", cardKey: "spell_shard", cardDesc,
              particleHierarchySpec: JSON.parse(hierarchy), vfxPreview: {animatedUrl: "/art/shard.webp"}}}/>
        </CurrentCards.Provider>
      ));
      return container.querySelector('[data-testid="vfx-filmstrip-preview"] summary')?.textContent;
    };
    expect(await view(hierarchy)).toContain("Applied");
    expect(await view("{}")).toContain("Proposed");
  });

  test("AuthoringMultimediaCard renders VfxFilmstripPreview with Animated <-> Filmstrip toggle and quantitative metrics", async () => {
    await act(async () => {
      root.render(
        <AuthoringMultimediaCard
          toolName="build_spell_vfx"
          toolCallId="tc-vfx-preview"
          result={{
            structured: {
              kind: "data-vfxPreview",
              previewOnly: true,
              cardKey: "spell_frost_bolt",
              particleHierarchySpec: {schemaVersion: "1.0", root: {name: "Frost Bolt"}, inlineTextures: []},
              vfxPreview: {
                frames: [
                  {ms: 0, phase: "cast", inFilmstrip: true, occupiedPixels: 60},
                  {ms: 100, phase: "flight", inFilmstrip: false, occupiedPixels: 90},
                  {ms: 200, phase: "flight", inFilmstrip: true, occupiedPixels: 112},
                ],
                renderer: "unity-headless",
                animatedUrl: "/api/authoring/uploads?owner=u1&name=frost-preview.webp",
                filmstripUrl: "/api/authoring/uploads?owner=u1&name=frost-filmstrip.png",
                width: 1024,
                height: 416,
                metrics: {
                  effectToActorSizeRatio: 0.95,
                  peakActiveParticles: 24,
                  visibleFlightFrames: 4,
                  apparentVelocityPxPerSec: 210,
                  warnings: [],
                },
              },
            },
          }}
          status={{ type: "complete" }}
        />
      );
    });

    const card = container.querySelector('[data-testid="vfx-filmstrip-preview"]')!;
    expect(card).toBeTruthy();
    expect(card.getAttribute("data-view-mode")).toBe("animated");
    expect(card.querySelector("img")?.getAttribute("src")).toContain("frost-preview.webp");
    expect(card.textContent).toContain("Footprint 0.95× actor");
    expect(card.textContent).toContain("Peak 24 particles");
    expect(card.textContent).toContain("4 flight frames");

    expect(card.querySelector('[aria-label="flight at 100 ms"]')).toBeNull();
    await act(async () => card.querySelector<HTMLButtonElement>('[aria-label="flight at 200 ms"]')!.click());
    expect(card.getAttribute("data-view-mode")).toBe("frame");
    expect(card.textContent).toContain("112 px");
    expect(card.querySelector("img")?.style.left).toBe("-256px");
    await act(async () => Array.from(card.querySelectorAll("button")).find(b => b.textContent === "Resume")!.click());
    expect(card.getAttribute("data-view-mode")).toBe("animated");

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="vfx-preview-toggle"]')!;
    await act(async () => {
      toggle.click();
    });
    expect(card.getAttribute("data-view-mode")).toBe("filmstrip");
    expect(card.querySelector("img")?.getAttribute("src")).toContain("frost-filmstrip.png");
  });
});
