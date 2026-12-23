// WebGL authenticates after upgrade so browser network errors cannot print a credential.
// Keep URL support for already shipped native and cached clients.
export function subscriptionToken(params: unknown, url?: string): string | undefined {
  if (params && typeof params === "object" && Object.prototype.hasOwnProperty.call(params, "Authorization")) {
    const value = (params as Record<string,unknown>).Authorization;
    return typeof value === "string" ? /^Bearer ([^\s]+)$/i.exec(value)?.[1] : undefined;
  }
  if (!url) return;
  const token = new URL(url, "http://localhost").searchParams.get("accessToken");
  return token && token !== "0" ? token : undefined;
}
