import http from "node:http";
import type { AddressInfo } from "node:net";
import { ReadableStream, TransformStream, WritableStream } from "node:stream/web";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { InMemoryOpenFgaClient } from "../../server/authoring/openfga-client";
import {
  AuthoringSharingService,
  getAuthoringSharingService,
  setAuthoringSharingServiceForTests,
} from "../../server/authoring/sharing-service";
import SharedLandingPage, { getServerSideProps } from "../../pages/share/[token]";
import { ConversantAvatar } from "../../components/authoring/ChatControls";
import { buildShareConversionStarters } from "../../lib/share-starters";

Object.assign(globalThis, { ReadableStream, TransformStream, WritableStream });
if (typeof globalThis.fetch === "undefined") {
  globalThis.fetch = ((input: string | URL, init?: RequestInit) =>
    new Promise((resolve, reject) => {
      const u = new URL(String(input));
      const req = http.request(
        {
          hostname: u.hostname,
          port: u.port,
          path: u.pathname + u.search,
          method: init?.method || "GET",
          headers: (init?.headers as Record<string, string>) || {},
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            resolve({
              ok: (res.statusCode ?? 500) >= 200 && (res.statusCode ?? 500) < 300,
              status: res.statusCode ?? 500,
              text: async () => text,
              json: async () => JSON.parse(text),
            } as Response);
          });
        }
      );
      req.on("error", reject);
      if (init?.body) req.write(init.body);
      req.end();
    })) as typeof fetch;
}
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../server/authoring/request-auth", () => ({
  resolveAuthoringCallerAuth: jest.fn(async () => null),
}));

jest.mock("next/head", () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

jest.mock("next/router", () => ({
  useRouter: () => ({
    pathname: "/share/[token]",
    asPath: "/share/test-token",
    query: {},
    push: jest.fn(async () => true),
  }),
}));

jest.mock("next-auth/react", () => ({
  useSession: () => ({ data: null, status: "unauthenticated" }),
  getSession: jest.fn(async () => ({ token: { sub: "guest-1", accessToken: "tok-guest-1", isGuest: true } })),
  signIn: jest.fn(async () => ({ ok: true })),
}));

const mockSharingApolloClient = {
  query: jest.fn(async () => ({ data: {} })),
  mutate: jest.fn(async () => ({ data: {} })),
};
jest.mock("@apollo/client/react", () => ({
  useApolloClient: () => mockSharingApolloClient,
  useQuery: () => ({ data: undefined, loading: false, error: undefined, refetch: jest.fn() }),
  useMutation: () => [jest.fn(async () => ({ data: {} })), { loading: false }],
  useSubscription: () => ({ data: undefined, loading: false, error: undefined }),
}));

function renderHtml(element: React.ReactElement): string {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() => {
      root.render(element);
    });
    return container.innerHTML;
  } finally {
    act(() => root.unmount());
    container.remove();
  }
}

async function startRemoteSharingGraphQLServer(remoteSharing: AuthoringSharingService) {
  const {
    createAuthoringAgentGraphQLSchema,
    createAuthoringGraphQLHttpHandler,
  } = await import("../../server/authoring/graphql-subgraph");
  const schema = createAuthoringAgentGraphQLSchema({
    sharingService: remoteSharing,
  });
  const handler = createAuthoringGraphQLHttpHandler(schema, async () => null);
  const server = http.createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const prevHost = process.env.GRAPHQL_HOST;
  process.env.GRAPHQL_HOST = `http://127.0.0.1:${port}`;
  return {
    close: async () => {
      if (prevHost === undefined) delete process.env.GRAPHQL_HOST;
      else process.env.GRAPHQL_HOST = prevHost;
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    },
  };
}

