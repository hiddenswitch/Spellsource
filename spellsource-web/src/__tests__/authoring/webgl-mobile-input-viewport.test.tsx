import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { SpellsourceWebGLCanvas } from "../../components/webgl/SpellsourceWebGLCanvas";

describe("SpellsourceWebGLCanvas web-input viewport & host coordination", () => {
  const previousFetch = global.fetch;
  const previousVisualViewport = window.visualViewport;

  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    delete document.documentElement.dataset.unityWebInputHost;
    global.fetch = jest.fn(() => new Promise(() => {})) as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = previousFetch;
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: previousVisualViewport,
    });
    delete document.documentElement.dataset.unityWebInputHost;
  });

  test("marks unityWebInputHost=embedded for embedded canvases and clears it for fullscreen canvases", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(<SpellsourceWebGLCanvas layout="embedded" />);
      });
      expect(document.documentElement.dataset.unityWebInputHost).toBe("embedded");

      await act(async () => {
        root.render(<SpellsourceWebGLCanvas layout="fullscreen" />);
      });
      expect(document.documentElement.dataset.unityWebInputHost).toBeUndefined();
    } finally {
      await act(async () => root.unmount());
    }
  });

  test("fullscreen canvas preserves fixed container height instead of squashing when Mobile Safari soft keyboard shrinks visualViewport.height", async () => {
    const listeners = new Map<string, Set<EventListener>>();
    const mockViewport = {
      width: 375,
      height: 667,
      offsetTop: 0,
      scale: 1,
      addEventListener: (type: string, cb: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(cb);
      },
      removeEventListener: (type: string, cb: EventListener) => {
        listeners.get(type)?.delete(cb);
      },
    };
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: mockViewport,
    });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 375 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 667 });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(<SpellsourceWebGLCanvas layout="fullscreen" />);
      });
      const canvas = container.querySelector("canvas")!;
      const frame = canvas.parentElement!;
      frame.getBoundingClientRect = () => ({
        x: 0, y: 0, left: 0, top: 0, right: 375, bottom: 667,
        width: 375, height: 667, toJSON: () => ({}),
      });

      // Simulate Mobile Safari soft keyboard opening: visualViewport.height shrinks from 667 to 360,
      // while the position:fixed fullscreen frame remains 375x667.
      mockViewport.height = 360;
      await act(async () => {
        for (const cb of listeners.get("resize") ?? []) {
          cb(new Event("resize"));
        }
      });

      expect(canvas.style.width).toBe("375px");
      expect(canvas.style.height).toBe("667px");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
