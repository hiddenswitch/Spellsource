import {websiteVersion} from "./public-config";

export const updateNotice = "Website was updated - reload and retry";
export const retryKey = (threadId: string) => "workshop:retry-after-update:" + threadId;

export async function newerWebsite(signal: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch("/api/public-config?version=1", {cache:"no-store", signal});
    if (!res.ok) return false;
    const {version} = await res.json();
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) || websiteVersion === "0.0.0") return false;
    const current = websiteVersion.split(".").map(Number);
    for (const [i, part] of version.split(".").entries()) {
      if (+part !== current[i]) return +part > current[i];
    }
  } catch { /* A failed probe must leave the normal error and composer available. */ }
  return false;
}

// Store only the server's response ID. After a fresh history fetch the SDK
// can regenerate with the original message, including its saved attachments.
export function rememberRetry(threadId: string, messageId: string) {
  sessionStorage.setItem(retryKey(threadId), JSON.stringify({messageId, version: websiteVersion, at: Date.now()}));
}

export function takeRetry(threadId: string): string | undefined {
  try {
    const key = retryKey(threadId);
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    sessionStorage.removeItem(key);
    const pending = JSON.parse(raw);
    if (pending.version !== websiteVersion && typeof pending.messageId === "string" &&
        Date.now() - pending.at >= 0 && Date.now() - pending.at < 120_000) return pending.messageId;
  } catch { /* Storage can be disabled or malformed. */ }
}
