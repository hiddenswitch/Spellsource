import Script from "next/script";
import { useRouter } from "next/router";
import { useEffect, useState, type FunctionComponent } from "react";

export const GA_MEASUREMENT_ID_PATTERN =
  /^(G-[A-Z0-9]{6,16}|GT-[A-Z0-9]{6,16}|AW-[0-9]{6,16})$/;

export type SpellsourceEventParams = Record<
  string,
  string | number | boolean | null | undefined
>;

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    __spellsourceGaConfiguredId?: string;
    __SPELLSOURCE_PUBLIC_CONFIG__?: {
      gaMeasurementId?: string | null;
    };
  }
}

export function normalizeGaMeasurementId(
  raw?: string | null
): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || !GA_MEASUREMENT_ID_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function resolveInitialGaMeasurementId(
  propId?: string | null
): string | null {
  const fromProp = normalizeGaMeasurementId(propId);
  if (fromProp) {
    return fromProp;
  }

  const fromEnv = normalizeGaMeasurementId(
    process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID || process.env.GA_MEASUREMENT_ID
  );
  if (fromEnv) {
    return fromEnv;
  }

  if (typeof window !== "undefined") {
    const fromWindow = normalizeGaMeasurementId(
      window.__SPELLSOURCE_PUBLIC_CONFIG__?.gaMeasurementId
    );
    if (fromWindow) {
      return fromWindow;
    }
  }

  if (typeof document !== "undefined") {
    const meta = document.querySelector('meta[name="spellsource-ga-id"]');
    const fromMeta = normalizeGaMeasurementId(meta?.getAttribute("content"));
    if (fromMeta) {
      return fromMeta;
    }
  }

  return null;
}

function ensureGtagQueue(): (...args: unknown[]) => void {
  window.dataLayer = window.dataLayer || [];
  if (typeof window.gtag !== "function") {
    window.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer!.push(arguments);
    };
  }
  return window.gtag;
}

export function trackPageView(gaId: string, pagePath: string): void {
  const validId = normalizeGaMeasurementId(gaId);
  if (!validId || typeof window === "undefined") {
    return;
  }
  const gtag = ensureGtagQueue();
  gtag("config", validId, { page_path: pagePath });
}

export function trackSpellsourceEvent(
  eventName: string,
  params?: SpellsourceEventParams
): void {
  if (
    typeof window === "undefined" ||
    typeof window.gtag !== "function" ||
    !eventName.trim()
  ) {
    return;
  }
  const sanitized: Record<string, string | number | boolean | null> = {};
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        sanitized[key] = value;
      }
    }
  }
  window.gtag("event", eventName.trim(), sanitized);
}

export interface GoogleAnalyticsProps {
  measurementId?: string | null;
}

export const GoogleAnalytics: FunctionComponent<GoogleAnalyticsProps> = ({
  measurementId,
}) => {
  const router = useRouter();
  const [gaId, setGaId] = useState<string | null>(() =>
    resolveInitialGaMeasurementId(measurementId)
  );

  useEffect(() => {
    const resolved = resolveInitialGaMeasurementId(measurementId);
    if (resolved) {
      setGaId(resolved);
      return;
    }
    if (typeof fetch !== "function") {
      return;
    }

    let cancelled = false;
    fetch("/api/public-config", { credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { gaMeasurementId?: string | null } | null) => {
        if (cancelled || !data) {
          return;
        }
        const runtimeId = normalizeGaMeasurementId(data.gaMeasurementId);
        if (runtimeId) {
          setGaId(runtimeId);
        }
      })
      .catch(() => {
        // Non-fatal if offline or public-config unavailable
      });

    return () => {
      cancelled = true;
    };
  }, [measurementId]);

  useEffect(() => {
    if (!gaId || typeof window === "undefined") {
      return;
    }
    const gtag = ensureGtagQueue();
    if (window.__spellsourceGaConfiguredId !== gaId) {
      window.__spellsourceGaConfiguredId = gaId;
      gtag("js", new Date());
      gtag("config", gaId, { page_path: window.location.pathname });
    }
  }, [gaId]);

  useEffect(() => {
    if (!gaId || !router?.events) {
      return;
    }
    const handleRouteChange = (url: string) => {
      trackPageView(gaId, url);
    };
    router.events.on("routeChangeComplete", handleRouteChange);
    return () => {
      router.events.off("routeChangeComplete", handleRouteChange);
    };
  }, [gaId, router?.events]);

  if (!gaId) {
    return null;
  }

  const bootstrapSnippet = `
    window.dataLayer = window.dataLayer || [];
    function gtag(){window.dataLayer.push(arguments);}
    window.gtag = window.gtag || gtag;
    if (window.__spellsourceGaConfiguredId !== '${gaId}') {
      window.__spellsourceGaConfiguredId = '${gaId}';
      window.gtag('js', new Date());
      window.gtag('config', '${gaId}', { page_path: window.location.pathname });
    }
  `;

  return (
    <>
      <Script
        id="spellsource-ga-loader"
        src={`https://www.googletagmanager.com/gtag/js?id=${gaId}`}
        strategy="afterInteractive"
      />
      <Script id="spellsource-ga-init" strategy="afterInteractive">
        {bootstrapSnippet}
      </Script>
    </>
  );
};

export default GoogleAnalytics;
