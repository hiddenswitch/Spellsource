import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { InMemoryOpenFgaClient } from "../../server/authoring/openfga-client";
import {
  AuthoringSharingService,
  setAuthoringSharingServiceForTests,
} from "../../server/authoring/sharing-service";
import SharedLandingPage, { getServerSideProps } from "../../pages/share/[token]";
import { ConversantAvatar } from "../../components/authoring/ChatControls";
import { buildShareConversionStarters } from "../../lib/share-starters";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("next/head", () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

jest.mock("next/router", () => ({
  useRouter: () => ({ pathname: "/share/[token]", asPath: "/share/test-token", query: {} }),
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

describe("Shared Conversation & Artifact OpenGraph Landing + Conversant Avatars", () => {
  afterEach(() => {
    setAuthoringSharingServiceForTests(null);
  });

  test("renders OpenGraph metadata, artifact card preview, conversant avatars, and 3 conversion starter CTAs for shared artifacts", async () => {
    const sharing = new AuthoringSharingService(new InMemoryOpenFgaClient());
    sharing.registerProfile("owner-1", "alice", "Alice Designer");
    await sharing.registerThreadOwnership({
      projectId: "proj-1",
      threadId: "thread-1",
      ownerSub: "owner-1",
      title: "Alley Lookout Workshop",
    });
    const link = await sharing.createOrUpdateShareLink({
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
    setAuthoringSharingServiceForTests(sharing);

    const res = { statusCode: 200 };
    const ssr = await getServerSideProps({
      params: { token: link.token },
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
  });

  test("returns 404 for revoked or unknown share tokens", async () => {
    const sharing = new AuthoringSharingService(new InMemoryOpenFgaClient());
    setAuthoringSharingServiceForTests(sharing);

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

  test("renders THREAD EDITOR share link (sign-in required) and covers all starter fallback branches", async () => {
    const sharing = new AuthoringSharingService(new InMemoryOpenFgaClient());
    sharing.registerProfile("owner-1", "alice", "Alice Designer");
    await sharing.registerThreadOwnership({
      projectId: "proj-2",
      threadId: "thread-2",
      ownerSub: "owner-1",
      title: "Clint Eastwood vs Quentin Tarantino",
    });
    const link = await sharing.createOrUpdateShareLink({
      actorSub: "owner-1",
      scope: "THREAD",
      projectId: "proj-2",
      threadId: "thread-2",
      title: "Clint Eastwood vs Quentin Tarantino",
      role: "EDITOR",
      requiresAuth: true,
    });
    setAuthoringSharingServiceForTests(sharing);

    const res = { statusCode: 200 };
    const ssr = await getServerSideProps({
      params: { token: link.token },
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

    // Exercise fallback subject branches in buildShareConversionStarters
    const fallbackArtifact = buildShareConversionStarters({
      scope: "ARTIFACT",
      title: "  ",
      artifactKey: "soundstage_12",
      artifactKind: "SPRITE",
      projectId: "proj-2",
      token: "tok-fallback-1",
    });
    expect(fallbackArtifact[0].prompt).toContain("soundstage_12");

    const fallbackDefault = buildShareConversionStarters({
      scope: "THREAD",
      title: "",
      projectId: "proj-2",
      token: "tok-fallback-2",
    });
    expect(fallbackDefault[0].prompt).toContain("this creation");
  });
});
