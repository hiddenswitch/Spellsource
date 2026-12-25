/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { TouchBackend } from "react-dnd-touch-backend";
import { useMutation, useQuery } from "@apollo/client/react";
import { useRouter } from "next/router";
import Collection from "../../components/collection/collection";
import { Deck } from "../../components/collection/deck";
import CollectionCard from "../../components/collection/collection-card";
import { CardCache } from "../../pages/collection";
import type { CatalogueEntry } from "../../lib/collection-catalogue";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("@apollo/client/react", () => ({
  useQuery: jest.fn(),
  useMutation: jest.fn(),
}));

jest.mock("next/router", () => ({
  useRouter: jest.fn(),
}));

jest.mock("next/link", () => {
  return ({ children, href, prefetch: _prefetch, ...rest }: any) => (
    <a href={typeof href === "string" ? href : "#"} {...rest}>
      {children}
    </a>
  );
});

jest.mock("../../components/collection/card-display", () => {
  return function MockCardDisplay(props: any) {
    return <div data-testid={`card-face-${props.id ?? props.name}`}>{props.name}</div>;
  };
});

const mockUseQuery = useQuery as unknown as jest.Mock;
const mockUseMutation = useMutation as unknown as jest.Mock;
const mockUseRouter = useRouter as unknown as jest.Mock;

const sampleCards: CatalogueEntry[] = [
  {
    id: "class_red",
    createdBy: "system",
    cardScript: {
      id: "class_red",
      name: "Pyromancer",
      type: "CLASS",
      heroClass: "RED",
      collectible: true,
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
    } as any,
  },
  {
    id: "minion_ember_fox",
    createdBy: "user-1",
    lastModified: "2026-12-20T00:00:00Z",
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
      description: "Dash. Deal 1 damage.",
    } as any,
  },
  {
    id: "spell_frost_bolt",
    createdBy: "system",
    lastModified: "2026-12-19T00:00:00Z",
    cardScript: {
      id: "spell_frost_bolt",
      name: "Frost Bolt",
      baseManaCost: 2,
      type: "SPELL",
      heroClass: "BLUE",
      rarity: "COMMON",
      collectible: true,
      description: "Deal $3 damage and Stun.",
    } as any,
  },
  {
    id: "minion_sky_archon",
    createdBy: "system",
    lastModified: "2026-12-18T00:00:00Z",
    cardScript: {
      id: "minion_sky_archon",
      name: "Sky Archon",
      baseManaCost: 6,
      baseAttack: 6,
      baseHp: 6,
      type: "MINION",
      heroClass: "ANY",
      rarity: "LEGENDARY",
      collectible: true,
      description: "Opener: Draw two cards.",
    } as any,
  },
];

const classes = { RED: "Pyromancer", BLUE: "Mage" };
const classColors = { RED: "#cc3333", BLUE: "#3366cc" };

function makeRouter(query: Record<string, string | string[]> = {}) {
  const replace = jest.fn().mockResolvedValue(true);
  mockUseRouter.mockReturnValue({
    query,
    replace,
    push: jest.fn().mockResolvedValue(true),
    pathname: "/collection",
    asPath: "/collection",
  });
  return { replace };
}

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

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

