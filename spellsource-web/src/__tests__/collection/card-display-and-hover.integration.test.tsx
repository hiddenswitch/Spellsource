/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import CardDisplay, { CardDef, toRgbaString } from "../../components/collection/card-display";
import { useHoverCardDisplay } from "../../components/collection/hover-card-display";
import { DeckCardList, DeckCardRow, DeckListEntry, sortDeckEntries } from "../../components/collection/deck-card-list";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../lib/card-face/hand-card-image", () => ({
  HandCardImage: ({ card, draft, imageUrl }: any) => (
    <div
      data-testid="hand-card-image"
      data-card-id={card?.id}
      data-card-name={card?.name}
      data-draft={String(Boolean(draft))}
      data-image-url={imageUrl ?? ""}
    >
      {card?.name}
    </div>
  ),
  DeckPortrait: ({ card, draft }: any) => (
    <span data-testid="deck-portrait" data-card-id={card?.id} data-draft={String(Boolean(draft))} />
  ),
}));

const sampleMinion: CardDef = {
  id: "minion_ember_fox",
  name: "Ember Fox",
  baseManaCost: 2,
  baseAttack: 3,
  baseHp: 2,
  type: "MINION",
  heroClass: "RED",
  rarity: "COMMON",
  collectible: true,
  description: "Dash. Opener: Deal 1 damage.",
  attributes: { RUSH: true, TAUNT: true },
  battlecry: { spell: { class: "DamageSpell", value: 1 } },
} as any;

