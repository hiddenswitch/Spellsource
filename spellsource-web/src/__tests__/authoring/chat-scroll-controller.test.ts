/**
 * @jest-environment jsdom
 */
import {
  captureReaderAnchor,
  createWorkshopViewportScrollController,
  getWorkshopViewportScrollController,
  notifyWorkshopViewportWheel,
} from "../../lib/authoring-chat-scroll";
import { routeEmbeddedGestures } from "../../components/webgl/SpellsourceWebGLCanvas";

interface MockViewportEnv {
  viewport: HTMLDivElement;
  messages: HTMLDivElement[];
  setDimensions: (dims: {
    scrollHeight?: number;
    clientHeight?: number;
    viewportTop?: number;
  }) => void;
  setMessageRects: (rects: Array<{ id: string; top: number; height: number }>) => void;
  triggerResize: () => void;
  cleanup: () => void;
}

function createMockViewportEnv(): MockViewportEnv {
  let scrollHeight = 2400;
  let clientHeight = 600;
  let viewportTop = 40;
  const resizeCallbacks = new Set<ResizeObserverCallback>();
  const origResizeObserver = globalThis.ResizeObserver;

  class MockResizeObserver {
    private cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
      resizeCallbacks.add(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {
      resizeCallbacks.delete(this.cb);
    }
  }
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

  const viewport = document.createElement("div");
  viewport.setAttribute("data-workshop-viewport", "true");
  Object.defineProperty(viewport, "scrollHeight", {
    get: () => scrollHeight,
    configurable: true,
  });
  Object.defineProperty(viewport, "clientHeight", {
    get: () => clientHeight,
    configurable: true,
  });
  Object.defineProperty(viewport, "clientWidth", {
    get: () => 740,
    configurable: true,
  });
  Object.defineProperty(viewport, "clientLeft", {
    get: () => 0,
    configurable: true,
  });
  Object.defineProperty(viewport, "clientTop", {
    get: () => 0,
    configurable: true,
  });

  viewport.scrollTo = ((opts?: ScrollToOptions | number, y?: number) => {
    const nextTop = typeof opts === "number" ? (y ?? 0) : (opts?.top ?? viewport.scrollTop);
    const maxTop = Math.max(0, scrollHeight - clientHeight);
    viewport.scrollTop = Math.max(0, Math.min(maxTop, nextTop));
  }) as typeof viewport.scrollTo;

  viewport.scrollBy = ((opts?: ScrollToOptions | number, y?: number) => {
    const dy = typeof opts === "number" ? (y ?? 0) : (opts?.top ?? 0);
    viewport.scrollTo({ top: viewport.scrollTop + dy });
  }) as typeof viewport.scrollBy;

  viewport.getBoundingClientRect = () =>
    ({
      top: viewportTop,
      bottom: viewportTop + clientHeight,
      left: 0,
      right: 760,
      width: 760,
      height: clientHeight,
      x: 0,
      y: viewportTop,
      toJSON: () => ({}),
    }) as DOMRect;

  const messages: HTMLDivElement[] = [];
  const rectMap = new Map<string, { top: number; height: number }>();

  for (let i = 1; i <= 10; i++) {
    const id = `m-${i}`;
    const msg = document.createElement("div");
    msg.dataset.messageId = id;
    const baseTop = (i - 1) * 240;
    rectMap.set(id, { top: baseTop, height: 220 });
    msg.getBoundingClientRect = () => {
      const entry = rectMap.get(id) ?? { top: 0, height: 220 };
      const screenTop = viewportTop + entry.top - viewport.scrollTop;
      return {
        top: screenTop,
        bottom: screenTop + entry.height,
        left: 20,
        right: 720,
        width: 700,
        height: entry.height,
        x: 20,
        y: screenTop,
        toJSON: () => ({}),
      } as DOMRect;
    };
    viewport.appendChild(msg);
    messages.push(msg);
  }

  document.body.appendChild(viewport);

  return {
    viewport,
    messages,
    setDimensions: (dims) => {
      if (dims.scrollHeight !== undefined) scrollHeight = dims.scrollHeight;
      if (dims.clientHeight !== undefined) clientHeight = dims.clientHeight;
      if (dims.viewportTop !== undefined) viewportTop = dims.viewportTop;
    },
    setMessageRects: (rects) => {
      for (const r of rects) {
        rectMap.set(r.id, { top: r.top, height: r.height });
      }
    },
    triggerResize: () => {
      for (const cb of Array.from(resizeCallbacks)) {
        cb([], {} as ResizeObserver);
      }
    },
    cleanup: () => {
      getWorkshopViewportScrollController(viewport)?.detach();
      viewport.remove();
      globalThis.ResizeObserver = origResizeObserver;
    },
  };
}

describe("WorkshopViewportScrollController", () => {
  let env: MockViewportEnv;

  beforeEach(() => {
    env = createMockViewportEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  test("pins to bottom on mount and follows streaming growth until first upward wheel event, even across height shrinkage", () => {
    const ctrl = createWorkshopViewportScrollController(env.viewport);
    expect(ctrl.isFollowingBottom).toBe(true);
    expect(env.viewport.scrollTop).toBe(1800); // 2400 - 600

    // Streaming grows scrollHeight -> keeps following bottom
    env.setDimensions({ scrollHeight: 2650 });
    env.triggerResize();
    expect(env.viewport.scrollTop).toBe(2050);
    expect(ctrl.isFollowingBottom).toBe(true);

    // User rolls wheel upward by even a small tick BEFORE scrollTop has moved
    const wheelEvt = new WheelEvent("wheel", {
      deltaY: -18,
      bubbles: true,
      cancelable: true,
    });
    env.messages[9].dispatchEvent(wheelEvt);
    expect(ctrl.isFollowingBottom).toBe(false);

    // User scroll lands 35px above bottom WHILE a thinking block collapses (-40px height shrinkage!)
    env.viewport.scrollTop = 1975;
    env.setDimensions({ scrollHeight: 2610 });
    env.viewport.dispatchEvent(new Event("scroll"));
    env.triggerResize();

    expect(ctrl.isFollowingBottom).toBe(false);

    // Subsequent streaming growth (+400px) must NOT yank the reader back to bottom
    const anchorBeforeStream = env.messages[8].getBoundingClientRect().top;
    env.setDimensions({ scrollHeight: 3010 });
    env.triggerResize();
    expect(ctrl.isFollowingBottom).toBe(false);
    expect(env.messages[8].getBoundingClientRect().top).toBe(anchorBeforeStream);
    expect(env.viewport.scrollTop).toBeLessThan(2100);
  });

  test("scrolling upward over an embedded Unity canvas with routeEmbeddedGestures immediately unpins bottom-following", () => {
    const ctrl = createWorkshopViewportScrollController(env.viewport);
    const canvas = document.createElement("canvas");
    env.messages[9].appendChild(canvas);
    const detachUnityGestures = routeEmbeddedGestures(canvas);

    try {
      expect(ctrl.isFollowingBottom).toBe(true);

      // Even though routeEmbeddedGestures calls stopImmediatePropagation() on window capture,
      // notifyWorkshopViewportWheel unpins the Workshop scroll controller first.
      const wheelOnCanvas = new WheelEvent("wheel", {
        deltaY: -40,
        bubbles: true,
        cancelable: true,
      });
      canvas.dispatchEvent(wheelOnCanvas);

      expect(ctrl.isFollowingBottom).toBe(false);

      // Streaming growth afterwards does not snap back to bottom
      env.viewport.scrollTop = 1500;
      env.viewport.dispatchEvent(new Event("scroll"));
      env.setDimensions({ scrollHeight: 3200 });
      env.triggerResize();
      expect(env.viewport.scrollTop).toBe(1500);
    } finally {
      detachUnityGestures();
    }
  });

  test("preserves reader visual anchor position when older media/Unity blocks resize above the reader while streaming below", () => {
    const ctrl = createWorkshopViewportScrollController(env.viewport);

    // Scroll up to read message m-5 (document top = 960)
    ctrl.unpinFromBottom();
    env.viewport.scrollTop = 940;
    env.viewport.dispatchEvent(new Event("scroll"));

    expect(ctrl.isFollowingBottom).toBe(false);
    const m5VisualOffsetBefore =
      env.messages[4].getBoundingClientRect().top - env.viewport.getBoundingClientRect().top;
    expect(m5VisualOffsetBefore).toBe(20); // 960 - 940

    // Older message m-2 above the viewport loads a 280px artwork / Unity preview, pushing m-3..m-10 down by +280px,
    // WHILE message m-10 at the bottom simultaneously streams +150px of new text (+430px total scrollHeight).
    env.setMessageRects(
      Array.from({ length: 10 }, (_, idx) => {
        const i = idx + 1;
        if (i < 2) return { id: `m-${i}`, top: 0, height: 220 };
        if (i === 2) return { id: "m-2", top: 240, height: 500 }; // +280px
        return {
          id: `m-${i}`,
          top: (i - 1) * 240 + 280,
          height: i === 10 ? 370 : 220,
        };
      }),
    );
    env.setDimensions({ scrollHeight: 2830 });
    env.triggerResize();

    const m5VisualOffsetAfter =
      env.messages[4].getBoundingClientRect().top - env.viewport.getBoundingClientRect().top;
    expect(m5VisualOffsetAfter).toBe(m5VisualOffsetBefore);
    expect(env.viewport.scrollTop).toBe(940 + 280);
    expect(ctrl.isFollowingBottom).toBe(false);
  });

  test("preserves reader anchor across DOM node replacement for the same data-message-id", () => {
    const ctrl = createWorkshopViewportScrollController(env.viewport);
    ctrl.unpinFromBottom();
    env.viewport.scrollTop = 940;
    env.viewport.dispatchEvent(new Event("scroll"));
    expect(ctrl.readerAnchor?.messageId).toBe("m-5");

    // Replace m-5 DOM node (simulating SyncExternalHistoryMessages remount) AND shift content above by +120px
    const replacement = document.createElement("div");
    replacement.dataset.messageId = "m-5";
    replacement.getBoundingClientRect = () => {
      const screenTop = 40 + (960 + 120) - env.viewport.scrollTop;
      return {
        top: screenTop,
        bottom: screenTop + 220,
        left: 20,
        right: 720,
        width: 700,
        height: 220,
        x: 20,
        y: screenTop,
        toJSON: () => ({}),
      } as DOMRect;
    };
    env.viewport.replaceChild(replacement, env.messages[4]);
    env.setDimensions({ scrollHeight: 2520 });
    env.triggerResize();

    const visualOffset =
      replacement.getBoundingClientRect().top - env.viewport.getBoundingClientRect().top;
    expect(visualOffset).toBe(20);
    expect(env.viewport.scrollTop).toBe(1060);
  });

  test("respects touch drag, keyboard ArrowUp/PageUp/Home (including from document.body), and disclosure expansion", () => {
    const ctrl = createWorkshopViewportScrollController(env.viewport);
    expect(ctrl.isFollowingBottom).toBe(true);

    // 1. Touch drag downward (scrolling upward into history)
    const touchStart = new Event("touchstart", { bubbles: true, cancelable: true }) as TouchEvent;
    Object.defineProperty(touchStart, "touches", { value: [{ clientY: 300 }] });
    env.messages[9].dispatchEvent(touchStart);

    const touchMove = new Event("touchmove", { bubbles: true, cancelable: true }) as TouchEvent;
    Object.defineProperty(touchMove, "touches", { value: [{ clientY: 360 }] });
    env.messages[9].dispatchEvent(touchMove);
    expect(ctrl.isFollowingBottom).toBe(false);

    // Re-pin by scrolling downward back to bottom (clearing upward wheel window via downward wheel)
    env.messages[9].dispatchEvent(
      new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true }),
    );
    env.viewport.scrollTop = 1800;
    env.viewport.dispatchEvent(new Event("scroll"));
    expect(ctrl.isFollowingBottom).toBe(true);

    // 2. Keyboard PageUp while focus rests on document.body
    (document.activeElement as HTMLElement | null)?.blur?.();
    const keyEvt = new KeyboardEvent("keydown", {
      key: "PageUp",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(keyEvt);
    expect(ctrl.isFollowingBottom).toBe(false);
    expect(env.viewport.scrollTop).toBeLessThan(1800);

    // 3. Own send re-pins and scrolls back to bottom
    ctrl.scrollToBottom("instant", { ownSend: true });
    expect(ctrl.isFollowingBottom).toBe(true);
    expect(env.viewport.scrollTop).toBe(1800);

    // 4. Clicking a collapsed thinking/disclosure button inside a message pauses bottom-following
    const disclosureBtn = document.createElement("button");
    disclosureBtn.setAttribute("aria-expanded", "false");
    env.messages[9].appendChild(disclosureBtn);
    disclosureBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(ctrl.isFollowingBottom).toBe(false);
  });

  test("freezes auto-scroll when the user has an active non-collapsed text selection", () => {
    const ctrl = createWorkshopViewportScrollController(env.viewport);
    const textNode = document.createTextNode("Important card balance formula");
    env.messages[9].appendChild(textNode);

    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 9);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    try {
      env.setDimensions({ scrollHeight: 2900 });
      env.triggerResize();
      // Should NOT jump scrollTop while user is actively selecting text
      expect(env.viewport.scrollTop).toBe(1800);
    } finally {
      selection.removeAllRanges();
    }
  });

  test("captures inner visible block inside a tall message spanning above the viewport top", () => {
    // Make m-5 a giant 1400px tall message spanning from -500px above viewport to +900px below
    env.setMessageRects([
      { id: "m-5", top: 440, height: 1400 },
    ]);
    const p1 = document.createElement("p");
    const p2 = document.createElement("p");
    p1.getBoundingClientRect = () =>
      ({ top: -180, bottom: -20, left: 20, right: 700, width: 680, height: 160 } as DOMRect);
    p2.getBoundingClientRect = () =>
      ({ top: 75, bottom: 195, left: 20, right: 700, width: 680, height: 120 } as DOMRect);
    env.messages[4].append(p1, p2);

    env.viewport.scrollTop = 940;
    const anchor = captureReaderAnchor(env.viewport);
    expect(anchor?.element).toBe(p2);
    expect(anchor?.messageId).toBe("m-5");
    expect(anchor?.offsetTop).toBe(35); // 75 - viewportTop(40)

    // Verify notifyWorkshopViewportWheel no-ops safely on unrelated elements
    const strayDiv = document.createElement("div");
    document.body.appendChild(strayDiv);
    notifyWorkshopViewportWheel(new WheelEvent("wheel", { deltaY: -20 }));
    strayDiv.remove();
  });

  test("touch dragging anywhere on an embedded WebGL canvas cancels native scroll and keeps chat pinned while desktop wheel still scrolls", () => {
    const ctrl = createWorkshopViewportScrollController(env.viewport);
    const canvas = document.createElement("canvas");
    env.messages[9].appendChild(canvas);
    const detachUnityGestures = routeEmbeddedGestures(canvas);

    try {
      expect(canvas.style.touchAction).toBe("none");
      expect(ctrl.isFollowingBottom).toBe(true);

      const touchStart = new Event("touchstart", { bubbles: true, cancelable: true }) as TouchEvent;
      Object.defineProperty(touchStart, "touches", {
        value: [{ clientX: 200, clientY: 180 }],
      });
      canvas.dispatchEvent(touchStart);

      const touchMove = new Event("touchmove", { bubbles: true, cancelable: true }) as TouchEvent;
      Object.defineProperty(touchMove, "touches", {
        value: [{ clientX: 200, clientY: 340 }],
      });
      canvas.dispatchEvent(touchMove);

      // Native browser touch scrolling must be prevented anywhere on the WebGL canvas,
      // and touch-dragging inside Unity must never unpin the Workshop chat controller.
      expect(touchMove.defaultPrevented).toBe(true);
      expect(ctrl.isFollowingBottom).toBe(true);

      // Desktop mouse wheel over the same canvas still scrolls and unpins as in 0.10.151.
      canvas.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -48, bubbles: true, cancelable: true })
      );
      expect(ctrl.isFollowingBottom).toBe(false);
    } finally {
      detachUnityGestures();
      expect(canvas.style.touchAction || "").toBe("");
    }
  });
});
