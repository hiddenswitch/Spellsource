/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useMutation, useQuery } from "@apollo/client/react";
import { signIn, useSession } from "next-auth/react";
import { useRouter } from "next/router";
import CollectionPage from "../../pages/collection";
import {
  CreateGameDeckDocument,
  DeleteGameDeckDocument,
  DuplicateGameDeckDocument,
  GetCatalogueCardsDocument,
  GetGameDecksDocument,
  UpdateGameDeckDocument,
} from "../../__generated__/client";
import type { CatalogueEntry } from "../../lib/collection-catalogue";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("@apollo/client/react", () => ({
  useQuery: jest.fn(),
  useMutation: jest.fn(),
}));

jest.mock("next-auth/react", () => ({
  useSession: jest.fn(),
  signIn: jest.fn(),
}));

jest.mock("next/router", () => ({
  useRouter: jest.fn(),
}));

jest.mock("next/link", () => {
  return ({ children, href, prefetch: _prefetch, shallow: _shallow, ...rest }: any) => (
    <a href={typeof href === "string" ? href : JSON.stringify(href)} {...rest}>
      {children}
    </a>
  );
});

jest.mock("../../components/public-site-layout", () => {
  const PublicSiteLayout = ({ children }: any) => <div data-testid="public-layout">{children}</div>;
  const PublicPageHeader = ({ title }: any) => <h1>{title}</h1>;
  return {
    __esModule: true,
    default: PublicSiteLayout,
    PublicPageHeader,
  };
});

jest.mock("../../components/collection/card-display", () => {
  const actual = jest.requireActual("../../components/collection/card-display");
  return {
    ...actual,
    __esModule: true,
    default: function MockCardDisplay(props: any) {
      return <div data-testid={`card-face-${props.id ?? props.name}`}>{props.name}</div>;
    },
  };
});

const mockUseQuery = useQuery as unknown as jest.Mock;
const mockUseMutation = useMutation as unknown as jest.Mock;
const mockUseSession = useSession as unknown as jest.Mock;
const mockSignIn = signIn as unknown as jest.Mock;
const mockUseRouter = useRouter as unknown as jest.Mock;

const sampleCatalogue: CatalogueEntry[] = [
  {
    id: "class_red",
    createdBy: "system",
    cardScript: {
      id: "class_red",
      name: "Pyromancer",
      type: "CLASS",
      heroClass: "RED",
      collectible: true,
      art: { primary: { r: 204, g: 51, b: 51, a: 1 } },
    } as any,
  },
  {
    id: "class_blue",
    createdBy: "system",
    cardScript: {
      id: "class_blue",
      name: "Mage",
      type: "CLASS",
      heroClass: "BLUE",
      collectible: true,
      art: { primary: { r: 51, g: 102, b: 204, a: 1 } },
    } as any,
  },
  {
    id: "minion_ember_fox",
    createdBy: "user-1",
    cardScript: {
      id: "minion_ember_fox",
      name: "Ember Fox",
      baseManaCost: 2,
      baseAttack: 3,
      baseHp: 2,
      type: "MINION",
      heroClass: "RED",
      rarity: "COMMON",
      collectible: true,
      description: "Dash.",
    } as any,
  },
  {
    id: "spell_frost_bolt",
    createdBy: "system",
    cardScript: {
      id: "spell_frost_bolt",
      name: "Frost Bolt",
      baseManaCost: 2,
      type: "SPELL",
      heroClass: "BLUE",
      rarity: "COMMON",
      collectible: true,
      description: "Deal 3 damage.",
    } as any,
  },
];

const userDeck = {
  id: "deck-user-1",
  name: "My Pyro Deck",
  heroClass: "RED",
  userId: "user-1",
  isStandardDeck: false,
  inventory: [{ cardId: "minion_ember_fox" }],
};

const premadeDeck = {
  id: "deck-premade-1",
  name: "Starter Mage",
  heroClass: "BLUE",
  userId: "system",
  isStandardDeck: true,
  inventory: [{ cardId: "spell_frost_bolt" }],
};

const unknownClassDeck = {
  id: "deck-other-1",
  name: "Mystery Deck",
  heroClass: "GREEN",
  userId: "system",
  isStandardDeck: true,
  inventory: [],
};

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

let host: HTMLDivElement;
let root: Root;

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: jest.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    })),
  });
});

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