const sampleWeapon: CardDef = {
  id: "weapon_titan_blade",
  name: "Titan Blade",
  baseManaCost: 5,
  damage: 1200,
  durability: 3,
  type: "WEAPON",
  heroClass: "RED",
  rarity: "LEGENDARY",
  collectible: true,
  description: "Massive blade.",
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

describe("CardDisplay and toRgbaString", () => {
  test("forwards card props, draft, and imageUrl to HandCardImage", () => {
    act(() => {
      root.render(<CardDisplay {...sampleMinion} draft imageUrl="/static/custom.png" />);
    });

    const el = host.querySelector('[data-testid="hand-card-image"]')!;
    expect(el).toBeTruthy();
    expect(el.getAttribute("data-card-id")).toBe("minion_ember_fox");
    expect(el.getAttribute("data-card-name")).toBe("Ember Fox");
    expect(el.getAttribute("data-draft")).toBe("true");
    expect(el.getAttribute("data-image-url")).toBe("/static/custom.png");
  });

  test("re-exports toRgbaString for color formatting", () => {
    expect(toRgbaString({ r: 255, g: 128, b: 0, a: 1 })).toBe("rgba(255,128,0,1)");
    expect(toRgbaString(undefined)).toBeUndefined();
  });
});

describe("useHoverCardDisplay", () => {
  function HoverHarness({
    options,
    attachRef = true,
  }: {
    options?: { translateX?: string; translateY?: string };
    attachRef?: boolean;
  }) {
    const { setCard, HoverCardDisplay, ref } = useHoverCardDisplay(options);
    return (
      <div>
        <div ref={attachRef ? ref : undefined} data-testid="hover-zone">
          <button type="button" onClick={() => setCard(sampleMinion)}>
            Show
          </button>
          <button type="button" onClick={() => setCard(null)}>
            Hide
          </button>
        </div>
        <HoverCardDisplay />
      </div>
    );
  }

  test("tracks mousemove coordinates when ref is attached and applies default and custom transforms", () => {
    const rafSpy = jest.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    try {
      act(() => {
        root.render(<HoverHarness />);
      });

      // Hidden initially
      expect(host.querySelector('[data-testid="hand-card-image"]')).toBeNull();

      // Move pointer and reveal card
      const moveEvent = new MouseEvent("mousemove", { bubbles: true });
      Object.defineProperty(moveEvent, "pageX", { value: 240 });
      Object.defineProperty(moveEvent, "pageY", { value: 180 });
      act(() => {
        document.dispatchEvent(moveEvent);
      });

      const showBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Show")!;
      act(() => showBtn.click());

      const cardImg = host.querySelector('[data-testid="hand-card-image"]')!;
      expect(cardImg).toBeTruthy();
      const overlay = cardImg.parentElement as HTMLDivElement;
      expect(overlay.style.display).toBe("block");
      expect(overlay.style.left).toBe("240px");
      expect(overlay.style.top).toBe("180px");
      expect(overlay.style.transform).toBe("translateX(0%) translateY(10%)");

      // Hide card
      const hideBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Hide")!;
      act(() => hideBtn.click());
      expect(host.querySelector('[data-testid="hand-card-image"]')).toBeNull();

      // Re-render with custom translate options
      act(() => {
        root.render(<HoverHarness options={{ translateX: "-100%", translateY: "-50%" }} />);
      });
      const showBtn2 = [...host.querySelectorAll("button")].find((b) => b.textContent === "Show")!;
      act(() => showBtn2.click());
      const overlay2 = host.querySelector('[data-testid="hand-card-image"]')!.parentElement as HTMLDivElement;
      expect(overlay2.style.transform).toBe("translateX(-100%) translateY(-50%)");
    } finally {
      rafSpy.mockRestore();
    }
  });

  test("ignores mousemove when ref is not attached and cleans up listener on unmount", () => {
    const removeSpy = jest.spyOn(document, "removeEventListener");

    try {
      act(() => {
        root.render(<HoverHarness attachRef={false} />);
      });

      const moveEvent = new MouseEvent("mousemove", { bubbles: true });
      Object.defineProperty(moveEvent, "pageX", { value: 500 });
      Object.defineProperty(moveEvent, "pageY", { value: 400 });
      act(() => {
        document.dispatchEvent(moveEvent);
      });

      const showBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Show")!;
      act(() => showBtn.click());
      const overlay = host.querySelector('[data-testid="hand-card-image"]')!.parentElement as HTMLDivElement;
      // Position remains at initial 0px because ref.current was null
      expect(overlay.style.left).toBe("0px");
      expect(overlay.style.top).toBe("0px");

      act(() => root.unmount());
      expect(removeSpy).toHaveBeenCalledWith("mousemove", expect.any(Function));
      // Re-create root so afterEach unmount succeeds cleanly
      root = createRoot(host);
    } finally {
      removeSpy.mockRestore();
    }
  });
});

describe("DeckCardList, DeckCardRow, and sortDeckEntries", () => {
  test("sortDeckEntries orders by manaCost ascending (missing cost last) then name", () => {
    const entries: DeckListEntry[] = [
      { cardId: "c3", name: "Zephyr", count: 1 },
      { cardId: "c1", name: "Bramble", count: 2, manaCost: 2 },
      { cardId: "c2", name: "Ash", count: 1, manaCost: 2 },
      { cardId: "c0", name: "Spark", count: 2, manaCost: 0 },
    ];
    const sorted = [...entries].sort(sortDeckEntries);
    expect(sorted.map((e) => e.cardId)).toEqual(["c0", "c2", "c1", "c3"]);
  });

  test("renders gems, stat overflow, weapon durability, unknown mana cost, and hover/focus/Escape preview placement", () => {
    act(() => {
      root.render(
        <DeckCardList>
          <DeckCardRow
            entry={{
              cardId: sampleMinion.id,
              name: sampleMinion.name,
              count: 3,
              manaCost: sampleMinion.baseManaCost,
              card: sampleMinion as any,
            }}
            invalidCount
            invalidClass
            buttonProps={{ onClick: jest.fn(), title: "Remove one Ember Fox" }}
          />
          <DeckCardRow
            entry={{
              cardId: sampleWeapon.id,
              name: sampleWeapon.name,
              count: 1,
              card: sampleWeapon as any,
            }}
          />
        </DeckCardList>
      );
    });

    const items = host.querySelectorAll("li");
    expect(items).toHaveLength(2);

    // Minion row: effect gems, invalid markers, attack/health badges
    const minionLi = items[0];
    expect(minionLi.querySelector('img[alt="Opener"]')).toBeTruthy();
    expect(minionLi.querySelector('img[alt="Guard"]')).toBeTruthy();
    expect(minionLi.querySelector('img[alt="Dash"]')).toBeTruthy();
    expect(minionLi.querySelector('[aria-label="Attack 3"]')).toBeTruthy();
    expect(minionLi.querySelector('[aria-label="Health 2"]')).toBeTruthy();
    expect(minionLi.querySelector('[data-invalid="true"]')).toBeTruthy();

    // Hover above threshold (top > 330 -> placement="above")
    minionLi.getBoundingClientRect = () => ({ top: 400 } as DOMRect);
    act(() => {
      minionLi.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const abovePreview = minionLi.querySelector('[data-placement="above"]');
    expect(abovePreview).toBeTruthy();

    // Escape closes preview
    act(() => {
      minionLi.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(minionLi.querySelector('[data-placement]')).toBeNull();

    // Focus below threshold (top <= 330 -> placement="below") and mouseleave/blur clears
    const weaponLi = items[1];
    expect(weaponLi.querySelector('[aria-label="Unknown mana cost"]')?.textContent).toBe("–");
    expect(weaponLi.querySelector('[aria-label="Attack 1200"]')?.textContent).toBe("999+");
    expect(weaponLi.querySelector('[aria-label="Durability 3"]')).toBeTruthy();
    // Non-button interactive div has tabIndex=0
    const focusableRow = weaponLi.querySelector<HTMLDivElement>('div[tabindex="0"]')!;
    expect(focusableRow).toBeTruthy();

    weaponLi.getBoundingClientRect = () => ({ top: 120 } as DOMRect);
    act(() => {
      focusableRow.focus();
    });
    expect(weaponLi.querySelector('[data-placement="below"]')).toBeTruthy();

    act(() => {
      focusableRow.blur();
    });
    expect(weaponLi.querySelector('[data-placement]')).toBeNull();
  });
});
