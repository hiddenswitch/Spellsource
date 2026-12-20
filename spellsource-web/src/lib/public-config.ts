export const GA_MEASUREMENT_ID_PATTERN =
  /^(G-[A-Z0-9]{6,16}|GT-[A-Z0-9]{6,16}|AW-[0-9]{6,16})$/;

export function resolveWebsiteVersion(): string {
  return process.env.NEXT_PUBLIC_WEBSITE_VERSION || "0.0.0";
}

export const websiteVersion = resolveWebsiteVersion();

export const defaultPublicBaseUrl = "https://spellsource.com";

export function normalizeGaMeasurementId(raw?: string | null): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || !GA_MEASUREMENT_ID_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function resolvePublicGaMeasurementId(): string | null {
  return normalizeGaMeasurementId(process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID);
}

export const publicGaMeasurementId = resolvePublicGaMeasurementId() ?? "";

export function resolvePublicGraphqlHost(
  env?: Record<string, string | undefined>
): string {
  const configuredHost = env
    ? env.NEXT_PUBLIC_GRAPHQL_HOST
    : process.env.NEXT_PUBLIC_GRAPHQL_HOST;
  const nodeEnv = env ? env.NODE_ENV : process.env.NODE_ENV;
  const configuredPort = env
    ? env.NEXT_PUBLIC_GRAPHQL_PORT
    : process.env.NEXT_PUBLIC_GRAPHQL_PORT;
  return (
    configuredHost?.trim() ||
    (nodeEnv === "production"
      ? "https://graphql.spellsource.com"
      : `http://localhost:${configuredPort?.trim() || "5678"}`)
  );
}
