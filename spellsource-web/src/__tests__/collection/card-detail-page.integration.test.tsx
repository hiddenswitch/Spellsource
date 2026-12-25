/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import CardPage, { getServerSideProps } from "../../pages/cards/[id]";
import { getPublicCatalogueCard } from "../../server/public-catalogue-card";
import type { CardDef } from "../../components/collection/card-display";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../server/public-catalogue-card", () => ({
  getPublicCatalogueCard: jest.fn(),
}));

jest.mock("../../components/public-site-layout", () => {
  const PublicSiteLayout = ({ title, description, image, children }: any) => (
    <div data-testid="public-layout" data-title={title} data-description={description} data-image={image}>
      {children}
    </div>
  );
  const PublicPageHeader = ({ eyebrow, title }: any) => (
    <header>
      <span>{eyebrow}</span>
      <h1>{title}</h1>
    </header>
  );
  const ContentPanel = ({ children }: any) => <section>{children}</section>;
  return {
    __esModule: true,
    default: PublicSiteLayout,
    PublicPageHeader,
    ContentPanel,
  };
});

jest.mock("../../lib/card-face/hand-card-image", () => ({
  HandCardImage: ({ card }: any) => <div data-testid="card-face">{card?.name}</div>,
}));

jest.mock("next/link", () => {
  return ({ children, href, ...rest }: any) => (
    <a href={typeof href === "string" ? href : "#"} {...rest}>
      {children}
    </a>
  );
});

const mockGetPublicCatalogueCard = getPublicCatalogueCard as unknown as jest.Mock;

const sampleCard: CardDef = {
  id: "minion_index_spark",
  name: "Index Spark",
  baseManaCost: 1,
  baseAttack: 2,
  baseHp: 1,
  type: "MINION",
  heroClass: "RED",
  rarity: "RARE",
  collectible: true,
  description: "Opener: Draw a card.",
} as any;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  jest.clearAllMocks();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("pages/cards/[id].tsx", () => {
  test("getServerSideProps returns card props when card exists", async () => {
    mockGetPublicCatalogueCard.mockResolvedValue(sampleCard);
    const result = await getServerSideProps({ params: { id: "minion_index_spark" } } as any);
    expect(mockGetPublicCatalogueCard).toHaveBeenCalledWith("minion_index_spark");
    expect(result).toEqual({ props: { card: sampleCard } });
  });

  test("getServerSideProps returns notFound when card is missing or params are omitted", async () => {
    mockGetPublicCatalogueCard.mockResolvedValue(undefined);
    const missing = await getServerSideProps({ params: { id: "does_not_exist" } } as any);
    expect(missing).toEqual({ notFound: true });

    const noParams = await getServerSideProps({} as any);
    expect(mockGetPublicCatalogueCard).toHaveBeenCalledWith("");
    expect(noParams).toEqual({ notFound: true });
  });

  test("CardPage renders CardTemplate with card metadata, face, and Card Editor link", () => {
    act(() => {
      root.render(<CardPage card={sampleCard} />);
    });

    const layout = host.querySelector('[data-testid="public-layout"]')!;
    expect(layout.getAttribute("data-title")).toBe("Index Spark | Spellsource Card");
    expect(layout.getAttribute("data-description")).toContain("Index Spark (1 Mana RARE MINION");
    expect(layout.getAttribute("data-image")).toBe("/api/try/card-image?cardId=minion_index_spark");

    expect(host.querySelector("h1")?.textContent).toBe("Index Spark");
    expect(host.querySelector("h2")?.textContent).toContain("Index Spark (1)");
    expect(host.querySelector('[data-testid="card-face"]')?.textContent).toBe("Index Spark");
    expect(host.textContent).toContain("Opener: Draw a card.");
    const editorLink = host.querySelector<HTMLAnchorElement>('a[href="/card-editor?card=minion_index_spark"]');
    expect(editorLink?.textContent).toBe("Open in Card Editor");
  });
});