describe.each([
  ["mouse+keyboard (HTML5Backend)", HTML5Backend, undefined],
  ["touch (TouchBackend)", TouchBackend, { enableMouseEvents: true }],
] as const)("Collection integration under %s", (_label, Backend, backendOpts) => {
  test("renders cards, filters by search/class, toggles table view, and adds cards to a deck", () => {
    const { replace } = makeRouter();
    const addToDeck = jest.fn();
    mockUseQuery.mockReturnValue({
      data: { catalogueCards: sampleCards },
      loading: false,
      error: undefined,
      refetch: jest.fn(),
    });

    act(() => {
      root.render(
        <DndProvider backend={Backend as any} options={backendOpts}>
          <Collection
            classes={classes}
            classColors={classColors}
            heroClass=""
            offset={0}
            addToDeck={addToDeck}
            user="user-1"
          />
        </DndProvider>
      );
    });

    expect(host.textContent).toContain("1–3 of 3");
    const addBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Add Ember Fox to deck"]')!;
    expect(addBtn).toBeTruthy();
    act(() => addBtn.click());
    expect(addToDeck).toHaveBeenCalledWith("minion_ember_fox");

    // Toggle to table view
    const tableBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Table")!;
    act(() => tableBtn.click());
    expect(replace).toHaveBeenCalledWith(
      { query: { view: "table" } },
      undefined,
      { scroll: false, shallow: true }
    );

    // Submit search
    const searchInput = host.querySelector<HTMLInputElement>('input[aria-label="Search collection cards"]')!;
    act(() => setInputValue(searchInput, "Frost"));
    act(() => {
      searchInput.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(replace).toHaveBeenCalledWith(
      { query: { search: "Frost" } },
      undefined,
      { scroll: false, shallow: true }
    );

    // Filter by hero class
    const classSelect = host.querySelector<HTMLSelectElement>('select[aria-label="Hero Class"]')!;
    act(() => setInputValue(classSelect, "RED"));
    expect(replace).toHaveBeenCalledWith(
      { query: { heroClass: "RED" } },
      undefined,
      { scroll: false, shallow: true }
    );
  });

  test("renders table view with stats/edit links and handles query error retry", () => {
    makeRouter({ view: "table" });
    const refetch = jest.fn();
    mockUseQuery.mockReturnValue({
      data: { catalogueCards: sampleCards },
      loading: false,
      error: undefined,
      refetch,
    });

    act(() => {
      root.render(
        <DndProvider backend={Backend as any} options={backendOpts}>
          <Collection
            classes={classes}
            classColors={classColors}
            heroClass=""
            offset={0}
            user="user-1"
          />
        </DndProvider>
      );
    });

    expect(host.querySelector('table[aria-label="Collection cards"]')).toBeTruthy();
    expect(host.textContent).toContain("Edit card");
    expect(host.textContent).toContain("Edit copy");

    mockUseQuery.mockReturnValue({
      data: undefined,
      loading: false,
      error: new Error("GraphQL down"),
      refetch,
    });
    act(() => {
      root.render(
        <DndProvider backend={Backend as any} options={backendOpts}>
          <Collection
            classes={classes}
            classColors={classColors}
            heroClass=""
            offset={0}
            user="user-1"
          />
        </DndProvider>
      );
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Unable to load cards");
    const retryBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry")!;
    act(() => retryBtn.click());
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  test("handles pagination, filters drawer, card types dropdown, ordering, collectibility, ownOnly, reset, loading, and empty states", () => {
    // Generate 30 cards to exercise Prev/Next pagination at 25/page
    const manyCards: CatalogueEntry[] = [
      ...sampleCards,
      ...Array.from({ length: 28 }, (_, i) => ({
        id: `minion_extra_${i}`,
        createdBy: i % 2 === 0 ? "user-1" : "system",
        lastModified: "2026-12-10T00:00:00Z",
        cardScript: {
          id: `minion_extra_${i}`,
          name: `Extra Minion ${String(i).padStart(2, "0")}`,
          baseManaCost: (i % 7) + 1,
          baseAttack: 2,
          baseHp: 2,
          type: "MINION",
          heroClass: "ANY",
          rarity: "COMMON",
          collectible: true,
          description: "Basic minion.",
        } as any,
      })),
    ];

    const { replace } = makeRouter({ offset: "25", ownOnly: "true", orderBy: "NAME_ASC" });
    mockUseQuery.mockReturnValue({
      data: { catalogueCards: manyCards },
      loading: false,
      error: undefined,
      refetch: jest.fn(),
    });

    act(() => {
      root.render(
        <DndProvider backend={Backend as any} options={backendOpts}>
          <Collection
            classes={classes}
            classColors={classColors}
            heroClass="ALLOWED"
            mainHeroClass="RED"
            offset={25}
            user="user-1"
          />
        </DndProvider>
      );
    });

    // Filters toggle button shows active filter indicator and toggles aria-expanded
    const filtersToggle = host.querySelector<HTMLButtonElement>('button[aria-controls="collection-filters"]')!;
    expect(filtersToggle.textContent).toContain("Filters •");
    expect(filtersToggle.getAttribute("aria-expanded")).toBe("false");
    act(() => filtersToggle.click());
    expect(filtersToggle.getAttribute("aria-expanded")).toBe("true");

    // Cards view button
    const cardsBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Cards")!;
    act(() => cardsBtn.click());
    expect(replace).toHaveBeenCalledWith(
      { query: expect.objectContaining({ view: "cards" }) },
      undefined,
      { scroll: false, shallow: true }
    );

    // Pager: limit change, Next/Prev
    const limitSelect = host.querySelector<HTMLSelectElement>('select[aria-label="Cards per page"]')!;
    act(() => setInputValue(limitSelect, "50"));
    expect(replace).toHaveBeenCalledWith(
      { query: expect.objectContaining({ limit: "50" }) },
      undefined,
      { scroll: false, shallow: true }
    );

    // Re-render with full 31 cards on page 1 (offset=0) to click Next, then page 2 (offset=25) to click Prev
    makeRouter({ offset: "0" });
    act(() => {
      root.render(
        <DndProvider backend={Backend as any} options={backendOpts}>
          <Collection
            classes={classes}
            classColors={classColors}
            heroClass=""
            offset={0}
            user="user-1"
          />
        </DndProvider>
      );
    });
    const nextBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Next"]')!;
    expect(nextBtn.disabled).toBe(false);
    act(() => nextBtn.click());

    const { replace: replacePage2 } = makeRouter({ offset: "25" });
    act(() => {
      root.render(
        <DndProvider backend={Backend as any} options={backendOpts}>
          <Collection
            classes={classes}
            classColors={classColors}
            heroClass=""
            offset={25}
            user="user-1"
          />
        </DndProvider>
      );
    });
    const prevBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Prev"]')!;
    expect(prevBtn.disabled).toBe(false);
    act(() => prevBtn.click());
    expect(replacePage2).toHaveBeenCalledWith(
      { query: { offset: "0" } },
      undefined,
      { scroll: false, shallow: true }
    );

    // Card types dropdown: toggle All types and individual checkbox
    const typesToggle = [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Card types"))!;
    act(() => typesToggle.click());
    const allTypesBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "All types")!;
    act(() => allTypesBtn.click());
    const checkboxes = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes.length).toBeGreaterThan(0);
    act(() => checkboxes[0].click());

    // Order By, Collectibility, Your cards, Reset
    const orderSelect = host.querySelector<HTMLSelectElement>('select[aria-label="Order By"]')!;
    act(() => setInputValue(orderSelect, "NAME_DESC"));
    const collectSelect = host.querySelector<HTMLSelectElement>('select[aria-label="Collectibility"]')!;
    act(() => setInputValue(collectSelect, "true"));
    const ownOnlyBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Your cards")!;
    act(() => ownOnlyBtn.click());

    // Loading state
    mockUseQuery.mockReturnValue({ data: undefined, loading: true, error: undefined, refetch: jest.fn() });
    act(() => {
      root.render(
        <DndProvider backend={Backend as any} options={backendOpts}>
          <Collection classes={classes} classColors={classColors} heroClass="" offset={0} />
        </DndProvider>
      );
    });
    expect(host.textContent).toContain("Loading cards…");

    // Empty match state + Clear filters button
    const { replace: replaceEmpty } = makeRouter({ search: "nonexistent-xyz" });
    mockUseQuery.mockReturnValue({ data: { catalogueCards: sampleCards }, loading: false, error: undefined, refetch: jest.fn() });
    act(() => {
      root.render(
        <DndProvider backend={Backend as any} options={backendOpts}>
          <Collection classes={classes} classColors={classColors} heroClass="" mainHeroClass="RED" offset={0} />
        </DndProvider>
      );
    });
    expect(host.textContent).toContain("No cards match.");
    const clearBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Clear filters")!;
    act(() => clearBtn.click());
    expect(replaceEmpty).toHaveBeenCalledWith(
      { query: { heroClass: "ALLOWED" } },
      undefined,
      { scroll: false, shallow: true }
    );
  });

  test("table view supports row addToDeck click, hero class filter button, and unauthenticated View link", () => {
    const { replace } = makeRouter({ view: "table" });
    const addToDeck = jest.fn();
    mockUseQuery.mockReturnValue({
      data: { catalogueCards: sampleCards },
      loading: false,
      error: undefined,
      refetch: jest.fn(),
    });

    act(() => {
      root.render(
        <DndProvider backend={Backend as any} options={backendOpts}>
          <Collection
            classes={classes}
            classColors={classColors}
            heroClass=""
            offset={0}
            addToDeck={addToDeck}
          />
        </DndProvider>
      );
    });

    // Unauthenticated user sees "View" link in table
    expect(host.textContent).toContain("View");

    // Clicking hero class button filters by class and does NOT trigger row addToDeck
    const pyroClassBtn = [...host.querySelectorAll<HTMLButtonElement>("tbody button")].find((b) => b.textContent === "Pyromancer")!;
    act(() => pyroClassBtn.click());
    expect(addToDeck).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith(
      { query: { view: "table", heroClass: "RED" } },
      undefined,
      { scroll: false, shallow: true }
    );

    // Clicking the table row calls addToDeck
    const firstRow = host.querySelector<HTMLTableRowElement>("tbody tr")!;
    act(() => firstRow.click());
    expect(addToDeck).toHaveBeenCalledTimes(1);
  });
});

describe("Deck editor and CollectionCard integration", () => {
  const cache = Object.fromEntries(sampleCards.map((c) => [c.id, c.cardScript as any]));

  test("edits deck name, saves valid diffs, and confirms delete", async () => {
    const updateMutate = jest.fn().mockResolvedValue({
      data: {
        updateDeck: {
          collection: {
            id: "deck-1",
            name: "Burn Rush",
            inventory: [{ cardId: "minion_ember_fox" }, { cardId: "minion_sky_archon" }],
          },
        },
      },
    });
    const deleteMutate = jest.fn().mockResolvedValue({ data: { deleteDeck: true } });
    mockUseMutation.mockImplementation(() => {
      const idx = mockUseMutation.mock.calls.length % 2;
      return idx === 1 ? [updateMutate, { loading: false }] : [deleteMutate, { loading: false }];
    });

    const refresh = jest.fn().mockResolvedValue(undefined);
    const navigate = jest.fn().mockResolvedValue(true);
    const cardActions = {
      set: jest.fn(),
      push: jest.fn(),
      removeAt: jest.fn(),
    } as any;

    act(() => {
      root.render(
        <DndProvider backend={HTML5Backend}>
          <CardCache.Provider value={cache}>
            <Deck
              deck={{
                id: "deck-1",
                name: "Starter Red",
                heroClass: "RED",
                inventory: [{ cardId: "minion_ember_fox" }],
              } as any}
              user="user-1"
              myDeck
              cardIds={["minion_ember_fox", "minion_sky_archon"]}
              realCards={["minion_ember_fox"]}
              classColors={classColors}
              cardActions={cardActions}
              refresh={refresh}
              navigate={navigate}
              duplicate={jest.fn()}
              busy={false}
            />
          </CardCache.Provider>
        </DndProvider>
      );
    });

    expect(host.textContent).toContain("2/30");
    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="Deck name"]')!;
    act(() => setInputValue(nameInput, "Burn Rush"));

    const saveBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Save")!;
    await act(async () => {
      saveBtn.click();
    });
    expect(updateMutate).toHaveBeenCalledWith({
      variables: {
        input: expect.objectContaining({
          deckId: "deck-1",
          setName: "Burn Rush",
          pushCardIds: ["minion_sky_archon"],
        }),
      },
    });
    expect(refresh).toHaveBeenCalledTimes(1);

    const deleteBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Delete")!;
    act(() => deleteBtn.click());
    const confirmDeleteBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Delete deck")!;
    await act(async () => {
      confirmDeleteBtn.click();
    });
    expect(deleteMutate).toHaveBeenCalledWith({ variables: { deckId: "deck-1" } });
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  test("handles Reset, Back confirmation when dirty, save mismatch/error, delete failure/cancel, DeckCard removal, missing cache cards, and read-only Hide/validation", async () => {
    const updateMutate = jest
      .fn()
      // 1. Mismatch response (inventory differs)
      .mockResolvedValueOnce({
        data: { updateDeck: { collection: { id: "deck-1", name: "Starter Red", inventory: [] } } },
      })
      // 2. Network rejection
      .mockRejectedValueOnce(new Error("Server error"));
    const deleteMutate = jest.fn().mockResolvedValueOnce({ data: { deleteDeck: false } });

    mockUseMutation.mockImplementation(() => {
      const idx = mockUseMutation.mock.calls.length % 2;
      return idx === 1 ? [updateMutate, { loading: false }] : [deleteMutate, { loading: false }];
    });

    const refresh = jest.fn().mockResolvedValue(undefined);
    const navigate = jest.fn().mockResolvedValue(true);
    const duplicate = jest.fn().mockResolvedValue(undefined);
    const cardActions = {
      set: jest.fn(),
      push: jest.fn(),
      removeAt: jest.fn(),
    } as any;

    const confirmSpy = jest.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);

    try {
      act(() => {
        root.render(
          <DndProvider backend={HTML5Backend}>
            <CardCache.Provider value={cache}>
              <Deck
                key="deck-1"
                deck={{
                  id: "deck-1",
                  name: "Starter Red",
                  heroClass: "RED",
                  inventory: [{ cardId: "minion_ember_fox" }],
                } as any}
                user="user-1"
                myDeck
                cardIds={["minion_ember_fox", "minion_sky_archon", "unknown_card_id"]}
                realCards={["minion_ember_fox"]}
                classColors={classColors}
                cardActions={cardActions}
                refresh={refresh}
                navigate={navigate}
                duplicate={duplicate}
                busy={false}
              />
            </CardCache.Provider>
          </DndProvider>
        );
      });

      // Duplicate is disabled while dirty
      const dupBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Duplicate") as HTMLButtonElement;
      expect(dupBtn.disabled).toBe(true);
      expect(dupBtn.title).toBe("Save your changes before duplicating");

      // Missing cache card renders raw ID + Remove button
      expect(host.textContent).toContain("unknown_card_id");
      const removeUnknownBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Remove")!;
      act(() => removeUnknownBtn.click());
      expect(cardActions.removeAt).toHaveBeenCalledWith(2);

      // Clicking a DeckCard row removes one copy
      const removeEmberBtn = host.querySelector<HTMLButtonElement>('button[title="Remove one Ember Fox"]')!;
      act(() => removeEmberBtn.click());
      expect(cardActions.removeAt).toHaveBeenCalledWith(0);

      // Back button when dirty: first confirm returns false (no navigate), second returns true (navigates)
      const backBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Back")!;
      act(() => backBtn.click());
      expect(navigate).not.toHaveBeenCalled();
      act(() => backBtn.click());
      expect(navigate).toHaveBeenCalledTimes(1);

      // Save mismatch shows alert
      const saveBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Save")!;
      await act(async () => {
        saveBtn.click();
      });
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("The saved deck differs from this edit");

      // Save network failure shows alert
      await act(async () => {
        saveBtn.click();
      });
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not verify your changes");

      // Reset restores realCards and clears message
      const resetBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Reset")!;
      act(() => resetBtn.click());
      expect(cardActions.set).toHaveBeenCalledWith(["minion_ember_fox"]);

      // Delete failure + cancel
      const deleteBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Delete")!;
      act(() => deleteBtn.click());
      const confirmDeleteBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Delete deck")!;
      await act(async () => {
        confirmDeleteBtn.click();
      });
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not remove the deck");

      const cancelDeleteBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!;
      act(() => cancelDeleteBtn.click());
      expect([...host.querySelectorAll("button")].find((b) => b.textContent === "Delete deck")).toBeUndefined();

      // Read-only (premade/shared) deck with validationReport errors and Hide button
      act(() => {
        root.render(
          <DndProvider backend={TouchBackend} options={{ enableMouseEvents: true }}>
            <CardCache.Provider value={cache}>
              <Deck
                key="deck-premade"
                deck={{
                  id: "deck-premade",
                  name: "Premade Mage",
                  heroClass: "BLUE",
                  inventory: [{ cardId: "spell_frost_bolt" }],
                  validationReport: { valid: false, errors: ["Deck must have 30 cards."] },
                } as any}
                user="user-1"
                myDeck={false}
                cardIds={["spell_frost_bolt"]}
                realCards={["spell_frost_bolt"]}
                classColors={classColors}
                cardActions={cardActions}
                refresh={refresh}
                navigate={navigate}
                duplicate={duplicate}
                busy={false}
              />
            </CardCache.Provider>
          </DndProvider>
        );
      });

      expect(host.textContent).toContain("Needs changes before play. Deck must have 30 cards.");
      const hideBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Hide")!;
      act(() => hideBtn.click());
      expect(host.textContent).toContain("from your list?");
      const dupReadOnlyBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Duplicate")!;
      act(() => dupReadOnlyBtn.click());
      expect(duplicate).toHaveBeenCalledTimes(1);
    } finally {
      confirmSpy.mockRestore();
    }
  });

  test("CollectionCard renders card face and Card Editor deep link", () => {
    const fox = sampleCards.find((c) => c.id === "minion_ember_fox")!;
    act(() => {
      root.render(<CollectionCard card={fox.cardScript as any} />);
    });
    expect(host.querySelector('[data-testid="card-face-minion_ember_fox"]')).toBeTruthy();
    const link = host.querySelector<HTMLAnchorElement>('a[href="/card-editor?card=minion_ember_fox"]');
    expect(link?.textContent).toBe("Open in Card Editor");
  });
});
