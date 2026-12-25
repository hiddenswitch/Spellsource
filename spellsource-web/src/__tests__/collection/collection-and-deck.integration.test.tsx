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
  return ({ children, href, ...rest }: any) => (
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
