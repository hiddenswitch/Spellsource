import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { NextApiRequest, NextApiResponse } from "next";
import {
  GoogleAnalytics,
  normalizeGaMeasurementId,
  resolveInitialGaMeasurementId,
  trackPageView,
  trackSpellsourceEvent,
} from "../components/GoogleAnalytics";
import publicConfigHandler from "../pages/api/public-config";

type RouteListener = (url: string) => void;

const routeListeners = new Map<string, Set<RouteListener>>();

const mockRouter = {
  events: {
    on: jest.fn((event: string, cb: RouteListener) => {
      if (!routeListeners.has(event)) {
        routeListeners.set(event, new Set());
      }
      routeListeners.get(event)!.add(cb);
    }),
    off: jest.fn((event: string, cb: RouteListener) => {
      routeListeners.get(event)?.delete(cb);
    }),
  },
};

jest.mock("next/router", () => ({
  useRouter: () => mockRouter,
}));

jest.mock("next/script", () => ({
  __esModule: true,
  default: ({
    id,
    src,
    strategy,
    children,
  }: {
    id?: string;
    src?: string;
    strategy?: string;
    children?: React.ReactNode;
  }) => (
    <div
      data-testid={id ?? "next-script"}
      data-src={src ?? ""}
      data-strategy={strategy ?? ""}
    >
      {children}
    </div>
  ),
}));

// Enable React 19 act() environment flag in Jest jsdom
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

describe("GoogleAnalytics (GA4) runtime and build-time integration", () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;
    delete process.env.GA_MEASUREMENT_ID;
    delete process.env.BASE_URL;

    routeListeners.clear();
    mockRouter.events.on.mockClear();
    mockRouter.events.off.mockClear();

    delete window.dataLayer;
    delete window.gtag;
    delete window.__spellsourceGaConfiguredId;
    delete window.__SPELLSOURCE_PUBLIC_CONFIG__;
    document
      .querySelectorAll('meta[name="spellsource-ga-id"]')
      .forEach((el) => el.remove());

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    process.env = { ...originalEnv };
    globalThis.fetch = originalFetch;
  });

  test("normalizeGaMeasurementId accepts valid GA4 IDs and rejects invalid or unsafe strings", () => {
    expect(normalizeGaMeasurementId("G-HJ90S1GCTH")).toBe("G-HJ90S1GCTH");
    expect(normalizeGaMeasurementId("  G-95VT82YB7W  ")).toBe("G-95VT82YB7W");
    expect(normalizeGaMeasurementId("")).toBeNull();
    expect(normalizeGaMeasurementId(null)).toBeNull();
    expect(normalizeGaMeasurementId(undefined)).toBeNull();
    expect(normalizeGaMeasurementId("UA-12345-1")).toBeNull();
    expect(normalizeGaMeasurementId("G-123';alert(1)//")).toBeNull();
  });

  test("renders gtag loader with afterInteractive strategy, initializes dataLayer, and tracks route changes", async () => {
    process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID = "G-HJ90S1GCTH";
    const gtagSpy = jest.fn();
    window.gtag = gtagSpy;

    await act(async () => {
      root.render(<GoogleAnalytics />);
    });

    const loader = container.querySelector('[data-testid="spellsource-ga-loader"]');
    expect(loader).not.toBeNull();
    expect(loader?.getAttribute("data-src")).toBe(
      "https://www.googletagmanager.com/gtag/js?id=G-HJ90S1GCTH"
    );
    expect(loader?.getAttribute("data-strategy")).toBe("afterInteractive");

    expect(gtagSpy).toHaveBeenCalledWith("config", "G-HJ90S1GCTH", {
      page_path: window.location.pathname,
    });

    const listeners = routeListeners.get("routeChangeComplete");
    expect(listeners?.size).toBe(1);

    await act(async () => {
      listeners?.forEach((cb) => cb("/authoring/project-1"));
    });

    expect(gtagSpy).toHaveBeenCalledWith("config", "G-HJ90S1GCTH", {
      page_path: "/authoring/project-1",
    });

    await act(async () => {
      root.unmount();
    });
    expect(mockRouter.events.off).toHaveBeenCalledWith(
      "routeChangeComplete",
      expect.any(Function)
    );
  });

  test("resolves runtime GA4 Measurement ID from /api/public-config when build-time env is absent", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        gaMeasurementId: "G-HJ90S1GCTH",
        baseUrl: "https://spellsource.com",
      }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const gtagSpy = jest.fn();
    window.gtag = gtagSpy;

    await act(async () => {
      root.render(<GoogleAnalytics />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledWith("/api/public-config", {
      credentials: "same-origin",
    });
    const loader = container.querySelector('[data-testid="spellsource-ga-loader"]');
    expect(loader?.getAttribute("data-src")).toBe(
      "https://www.googletagmanager.com/gtag/js?id=G-HJ90S1GCTH"
    );
    expect(gtagSpy).toHaveBeenCalledWith("config", "G-HJ90S1GCTH", {
      page_path: window.location.pathname,
    });
  });

  test("resolves SSR meta tag injected by _document.tsx without needing network fetch", () => {
    const meta = document.createElement("meta");
    meta.setAttribute("name", "spellsource-ga-id");
    meta.setAttribute("content", "G-HJ90S1GCTH");
    document.head.appendChild(meta);

    expect(resolveInitialGaMeasurementId()).toBe("G-HJ90S1GCTH");
  });

  test("trackSpellsourceEvent and trackPageView forward sanitized events to gtag", () => {
    const gtagSpy = jest.fn();
    window.gtag = gtagSpy;

    trackPageView("G-HJ90S1GCTH", "/game");
    expect(gtagSpy).toHaveBeenCalledWith("config", "G-HJ90S1GCTH", {
      page_path: "/game",
    });

    trackSpellsourceEvent("game_session_phase", {
      phase: "live",
      ignoredUndefined: undefined,
      turn: 1,
    });
    expect(gtagSpy).toHaveBeenCalledWith("event", "game_session_phase", {
      phase: "live",
      turn: 1,
    });
  });

  test("/api/public-config exposes runtime GA_MEASUREMENT_ID and canonical spellsource.com baseUrl", () => {
    process.env.GA_MEASUREMENT_ID = "G-HJ90S1GCTH";
    const headers: Record<string, string> = {};
    let statusCode = 0;
    let body: unknown = null;

    const req = { method: "GET" } as NextApiRequest;
    const res = {
      setHeader: (k: string, v: string) => {
        headers[k] = v;
      },
      status: (code: number) => {
        statusCode = code;
        return res;
      },
      json: (payload: unknown) => {
        body = payload;
        return res;
      },
      end: () => res,
    } as unknown as NextApiResponse;

    publicConfigHandler(req, res);

    expect(statusCode).toBe(200);
    expect(headers["Cache-Control"]).toContain("max-age=60");
    expect(body).toEqual({
      gaMeasurementId: "G-HJ90S1GCTH",
      baseUrl: "https://spellsource.com",
    });
    req.query = {version: "1"};
    publicConfigHandler(req, res);
    expect(headers["Cache-Control"]).toContain("no-store");
    expect(body).toMatchObject({version:expect.stringMatching(/^\d+\.\d+\.\d+$/)});
  });
});
