import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ApolloClient, HttpLink, InMemoryCache } from "@apollo/client";
import { ApolloProvider } from "@apollo/client/react";

const mockPush = jest.fn<Promise<boolean>, [string]>();
const mockUseRouter = jest.fn();
const mockUseSession = jest.fn();
const mockSignIn = jest.fn();
const mockUseConversationHistory = jest.fn();

jest.mock("next/router", () => ({
  useRouter: () => mockUseRouter(),
}));

jest.mock("next/head", () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

jest.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
  signIn: (...args: unknown[]) => mockSignIn(...args),
}));

jest.mock("../../components/authoring/ConversationWorkspace", () => ({
  useConversationHistory: () => mockUseConversationHistory(),
}));

jest.mock("../../components/authoring/ChatPane", () => ({
  WORKSHOP_COMPOSER_PLACEHOLDER: "Message Spellsource...",
}));

import AuthoringHubPage from "../../pages/authoring/index";
import ConversationMarkdown, {
  renderConversationText,
} from "../../components/authoring/ConversationMarkdown";
import { uploadLimit } from "../../lib/authoring-uploads";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  const client = new ApolloClient({
    link: new HttpLink({
      uri: "/graphql",
      fetch: (uri, options) => global.fetch(uri, options),
    }),
    cache: new InMemoryCache(),
  });
  const render = (page: React.ReactElement) => {
    act(() => {
      root.render(<ApolloProvider client={client}>{page}</ApolloProvider>);
    });
  };
  render(element);
  return {
    container,
    rerender: render,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function createJsonResponse(body: unknown, ok = true, status = ok ? 200 : 500): Response {
  const raw = JSON.stringify(body);
  return {
    ok,
    status,
    headers: { get: () => "application/json" },
    text: async () => raw,
    json: async () => body,
  } as unknown as Response;
}

function createCreateProjectGqlResponse(projectId: string): Response {
  return createJsonResponse({
    data: {
      createAuthoringProject: {
        __typename: "AuthoringProject",
        id: projectId,
        ownerSub: "11111111-1111-1111-1111-111111111111",
        title: "Test Project",
        scope: "SINGLE_CARD",
        isShared: false,
        sharedCardKey: null,
        defaultStyleSheetArtHash: null,
        defaultPaletteHexes: [],
        headRevisionId: "rev-1",
        headRevision: null,
        revisions: [],
        chatThread: null,
        threads: [],
        snapshots: [],
        createdAt: "2026-12-31T00:00:00Z",
        updatedAt: "2026-12-31T00:00:00Z",
      },
    },
  });
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value"
  )?.set;
  act(() => {
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ConversationMarkdown UI & renderConversationText", () => {
  test("renders GFM markdown including headings, tables, code blocks, lists, and safe links", () => {
    const md = [
      "# Card Draft",
      "",
      "Here is **Index Spark** with ~~old~~ `deal 2 damage`:",
      "",
      "```json",
      '{"name": "Index Spark", "baseManaCost": 2}',
      "```",
      "",
      "| Stat | Value |",
      "| --- | --- |",
      "| Mana | 2 |",
      "",
      "- Fast spell",
      "- [Docs](https://spellsource.com/docs)",
    ].join("\n");

    const { container, unmount } = mount(<ConversationMarkdown text={md} />);
    try {
      const root = container.querySelector(".conversation-markdown");
      expect(root).not.toBeNull();
      expect(root?.querySelector("h1")?.textContent).toBe("Card Draft");
      expect(root?.querySelector("strong")?.textContent).toBe("Index Spark");
      expect(root?.querySelector("del")?.textContent).toBe("old");
      expect(root?.querySelector("pre code")?.textContent).toContain('"baseManaCost": 2');
      expect(root?.querySelector("table td")?.textContent).toBe("Mana");
      expect(root?.querySelectorAll("li").length).toBe(2);
      const link = root?.querySelector("a");
      expect(link?.getAttribute("href")).toBe("https://spellsource.com/docs");
    } finally {
      unmount();
    }
  });

  test("rewrites sandbox:/workspace/artifacts/... and /workspace/artifacts/... URLs for images and links and adds lazy attributes", () => {
    const md = [
      "![Spark Art](sandbox:/workspace/artifacts/cards/index-spark.png)",
      "",
      "![Sheet](/workspace/artifacts/renders/sheet_01.webp)",
      "",
      "[Download sprite](sandbox:/workspace/artifacts/exports/sprite.png)",
      "",
      "[Traversal](sandbox:/workspace/artifacts/../secret.png)",
    ].join("\n");

    const { container, unmount } = mount(<ConversationMarkdown text={md} />);
    try {
      const imgs = Array.from(container.querySelectorAll("img"));
      expect(imgs).toHaveLength(2);
      expect(imgs[0].getAttribute("src")).toBe(
        "/api/authoring/uploads?artifact=cards%2Findex-spark.png"
      );
      expect(imgs[0].getAttribute("loading")).toBe("lazy");
      expect(imgs[0].getAttribute("decoding")).toBe("async");
      expect(imgs[1].getAttribute("src")).toBe(
        "/api/authoring/uploads?artifact=renders%2Fsheet_01.webp"
      );

      const links = Array.from(container.querySelectorAll("a"));
      expect(links[0].getAttribute("href")).toBe(
        "/api/authoring/uploads?artifact=exports%2Fsprite.png"
      );
      // Path traversal must NOT be rewritten to /api/authoring/uploads
      expect(links[1]?.getAttribute("href") ?? "").not.toContain("/api/authoring/uploads");
    } finally {
      unmount();
    }
  });

  test("deduplicates images already in displayedImages by exact URL, rewritten artifact URL, or upload content-hash name across owners", () => {
    const hashName = `${"a".repeat(64)}-spark.png`;
    const displayed = [
      `/api/authoring/uploads?owner=11111111-1111-1111-1111-111111111111&name=${hashName}`,
      "/api/authoring/uploads?artifact=cards%2Fdup.png",
      "/api/authoring/uploads?owner=11111111-1111-1111-1111-111111111111&name=short.png",
      "https://cdn.example.com/exact.png",
    ];

    const md = [
      // Same hash name under a different owner -> deduplicated and empty paragraph removed
      `![Same Hash](/api/authoring/uploads?owner=22222222-2222-2222-2222-222222222222&name=${hashName})`,
      "",
      // Sandbox artifact matching displayed rewritten URL -> deduplicated
      "![Dup Artifact](sandbox:/workspace/artifacts/cards/dup.png)",
      "",
      // Non-hash upload query matches exact URL -> deduplicated, sibling text kept
      "Keep this caption ![Short](/api/authoring/uploads?owner=11111111-1111-1111-1111-111111111111&name=short.png)",
      "",
      // Exact external URL -> deduplicated
      "![Exact](https://cdn.example.com/exact.png)",
      "",
      // Empty image URL when displayedImages is non-empty -> not deduplicated
      "![Empty]()",
      "",
      // Distinct image -> kept
      "![Keep Me](https://cdn.example.com/keep.png)",
    ].join("\n");

    const { container, rerender, unmount } = mount(
      <ConversationMarkdown text={md} displayedImages={displayed} />
    );
    try {
      const imgs = Array.from(container.querySelectorAll("img"));
      expect(imgs).toHaveLength(2);
      expect(imgs[1].getAttribute("src")).toBe("https://cdn.example.com/keep.png");
      expect(container.textContent).toContain("Keep this caption");
      // Empty paragraphs from removed standalone images should not remain
      const paragraphs = Array.from(container.querySelectorAll("p"));
      expect(paragraphs.every((p) => p.innerHTML.trim().length > 0)).toBe(true);

      // Re-rendering with updated text exercises memoized component update
      rerender(<ConversationMarkdown text="Updated **copy**" />);
      expect(container.querySelector("strong")?.textContent).toBe("Updated copy".slice(8));
    } finally {
      unmount();
    }
  });

  test("sanitizes raw HTML XSS payloads and dangerous javascript:/data: protocols", () => {
    const xss = [
      '<script>window.__xss = 1</script>',
      '<img src="x" onerror="alert(1)" />',
      '<iframe src="https://evil.example/embed"></iframe>',
      "[Click JS](javascript:alert(1))",
      "[Click Data](data:text/html,<script>alert(1)</script>)",
      "[Safe Relative](/authoring/proj-1)",
    ].join("\n\n");

    const { container, unmount } = mount(<ConversationMarkdown text={xss} />);
    try {
      expect(container.querySelector("script")).toBeNull();
      expect(container.querySelector("iframe")).toBeNull();
      expect(container.innerHTML).not.toContain("onerror");
      expect(container.innerHTML).not.toContain("javascript:");
      expect(container.innerHTML).not.toContain("data:text/html");
      const safeLink = container.querySelector('a[href="/authoring/proj-1"]');
      expect(safeLink?.textContent).toBe("Safe Relative");
    } finally {
      unmount();
    }
  });

  test("caches rendered output and evicts oldest entry after exceeding 256 unique entries", () => {
    const first = renderConversationText("cache-probe-0");
    const second = renderConversationText("cache-probe-0");
    expect(second).toBe(first);

    for (let i = 1; i <= 260; i++) {
      const out = renderConversationText(`cache-probe-${i}`);
      expect(out).toContain(`cache-probe-${i}`);
    }
    // Re-rendering evicted entry still produces identical HTML
    expect(renderConversationText("cache-probe-0")).toBe(first);
  });
});

describe("AuthoringHubPage (pages/authoring/index.tsx)", () => {
  const originalFetch = global.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
    mockPush.mockResolvedValue(true);
    mockUseRouter.mockReturnValue({
      pathname: "/authoring",
      asPath: "/authoring",
      query: {},
      push: mockPush,
    });
    mockUseSession.mockReturnValue({ status: "authenticated" });
    mockUseConversationHistory.mockReturnValue({
      threads: [],
      ready: true,
      newChatRequest: 0,
      references: [],
      removeReference: jest.fn(),
      refresh: jest.fn().mockResolvedValue(undefined),
    });
    URL.createObjectURL = jest.fn((file: Blob) => `blob:preview/${(file as File).name}`);
    URL.revokeObjectURL = jest.fn();
    global.fetch = jest.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  test("renders greeting, composer, suggested prompts, and populates composer when clicking a suggestion", () => {
    mockUseConversationHistory.mockReturnValue(null);
    const { container, unmount } = mount(<AuthoringHubPage />);
    try {
      expect(container.querySelector("h1")?.textContent).toBe("What shall we make?");
      const textarea = container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Message Spellsource"]'
      )!;
      const sendBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Start chat"]'
      )!;
      expect(sendBtn.disabled).toBe(true);

      const suggestionButtons = Array.from(container.querySelectorAll("button")).filter((b) =>
        b.textContent?.includes("Make a two-mana spell")
      );
      expect(suggestionButtons).toHaveLength(1);
      act(() => {
        suggestionButtons[0].click();
      });

      expect(textarea.value).toBe("Make a two-mana spell that discovers a card.");
      expect(sendBtn.disabled).toBe(false);
    } finally {
      unmount();
    }
  });

  test("unauthenticated state shows Sign in button, hides file attachment button, and triggers Keycloak signIn on click or Enter", () => {
    mockUseSession.mockReturnValue({ status: "unauthenticated" });
    const { container, unmount } = mount(<AuthoringHubPage />);
    try {
      expect(container.querySelector('button[aria-label="Attach file"]')).toBeNull();
      expect(container.querySelector('button[aria-label="Start chat"]')).toBeNull();

      const signInBtn = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === "Sign in"
      )!;
      expect(signInBtn).toBeDefined();
      act(() => {
        signInBtn.click();
      });
      expect(mockSignIn).toHaveBeenCalledWith("keycloak", { callbackUrl: window.location.href });

      const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
      act(() => {
        textarea.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
        );
      });
      expect(mockSignIn).toHaveBeenCalledTimes(2);

      // Dropping files while unauthenticated is ignored
      const form = container.querySelector("form")!;
      const png = new File(["png"], "drop.png", { type: "image/png" });
      const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(dropEvent, "dataTransfer", {
        value: { files: [png], types: ["Files"] },
      });
      act(() => {
        form.dispatchEvent(dropEvent);
      });
      expect(container.querySelector("img")).toBeNull();
    } finally {
      unmount();
    }
  });

  test("loading session hides file picker until authenticated, and authenticated empty composer disables Start chat", () => {
    mockUseSession.mockReturnValue({ status: "loading" });
    const { container, unmount } = mount(<AuthoringHubPage />);
    try {
      expect(container.querySelector('button[aria-label="Attach file"]')).toBeNull();
      expect(container.querySelector('button[aria-label="Start chat"]')).toBeNull();
      expect(
        Array.from(container.querySelectorAll("button")).some((b) => b.textContent === "Sign in")
      ).toBe(true);
    } finally {
      unmount();
    }

    mockUseSession.mockReturnValue({
      status: "authenticated",
      data: { token: { accessToken: "tok-1", isGuest: false } },
    });
    const authed = mount(<AuthoringHubPage />);
    try {
      const sendBtn = authed.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Start chat"]'
      )!;
      expect(sendBtn.disabled).toBe(true);
    } finally {
      authed.unmount();
    }
  });

  test("attaches image and document files via picker and drag-and-drop, validates invalid/oversized files, and revokes preview URLs", () => {
    const { container, unmount } = mount(<AuthoringHubPage />);
    try {
      const form = container.querySelector("form")!;
      const attachBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Attach file"]'
      )!;
      const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
      const clickSpy = jest.spyOn(input, "click").mockImplementation(() => {});
      act(() => {
        attachBtn.click();
      });
      expect(clickSpy).toHaveBeenCalledTimes(1);

      // Reject unsupported file type
      const badFile = new File(["binary"], "virus.exe", { type: "application/x-msdownload" });
      Object.defineProperty(input, "files", { value: [badFile], configurable: true });
      act(() => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("under 8 MB");

      // Reject oversized image
      const hugePng = new File(["x"], "huge.png", { type: "image/png" });
      Object.defineProperty(hugePng, "size", { value: uploadLimit + 1 });
      Object.defineProperty(input, "files", { value: [hugePng], configurable: true });
      act(() => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("under 8 MB");

      // Accept valid image + valid markdown doc via picker (clears error)
      const validPng = new File(["pngbytes"], "sprite.png", { type: "image/png" });
      const validMd = new File(["# Notes"], "design.md", { type: "text/markdown" });
      Object.defineProperty(input, "files", { value: [validPng, validMd], configurable: true });
      act(() => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(container.querySelector('img[alt="sprite.png"]')?.getAttribute("src")).toBe(
        "blob:preview/sprite.png"
      );
      expect(container.textContent).toContain("design.md");

      // Drag over with Files prevents default; without Files does not
      const dragOverFiles = new Event("dragover", { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(dragOverFiles, "dataTransfer", { value: { types: ["Files"] } });
      act(() => {
        form.dispatchEvent(dragOverFiles);
      });
      expect(dragOverFiles.defaultPrevented).toBe(true);

      const dragOverText = new Event("dragover", { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(dragOverText, "dataTransfer", { value: { types: ["text/plain"] } });
      act(() => {
        form.dispatchEvent(dragOverText);
      });
      expect(dragOverText.defaultPrevented).toBe(false);

      // Drop adds another document
      const droppedTxt = new File(["hello"], "lore.txt", { type: "text/plain" });
      const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(dropEvent, "dataTransfer", {
        value: { files: [droppedTxt], types: ["Files"] },
      });
      act(() => {
        form.dispatchEvent(dropEvent);
      });
      expect(dropEvent.defaultPrevented).toBe(true);
      expect(container.textContent).toContain("lore.txt");

      // Removing sprite.png revokes its blob URL
      const removeSprite = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Remove sprite.png"]'
      )!;
      act(() => {
        removeSprite.click();
      });
      expect(container.querySelector('img[alt="sprite.png"]')).toBeNull();
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview/sprite.png");
    } finally {
      unmount();
    }
  });

  test("creates project with uploaded attachments and artifact references, persists sessionStorage, refreshes history, and navigates", async () => {
    const refresh = jest.fn().mockResolvedValue(undefined);
    const removeReference = jest.fn();
    const refs = [
      { artifactId: "art-1", title: "Index Spark", kind: "card" },
      { artifactId: "art-2", title: "Dusk Palette", kind: "art" },
    ];
    mockUseConversationHistory.mockReturnValue({
      threads: [],
      ready: true,
      newChatRequest: 0,
      references: refs,
      removeReference,
      refresh,
    });

    (global.fetch as jest.Mock).mockImplementation((url: string) => {
      if (url.startsWith("/api/authoring/uploads")) {
        return Promise.resolve(
          createJsonResponse({
            url: "/api/authoring/uploads?owner=11111111-1111-1111-1111-111111111111&name=file.png",
            mediaType: "image/png",
          })
        );
      }
      if (url === "/graphql") {
        return Promise.resolve(createCreateProjectGqlResponse("proj-42"));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    const { container, unmount } = mount(<AuthoringHubPage />);
    try {
      // Reference chips render and can trigger removeReference
      const removeRefBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Remove Dusk Palette"]'
      )!;
      act(() => {
        removeRefBtn.click();
      });
      expect(removeReference).toHaveBeenCalledWith("art-2");

      // Attach a valid PNG
      const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
      const png = new File(["img"], "spark.png", { type: "image/png" });
      Object.defineProperty(input, "files", { value: [png], configurable: true });
      act(() => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });

      // Enter long prompt (> 80 chars) and submit via Enter key
      const longPrompt = "A".repeat(95);
      const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
      setTextareaValue(textarea, longPrompt);

      // Shift+Enter should NOT submit
      act(() => {
        textarea.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          })
        );
      });
      expect(global.fetch).not.toHaveBeenCalled();

      // Plain Enter calls form.requestSubmit()
      const form = container.querySelector("form")!;
      const requestSubmitSpy = jest.fn(() => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      form.requestSubmit = requestSubmitSpy;

      await act(async () => {
        textarea.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
        );
        await Promise.resolve();
      });

      expect(requestSubmitSpy).toHaveBeenCalledTimes(1);
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/authoring/uploads?filename=spark.png",
        expect.objectContaining({ method: "POST" })
      );
      const gqlCall = (global.fetch as jest.Mock).mock.calls.find(([u]) => u === "/graphql")!;
      expect(gqlCall).toBeDefined();
      expect(JSON.parse(String(gqlCall[1].body))).toMatchObject({
        operationName: "CreateAuthoringProject",
        variables: {
          title: "A".repeat(80),
          scope: "SINGLE_CARD",
        },
      });

      expect(sessionStorage.getItem("authoring-first-message:proj-42")).toBe(longPrompt);
      expect(
        JSON.parse(sessionStorage.getItem("authoring-first-message:proj-42:references") || "[]")
      ).toHaveLength(2);
      expect(
        JSON.parse(sessionStorage.getItem("authoring-first-message:proj-42:images") || "[]")
      ).toHaveLength(1);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(mockPush).toHaveBeenCalledWith("/authoring/proj-42");
    } finally {
      unmount();
    }
  });

  test("falls back to reference title when creating project with empty prompt and no files, and ignores empty form submit", async () => {
    const { container, rerender, unmount } = mount(<AuthoringHubPage />);
    try {
      const form = container.querySelector("form")!;
      // Submitting completely empty form does nothing
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(global.fetch).not.toHaveBeenCalled();

      // Provide a reference only
      mockUseConversationHistory.mockReturnValue({
        threads: [],
        ready: true,
        newChatRequest: 0,
        references: [{ artifactId: "art-9", title: "Ref Card", kind: "card" }],
        removeReference: jest.fn(),
        refresh: jest.fn().mockResolvedValue(undefined),
      });
      rerender(<AuthoringHubPage />);

      (global.fetch as jest.Mock).mockResolvedValueOnce(
        createCreateProjectGqlResponse("proj-ref")
      );

      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });

      const refGqlCall = (global.fetch as jest.Mock).mock.calls.find(([u]) => u === "/graphql")!;
      expect(JSON.parse(String(refGqlCall[1].body))).toMatchObject({
        operationName: "CreateAuthoringProject",
        variables: {
          title: "Ref Card",
          scope: "SINGLE_CARD",
        },
      });
      expect(sessionStorage.getItem("authoring-first-message:proj-ref:images")).toBeNull();
      expect(mockPush).toHaveBeenCalledWith("/authoring/proj-ref");
    } finally {
      unmount();
    }
  });

  test("handles API failure with sanitized error message and network exception with fallback message", async () => {
    const { container, unmount } = mount(<AuthoringHubPage />);
    try {
      const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
      const form = container.querySelector("form")!;
      setTextareaValue(textarea, "Build a frost mage");

      // 1) GraphQL error with internal details -> sanitized alert
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        createJsonResponse({
          errors: [{ message: "Internal Server Error at db.svc.cluster.local" }],
        })
      );
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      const alert1 = container.querySelector('[role="alert"]')!;
      expect(alert1.textContent).toBe("Workshop could not complete this request. Please try again.");
      expect(alert1.textContent).not.toContain("svc.cluster.local");
      expect(mockPush).not.toHaveBeenCalled();

      // 2) Null project payload -> default "Failed to create project"
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        createJsonResponse({ data: { createAuthoringProject: null } })
      );
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        "Failed to create project"
      );

      // 3) Thrown network TypeError -> actionFailure fallback
      (global.fetch as jest.Mock).mockImplementation((_url: string, init?: RequestInit) => {
        if (String(init?.body ?? "").includes("ReportAuthoringClientError")) {
          return Promise.resolve(
            createJsonResponse({ data: { reportAuthoringClientError: true } })
          );
        }
        return Promise.reject(new TypeError("Failed to fetch"));
      });
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        "Could not create the project. Please try again."
      );
    } finally {
      unmount();
    }
  });

  test("resets title, files, and error message and focuses composer when history.newChatRequest increments", () => {
    let historyState = {
      threads: [],
      ready: true,
      newChatRequest: 0,
      references: [],
      removeReference: jest.fn(),
      refresh: jest.fn().mockResolvedValue(undefined),
    };
    mockUseConversationHistory.mockImplementation(() => historyState);

    const { container, rerender, unmount } = mount(<AuthoringHubPage />);
    try {
      const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
      setTextareaValue(textarea, "Draft prompt");

      const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
      const badFile = new File(["x"], "bad.exe", { type: "application/octet-stream" });
      Object.defineProperty(input, "files", { value: [badFile], configurable: true });
      act(() => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(container.querySelector('[role="alert"]')).not.toBeNull();

      const focusSpy = jest.spyOn(textarea, "focus");
      historyState = { ...historyState, newChatRequest: 1 };
      rerender(<AuthoringHubPage />);

      expect(textarea.value).toBe("");
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(focusSpy).toHaveBeenCalled();
    } finally {
      unmount();
    }
  });

  test("uses first file name as fallback project title, tolerates null input.files, and blocks duplicate submits while in-flight", async () => {
    let resolveProject!: (res: Response) => void;
    (global.fetch as jest.Mock).mockImplementation((url: string) => {
      if (url.startsWith("/api/authoring/uploads")) {
        return Promise.resolve(
          createJsonResponse({
            url: "/api/authoring/uploads?owner=11111111-1111-1111-1111-111111111111&name=doc.txt",
            mediaType: "text/plain",
          })
        );
      }
      return new Promise<Response>((resolve) => {
        resolveProject = resolve;
      });
    });

    const { container, unmount } = mount(<AuthoringHubPage />);
    try {
      const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
      // Null files list is safely ignored
      Object.defineProperty(input, "files", { value: null, configurable: true });
      act(() => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });

      const doc = new File(["notes"], "card-spec.txt", { type: "text/plain" });
      Object.defineProperty(input, "files", { value: [doc], configurable: true });
      act(() => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });

      const form = container.querySelector("form")!;
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });

      // Second submit while creating is ignored
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(
        (global.fetch as jest.Mock).mock.calls.filter(([u]) => u === "/graphql")
      ).toHaveLength(1);

      await act(async () => {
        resolveProject(createCreateProjectGqlResponse("proj-doc"));
        await Promise.resolve();
      });

      const docGqlCall = (global.fetch as jest.Mock).mock.calls.find(([u]) => u === "/graphql")!;
      expect(JSON.parse(String(docGqlCall[1].body))).toMatchObject({
        operationName: "CreateAuthoringProject",
        variables: {
          title: "card-spec.txt",
          scope: "SINGLE_CARD",
        },
      });
      expect(mockPush).toHaveBeenCalledWith("/authoring/proj-doc");
    } finally {
      unmount();
    }
  });
});
