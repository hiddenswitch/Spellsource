/** @jest-environment jsdom */
import fs from "fs";
import path from "path";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mockBackendVersion = jest.fn();
jest.mock("@apollo/client/react", () => ({
  useQuery: (...args: unknown[]) => mockBackendVersion(...args),
}));

const mockRouter = {
  pathname: "/",
  asPath: "/",
};

jest.mock("next/router", () => ({
  useRouter: () => mockRouter,
}));

jest.mock("next/head", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="next-head">{children}</div>
  ),
}));

jest.mock("next/image", () => ({
  __esModule: true,
  default: ({ alt, src }: { alt?: string; src?: unknown }) => (
    <img alt={alt ?? ""} src={typeof src === "string" ? src : "/mock-img.png"} />
  ),
}));

jest.mock("next-auth/react", () => ({
  useSession: () => ({ data: null, status: "unauthenticated" }),
  signIn: jest.fn(),
  signOut: jest.fn(),
}));

import Footer from "../components/footer";
import CreativeLayout from "../components/creative-layout";
import PublicSiteLayout from "../components/public-site-layout";
import Seo from "../components/seo";
import {
  SPELLSOURCE_ORIGIN,
  buildSpellsourceJsonLd,
  canonicalUrlForPath,
  extractPlainTextExcerpt,
  noIndexRoute,
  resolveSpellsourceSeo,
  spellsourcePages,
} from "../lib/seo";
import DpaPage from "../pages/dpa";
import PrivacyPage from "../pages/privacy";
import { collectSitemapPaths } from "../server/sitemap";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