function setupPageMocks({
  sessionStatus = "authenticated",
  user = "user-1",
  query = {} as Record<string, string>,
  decks = [userDeck, premadeDeck],
  decksLoading = false,
  decksError = undefined as Error | undefined,
  catalogueLoading = false,
  refetchDecks = jest.fn().mockResolvedValue({}),
  createDeckFn = jest.fn(),
  duplicateDeckFn = jest.fn(),
  updateDeckFn = jest.fn(),
  deleteDeckFn = jest.fn(),
}: {
  sessionStatus?: "authenticated" | "unauthenticated" | "loading";
  user?: string;
  query?: Record<string, string>;
  decks?: any[];
  decksLoading?: boolean;
  decksError?: Error;
  catalogueLoading?: boolean;
  refetchDecks?: jest.Mock;
  createDeckFn?: jest.Mock;
  duplicateDeckFn?: jest.Mock;
  updateDeckFn?: jest.Mock;
  deleteDeckFn?: jest.Mock;
} = {}) {
  const replace = jest.fn().mockResolvedValue(true);
  mockUseRouter.mockReturnValue({
    query,
    replace,
    push: jest.fn().mockResolvedValue(true),
    pathname: "/collection",
    asPath: "/collection",
  });
  mockUseSession.mockReturnValue({
    data: sessionStatus === "authenticated" ? { token: { sub: user } } : null,
    status: sessionStatus,
  });
  mockUseQuery.mockImplementation((doc: any) => {
    if (doc === GetCatalogueCardsDocument) {
      return {
        data: catalogueLoading ? undefined : { catalogueCards: sampleCatalogue },
        loading: catalogueLoading,
        error: undefined,
        refetch: jest.fn(),
      };
    }
    if (doc === GetGameDecksDocument) {
      return {
        data: decksError ? undefined : { decks: decks.map((collection) => ({ collection })) },
        loading: decksLoading,
        error: decksError,
        refetch: refetchDecks,
      };
    }
    return { data: undefined, loading: false, error: undefined, refetch: jest.fn() };
  });
  mockUseMutation.mockImplementation((doc: any) => {
    if (doc === CreateGameDeckDocument) return [createDeckFn, { loading: false }];
    if (doc === DuplicateGameDeckDocument) return [duplicateDeckFn, { loading: false }];
    if (doc === UpdateGameDeckDocument) return [updateDeckFn, { loading: false }];
    if (doc === DeleteGameDeckDocument) return [deleteDeckFn, { loading: false }];
    return [jest.fn(), { loading: false }];
  });
  return { replace, refetchDecks, createDeckFn, duplicateDeckFn };
}