describe("Shared Conversation & Artifact OpenGraph Landing + Conversant Avatars (GraphQL SSR)", () => {
  afterEach(() => {
    // Keep local process sharing singleton empty to prove /share/[token] SSR resolves strictly via GraphQL!
    setAuthoringSharingServiceForTests(null);
  });

  test("resolves shared artifact via remote GraphQL (even when local web pod sharing service is empty), rendering OG tags, card preview, avatars, and 3 starters", async () => {
    const emptyWebPodSharing = new AuthoringSharingService(new InMemoryOpenFgaClient());
    setAuthoringSharingServiceForTests(emptyWebPodSharing);

    const remoteAgentSharing = new AuthoringSharingService(new InMemoryOpenFgaClient());
    remoteAgentSharing.registerProfile("owner-1", "alice", "Alice Designer");
    await remoteAgentSharing.registerThreadOwnership({
      projectId: "proj-1",
      threadId: "thread-1",
      ownerSub: "owner-1",
      title: "Alley Lookout Workshop",
    });
    const link = await remoteAgentSharing.createOrUpdateShareLink({
      actorSub: "owner-1",
      scope: "ARTIFACT",
      projectId: "proj-1",
      threadId: "thread-1",
      artifactKey: "minion_alley_lookout",
      artifactKind: "CARD",
      title: "Alley Lookout",
      role: "VIEWER",
      requiresAuth: false,
    });

    // Confirm web pod's local singleton does NOT have the link in RAM
    expect(getAuthoringSharingService().resolveShareLink(link.id)).toBeNull();

    const remote = await startRemoteSharingGraphQLServer(remoteAgentSharing);
    try {
      const res = { statusCode: 200 };
      const ssr = await getServerSideProps({
        params: { token: link.id },
        req: { headers: { host: "spellsource.com" } },
        res,
      } as never);
      expect(res.statusCode).toBe(200);
      const props = (ssr as { props: React.ComponentProps<typeof SharedLandingPage> }).props;
      expect(props.found).toBe(true);
      expect(props.ogTitle).toContain("Alley Lookout");
      expect(props.ogImage).toContain("/api/try/card-image?cardId=minion_alley_lookout");
      expect(props.starters).toHaveLength(3);
      expect(props.starters.map((s) => s.id)).toEqual(["play", "edit", "expand"]);

      const html = renderHtml(<SharedLandingPage {...props} />);
      expect(html).toContain("Alley Lookout");
      expect(html).toContain("Play a match with this");
      expect(html).toContain("Edit &amp; remix in Workshop");
      expect(html).toContain("Build a deck around this");
      expect(html).toContain("AD"); // Alice Designer initials
    } finally {
      await remote.close();
    }
  });

  test("returns 404 for revoked or unknown share tokens over GraphQL", async () => {
    const remoteAgentSharing = new AuthoringSharingService(new InMemoryOpenFgaClient());
    const remote = await startRemoteSharingGraphQLServer(remoteAgentSharing);
    try {
      const res = { statusCode: 200 };
      const ssr = await getServerSideProps({
        params: { token: "revoked-or-missing-token" },
        req: { headers: { host: "spellsource.com" } },
        res,
      } as never);
      expect(res.statusCode).toBe(404);
      const props = (ssr as { props: React.ComponentProps<typeof SharedLandingPage> }).props;
      expect(props.found).toBe(false);
      const html = renderHtml(<SharedLandingPage {...props} />);
      expect(html).toContain("Share link unavailable");
    } finally {
      await remote.close();
    }
  });

  test("ConversantAvatar renders crisp initials and accessible role tooltip", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() => {
        root.render(
          <ConversantAvatar
            initials="BC"
            color="#389870"
            displayName="Bob Collaborator"
            role="EDITOR"
          />
        );
      });
      const el = container.querySelector('[data-testid="conversant-avatar"]');
      expect(el?.textContent).toBe("BC");
      expect(el?.getAttribute("title")).toBe("Bob Collaborator (editor)");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  test("renders THREAD EDITOR share link (sign-in required) over GraphQL and covers all starter fallback branches", async () => {
    const remoteAgentSharing = new AuthoringSharingService(new InMemoryOpenFgaClient());
    remoteAgentSharing.registerProfile("owner-1", "alice", "Alice Designer");
    await remoteAgentSharing.registerThreadOwnership({
      projectId: "proj-2",
      threadId: "thread-2",
      ownerSub: "owner-1",
      title: "Clint Eastwood vs Quentin Tarantino",
    });
    const link = await remoteAgentSharing.createOrUpdateShareLink({
      actorSub: "owner-1",
      scope: "THREAD",
      projectId: "proj-2",
      threadId: "thread-2",
      title: "Clint Eastwood vs Quentin Tarantino",
      role: "EDITOR",
      requiresAuth: true,
    });

    const remote = await startRemoteSharingGraphQLServer(remoteAgentSharing);
    try {
      const res = { statusCode: 200 };
      const ssr = await getServerSideProps({
        params: { token: link.id },
        req: { headers: { host: "localhost:3000", "x-forwarded-proto": "http" } },
        res,
      } as never);
      expect(res.statusCode).toBe(200);
      const props = (ssr as { props: React.ComponentProps<typeof SharedLandingPage> }).props;
      expect(props.found).toBe(true);
      expect(props.link?.scope).toBe("THREAD");
      expect(props.link?.requiresAuth).toBe(true);
      const html = renderHtml(<SharedLandingPage {...props} />);
      expect(html).toContain("Clint Eastwood vs Quentin Tarantino");
      expect(html).toContain("Join");
    } finally {
      await remote.close();
    }

    const fallbackArtifact = buildShareConversionStarters({
      scope: "ARTIFACT",
      title: "  ",
      artifactKey: "soundstage_12",
      artifactKind: "SPRITE",
      projectId: "proj-2",
      inviteId: "00000000-0000-4000-8000-000000000111",
    });
    expect(fallbackArtifact[0].prompt).toContain("soundstage_12");

    const fallbackDefault = buildShareConversionStarters({
      scope: "THREAD",
      title: "",
      projectId: "proj-2",
      inviteId: "00000000-0000-4000-8000-000000000222",
    });
    expect(fallbackDefault[0].prompt).toContain("this creation");
  });
});