describe("Spellsource SEO, Privacy Policy, Data Protection Agreement, and Footer posture", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mockBackendVersion.mockReturnValue({ data: { backendVersion: "0.8.2" } });
    mockRouter.pathname = "/";
    mockRouter.asPath = "/";
    document.head.innerHTML = "";
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  test("canonicalUrlForPath strips query parameters, fragments, and trailing slashes", () => {
    expect(canonicalUrlForPath("/")).toBe("https://spellsource.com/");
    expect(canonicalUrlForPath("/game?utm_source=discord#canvas")).toBe(
      "https://spellsource.com/game"
    );
    expect(canonicalUrlForPath("/wiki/Awakening/")).toBe(
      "https://spellsource.com/wiki/Awakening"
    );
  });

  test("noIndexRoute flags internal, search, 404, and ephemeral workspace routes only", () => {
    expect(noIndexRoute("/404")).toBe(true);
    expect(noIndexRoute("/searchresults")).toBe(true);
    expect(noIndexRoute("/authoring/[projectId]")).toBe(true);
    expect(noIndexRoute("/api/public-config")).toBe(true);

    expect(noIndexRoute("/")).toBe(false);
    expect(noIndexRoute("/authoring")).toBe(false);
    expect(noIndexRoute("/privacy")).toBe(false);
    expect(noIndexRoute("/dpa")).toBe(false);
    expect(noIndexRoute("/[...mdPath]")).toBe(false);
  });

  test("extractPlainTextExcerpt strips HTML and produces clean meta descriptions", () => {
    const html = "<h2>How to Play</h2><p>Build a 30-card deck &amp; summon minions.</p>";
    expect(extractPlainTextExcerpt(html)).toBe(
      "How to Play Build a 30-card deck & summon minions."
    );
  });

  test("Seo component emits canonical, OpenGraph, Twitter Card, and Organization + VideoGame JSON-LD", async () => {
    mockRouter.pathname = "/game";
    mockRouter.asPath = "/game?buildId=latest";

    await act(async () => {
      root.render(<Seo />);
    });

    const title = document.querySelector("title");
    expect(title?.textContent).toBe(spellsourcePages["/game"].title);

    const canonical = document.querySelector('link[rel="canonical"]');
    expect(canonical?.getAttribute("href")).toBe("https://spellsource.com/game");

    const description = document.querySelector('meta[name="description"]');
    expect(description?.getAttribute("content")).toBe(spellsourcePages["/game"].description);

    expect(document.querySelector('meta[property="og:url"]')?.getAttribute("content")).toBe(
      "https://spellsource.com/game"
    );
    expect(document.querySelector('meta[property="og:site_name"]')?.getAttribute("content")).toBe(
      "Spellsource"
    );
    expect(document.querySelector('meta[name="twitter:card"]')?.getAttribute("content")).toBe(
      "summary_large_image"
    );

    const ldScript = document.querySelector('script[type="application/ld+json"]');
    expect(ldScript).not.toBeNull();
    const graph = JSON.parse(ldScript!.innerHTML)["@graph"] as Array<Record<string, unknown>>;
    expect(graph.some((n) => n["@type"] === "Organization" && n.name === "Hidden Switch, Inc.")).toBe(
      true
    );
    expect(
      graph.some(
        (n) =>
          Array.isArray(n["@type"]) &&
          (n["@type"] as string[]).includes("VideoGame") &&
          (n["@type"] as string[]).includes("WebApplication")
      )
    ).toBe(true);
  });

  test("Footer keeps the website version independent of live backend updates and errors", async () => {
    const original = process.env.NEXT_PUBLIC_WEBSITE_VERSION;
    process.env.NEXT_PUBLIC_WEBSITE_VERSION = "1.2.3";
    try {
      for (const [result, label] of [
        [{}, "…"],
        [{ data: { backendVersion: "0.8.2" } }, "0.8.2"],
        [{ data: { backendVersion: "0.8.3" } }, "0.8.3"],
        [{ error: new Error("offline") }, "unavailable"],
      ] as const) {
        mockBackendVersion.mockReturnValue(result);
        await act(async () => { root.render(<Footer />); });
        expect(host.textContent).toContain("Website 1.2.3");
        expect(host.textContent).toContain(`Backend ${label}`);
      }
      expect(mockBackendVersion).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        ssr: false, fetchPolicy: "no-cache", pollInterval: 60_000,
      }));
    } finally {
      if (original === undefined) delete process.env.NEXT_PUBLIC_WEBSITE_VERSION;
      else process.env.NEXT_PUBLIC_WEBSITE_VERSION = original;
    }
  });

  test("Footer links Privacy Policy and Data Protection Agreement across CreativeLayout and PublicSiteLayout", async () => {
    for (const Wrapper of [CreativeLayout, PublicSiteLayout]) {
      await act(async () => {
        root.render(
          <Wrapper>
            <div>Body</div>
          </Wrapper>
        );
      });
      const footer = host.querySelector("footer");
      expect(footer).not.toBeNull();
      const hrefs = Array.from(footer!.querySelectorAll("a")).map((a) => a.getAttribute("href"));
      expect(hrefs).toContain("/privacy");
      expect(hrefs).toContain("/dpa");
      expect(hrefs).toContain("https://hiddenswitch.com/");
      expect(footer!.textContent).toContain("Hidden Switch, Inc.");
      expect(footer!.textContent).toContain("Privacy Policy");
      expect(footer!.textContent).toContain("Data Protection Agreement");
    }

    await act(async () => {
      root.render(<Footer />);
    });
    expect(host.querySelector('footer a[href="/privacy"]')).not.toBeNull();
    expect(host.querySelector('footer a[href="/dpa"]')).not.toBeNull();
  });

  test("Privacy Policy discloses OIDC login, gameplay/social data, Authoring Studio RLS, GA4, and #data-deletion steps", async () => {
    mockRouter.pathname = "/privacy";
    mockRouter.asPath = "/privacy";

    await act(async () => {
      root.render(<PrivacyPage />);
    });

    const text = host.textContent || "";
    expect(text).toContain("Hidden Switch, Inc.");
    expect(text).toContain("1890 Bryant Street, San Francisco, CA 94110");
    expect(text).toContain("login.spellsource.com");
    expect(text).toContain("Google Analytics 4");
    expect(text).toContain("Row-Level Security");
    expect(text).not.toContain("—");

    expect(host.querySelector("#authoring-studio-data")?.tagName).toBe("H3");
    const deletionHeading = host.querySelector("#data-deletion");
    expect(deletionHeading?.tagName).toBe("H2");
    const stepsList = host.querySelector("ol");
    expect(stepsList?.querySelectorAll("li").length).toBe(4);
    expect(host.querySelector('a[href="mailto:support@hiddenswitch.com"]')).not.toBeNull();
    expect(host.querySelector('a[href="/dpa"]')).not.toBeNull();
  });

  test("Data Protection Agreement discloses GDPR Art. 28 terms, security measures, subprocessors, and SCCs", async () => {
    mockRouter.pathname = "/dpa";
    mockRouter.asPath = "/dpa";

    await act(async () => {
      root.render(<DpaPage />);
    });

    const text = host.textContent || "";
    expect(text).toContain("Hidden Switch, Inc.");
    expect(text).toContain("Standard Contractual Clauses");
    expect(text).toContain("Decision (EU) 2021/914");
    expect(text).toContain("CCPA/CPRA");
    expect(text).toContain("AppMana, Inc.");
    expect(text).toContain("Amazon Web Services, Inc.");
    expect(text).toContain("OpenAI, L.L.C.");
    expect(text).not.toContain("—");

    expect(host.querySelector("#security-measures")?.tagName).toBe("H2");
    expect(host.querySelector("#subprocessors")?.tagName).toBe("H2");
    expect(host.querySelector("#standard-contractual-clauses")?.tagName).toBe("H2");
    expect(host.querySelector('a[href="/privacy"]')).not.toBeNull();
  });

  test("robots.txt, llms.txt, and collectSitemapPaths expose unique indexable URLs with unique titles", async () => {
    const publicDir = path.join(process.cwd(), "public");
    const robots = fs.readFileSync(path.join(publicDir, "robots.txt"), "utf8");
    expect(robots).toContain(`Sitemap: ${SPELLSOURCE_ORIGIN}/sitemap.xml`);

    const llms = fs.readFileSync(path.join(publicDir, "llms.txt"), "utf8");
    expect(llms).toContain(`${SPELLSOURCE_ORIGIN}/privacy`);
    expect(llms).toContain(`${SPELLSOURCE_ORIGIN}/dpa`);
    expect(llms).toContain(`${SPELLSOURCE_ORIGIN}/authoring`);

    const paths = await collectSitemapPaths();
    expect(paths).toEqual([...new Set(paths)]);
    for (const required of [
      "/",
      "/home",
      "/game",
      "/authoring",
      "/card-editor",
      "/collection",
      "/download",
      "/contribute",
      "/privacy",
      "/dpa",
      "/wiki",
      "/whats-new",
      "/credits",
      "/delete-account",
    ]) {
      expect(paths).toContain(required);
    }

    const staticTitles = Object.values(spellsourcePages).map((p) => p.title);
    expect(new Set(staticTitles).size).toBe(staticTitles.length);

    const resolvedJsonLd = buildSpellsourceJsonLd({
      canonical: `${SPELLSOURCE_ORIGIN}/authoring`,
      title: spellsourcePages["/authoring"].title,
      description: spellsourcePages["/authoring"].description,
      image: resolveSpellsourceSeo({ route: "/authoring", asPath: "/authoring" }).image,
      cleanPath: "/authoring",
    });
    expect(resolvedJsonLd["@context"]).toBe("https://schema.org");
    expect(resolvedJsonLd["@graph"].length).toBeGreaterThanOrEqual(4);
  });
});