describe("pages/collection.tsx integration", () => {
  test("unauthenticated visitors see sign-in button and premade decks, and can open/close mobile deck drawer", () => {
    setupPageMocks({
      sessionStatus: "unauthenticated",
      user: undefined,
      decks: [premadeDeck, unknownClassDeck],
    });

    act(() => {
      root.render(<CollectionPage />);
    });

    const signInBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Sign in to build decks")!;
    expect(signInBtn).toBeTruthy();
    act(() => signInBtn.click());
    expect(mockSignIn).toHaveBeenCalledWith("keycloak", { callbackUrl: location.href });

    const premadeList = host.querySelector('ul[aria-label="Premade Deck List"]')!;
    expect(premadeList.textContent).toContain("Starter Mage");
    expect(premadeList.textContent).toContain("Mystery Deck");
    expect(host.querySelector('ul[aria-label="Your Deck List"]')).toBeNull();

    // Open and close mobile drawer button
    const decksDrawerBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Decks")!;
    act(() => decksDrawerBtn.click());
    const closeBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Close")!;
    act(() => closeBtn.click());
  });

  test("handles loading deck, unavailable deck, and deck query error states", () => {
    // 1. Loading deck when deckId is in URL
    setupPageMocks({ query: { deckId: "deck-missing" }, decks: [], decksLoading: true });
    act(() => {
      root.render(<CollectionPage />);
    });
    expect(host.textContent).toContain("Loading deck…");

    // 2. Deck unavailable once loaded
    setupPageMocks({ query: { deckId: "deck-missing" }, decks: [], decksLoading: false });
    act(() => {
      root.render(<CollectionPage />);
    });
    const backLink = host.querySelector<HTMLAnchorElement>('a[href="/collection"]');
    expect(backLink?.textContent).toContain("Deck unavailable");

    // 3. Decks list loading & error banner
    setupPageMocks({ query: {}, decks: [], decksLoading: true, decksError: new Error("Failed") });
    act(() => {
      root.render(<CollectionPage />);
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not load decks");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Loading decks…");
  });

  test("creates a new deck from the dropdown and handles creation failure", async () => {
    const createDeckFn = jest
      .fn()
      .mockResolvedValueOnce({ data: { createDeck: { deckId: "deck-new-1" } } })
      .mockResolvedValueOnce({ data: { createDeck: {} } });
    const { replace, refetchDecks } = setupPageMocks({ createDeckFn });

    act(() => {
      root.render(<CollectionPage />);
    });

    // Open Create dropdown and pick Pyromancer
    const createToggle = [...host.querySelectorAll("button")].find((b) => b.textContent === "Create")!;
    act(() => createToggle.click());
    const pyroItem = [...host.querySelectorAll(".dropdown-item")].find((el) => el.textContent === "Pyromancer") as HTMLElement;
    expect(pyroItem).toBeTruthy();

    await act(async () => {
      pyroItem.click();
    });

    expect(createDeckFn).toHaveBeenCalledWith({
      variables: {
        input: { name: "New Pyromancer Deck", heroClass: "RED", format: "Spellsource", cardIds: [] },
      },
    });
    expect(refetchDecks).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith(
      { query: { deckId: "deck-new-1", offset: "0", heroClass: "ALLOWED" } },
      undefined,
      { scroll: false, shallow: true }
    );

    // Second click fails (missing deckId) -> error alert
    await act(async () => {
      pyroItem.click();
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not create the deck");
  });

  test("imports a community deck list, handles import error, and cancels import form", async () => {
    const createDeckFn = jest
      .fn()
      .mockResolvedValueOnce({ data: { createDeck: { deckId: "deck-imported-1" } } })
      .mockRejectedValueOnce(new Error("Invalid deck list"));
    const { replace, refetchDecks } = setupPageMocks({ createDeckFn });

    act(() => {
      root.render(<CollectionPage />);
    });

    const importToggle = [...host.querySelectorAll("button")].find((b) => b.textContent === "Import")!;
    act(() => importToggle.click());

    const textarea = host.querySelector<HTMLTextAreaElement>("#deck-list")!;
    expect(textarea).toBeTruthy();
    const submitBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Import deck") as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    act(() => setInputValue(textarea, "### Burn\nClass: Pyromancer\nFormat: Spellsource\n2x Ember Fox"));
    expect(submitBtn.disabled).toBe(false);

    await act(async () => {
      textarea.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(createDeckFn).toHaveBeenCalledWith({
      variables: {
        input: expect.objectContaining({ name: "", heroClass: "", deckList: expect.stringContaining("Ember Fox") }),
      },
    });
    expect(refetchDecks).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith(
      { query: { deckId: "deck-imported-1", offset: "0", heroClass: "ALLOWED" } },
      undefined,
      { scroll: false, shallow: true }
    );
    // Import form closed after success
    expect(host.querySelector("#deck-list")).toBeNull();

    // Open again, fail import, then cancel
    act(() => importToggle.click());
    const textarea2 = host.querySelector<HTMLTextAreaElement>("#deck-list")!;
    act(() => setInputValue(textarea2, "Bad list"));
    await act(async () => {
      textarea2.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not import");

    const cancelBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!;
    act(() => cancelBtn.click());
    expect(host.querySelector("#deck-list")).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  test("selects own deck, adds/removes cards, duplicates deck (success & failure), and refreshes on window focus", async () => {
    // Part 1: window focus refresh when no deckId selected
    const refetchDecks = jest
      .fn()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error("Network offline"));
    setupPageMocks({ query: {}, refetchDecks });

    act(() => {
      root.render(<CollectionPage />);
    });

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(refetchDecks).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not refresh your decks.");

    // Part 2: selected own deck -> add card, duplicate success & failure
    const duplicateDeckFn = jest
      .fn()
      .mockResolvedValueOnce({ data: { duplicateDeck: { collection: { id: "deck-copy-1" } } } })
      .mockResolvedValueOnce({ data: { duplicateDeck: {} } });
    const refetch2 = jest.fn().mockResolvedValue({});
    const { replace } = setupPageMocks({
      query: { deckId: "deck-user-1", heroClass: "ALLOWED" },
      duplicateDeckFn,
      refetchDecks: refetch2,
    });

    act(() => {
      root.render(<CollectionPage />);
    });

    expect(host.textContent).toContain("Deck · 1/30");

    // Duplicate while clean
    const dupBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Duplicate")!;
    await act(async () => {
      dupBtn.click();
    });
    expect(duplicateDeckFn).toHaveBeenCalledWith({ variables: { deckId: "deck-user-1" } });
    expect(refetch2).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith(
      { query: { deckId: "deck-copy-1", offset: "0", heroClass: "ALLOWED" } },
      undefined,
      { scroll: false, shallow: true }
    );

    // Duplicate failure sets alert
    await act(async () => {
      dupBtn.click();
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not duplicate this deck");

    // Adding a card via Collection updates deck count badge
    const addBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Add Ember Fox to deck"]')!;
    act(() => addBtn.click());
    expect(host.textContent).toContain("Deck · 2/30");
  });
});
