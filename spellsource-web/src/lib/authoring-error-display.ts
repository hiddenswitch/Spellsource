export const UNITY_MEMORY_MESSAGE = "The game ran out of memory. Close other tabs and reload to try again.";
export const isUnityMemoryFailure = (text: string) =>
  /out of memory|cannot enlarge memory|\babort(?:ed)?\(\s*["']?OOM["']?\s*\)|^OOM$/i.test(text);

export const ART_OFFLINE_MESSAGE =
  "Workshop couldn't connect to the art service. Please try again shortly.";
export const SEARCH_OFFLINE_MESSAGE =
  "Workshop couldn't reach the Spellsource source index right now. Please try again shortly.";
export const SERVICE_OFFLINE_MESSAGE =
  "Workshop couldn't reach a required service right now. Please try again shortly.";

const ART_TOOL_HINT_RE =
  /\b(?:art-access|art-comfy|comfy|inspect_comfy|run_comfy_workflow|generate_card_art_variations|generate_card_set_art)\b|:8188\b/i;
const SOURCE_TOOL_HINT_RE =
  /\b(?:authoring-source|search_spellsource|read_spellsource_source|engine source)\b|:8080\b/i;
const NETWORK_FAILURE_RE =
  /\b(?:UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|ConnectTimeoutError|SocketError)\b|\bfetch failed\b|\bconnect timeout\b/i;

const MASTRA_TOOL_PREFIX_RE = /^\[Tool:[^\]]+\]\s*-\s*/i;
const ATTEMPTED_ADDRESS_RE = /\s*\(attempted address:[^)]*\)/gi;
const CLUSTER_URL_RE =
  /https?:\/\/[a-z0-9.-]+\.(?:svc(?:\.cluster\.local)?|cluster\.local|internal)(?::\d+)?(?:\/[^\s"'()]*)?/gi;
const CLUSTER_HOST_RE =
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:svc(?:\.cluster\.local)?|cluster\.local)(?::\d+)?\b/gi;
const PRIVATE_IP_RE =
  /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|127\.\d{1,3}\.\d{1,3}\.\d{1,3})(?::\d+)?\b/g;

function stripInternalAddresses(text: string): string {
  return text
    .replace(MASTRA_TOOL_PREFIX_RE, "")
    .replace(ATTEMPTED_ADDRESS_RE, "")
    .replace(CLUSTER_URL_RE, "internal service")
    .replace(CLUSTER_HOST_RE, "internal service")
    .replace(PRIVATE_IP_RE, "internal host")
    .replace(/\(\s*internal host\s*\)/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

interface ParsedErrorEnvelope {
  primaryMessage: string;
  combinedContext: string;
}

function inspectErrorPayload(raw: unknown, depth = 0): ParsedErrorEnvelope {
  if (depth > 5 || raw == null) {
    return { primaryMessage: "", combinedContext: "" };
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        return inspectErrorPayload(JSON.parse(trimmed), depth + 1);
      } catch {
        // Not valid JSON; sanitize as plain text below.
      }
    }
    return { primaryMessage: trimmed, combinedContext: trimmed };
  }
  if (raw instanceof Error) {
    const causeInfo = inspectErrorPayload((raw as Error & { cause?: unknown }).cause, depth + 1);
    const rawCode = (raw as Error & { code?: unknown }).code;
    const code = typeof rawCode === "string" ? rawCode : "";
    const combined = [raw.name, raw.message, code, causeInfo.combinedContext].filter(Boolean).join(" ");
    return { primaryMessage: raw.message || causeInfo.primaryMessage, combinedContext: combined };
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const details =
      obj.details && typeof obj.details === "object" ? (obj.details as Record<string, unknown>) : undefined;
    const causeInfo = inspectErrorPayload(obj.cause, depth + 1);
    const nestedError = inspectErrorPayload(obj.error, depth + 1);
    const candidates = [
      typeof details?.errorMessage === "string" ? details.errorMessage : "",
      typeof obj.message === "string" ? obj.message : "",
      nestedError.primaryMessage,
      causeInfo.primaryMessage,
    ]
      .map((s) => s.trim())
      .filter(Boolean);
    const primary =
      candidates.find((c) => c.toLowerCase() !== "fetch failed" && c.toLowerCase() !== "error") ??
      candidates[0] ??
      "";
    const combined = [
      typeof obj.id === "string" ? obj.id : "",
      typeof obj.code === "string" ? obj.code : "",
      typeof obj.name === "string" ? obj.name : "",
      ...candidates,
      causeInfo.combinedContext,
      nestedError.combinedContext,
    ]
      .filter(Boolean)
      .join(" ");
    return { primaryMessage: primary, combinedContext: combined };
  }
  const str = String(raw);
  return { primaryMessage: str, combinedContext: str };
}

function friendlyOfflineMessage(combined: string, toolName?: string): string | null {
  if (!NETWORK_FAILURE_RE.test(combined)) return null;
  const scope = `${toolName ?? ""} ${combined}`;
  if (ART_TOOL_HINT_RE.test(scope)) return ART_OFFLINE_MESSAGE;
  if (SOURCE_TOOL_HINT_RE.test(scope)) return SEARCH_OFFLINE_MESSAGE;
  return SERVICE_OFFLINE_MESSAGE;
}

/** Formats a tool error (live or historical serialized JSON) for concise UI display without internal hostnames. */
export function sanitizeWorkshopErrorText(raw: unknown, toolName?: string): string {
  const { primaryMessage, combinedContext } = inspectErrorPayload(raw);
  const offline = friendlyOfflineMessage(combinedContext, toolName);
  if (offline) return offline;
  if (/startAuthoringMatch/i.test(primaryMessage) &&
      /action index .*out of bounds|recorded choice|resume trace|replay did not reach|playable action boundary/i.test(primaryMessage))
    return "The saved moves could not be replayed. Ask the authoring assistant to restore the saved board directly.";
  if (isUnityMemoryFailure(primaryMessage))
    return UNITY_MEMORY_MESSAGE;
  if (/\babort\(|\bwebgl\.framework|\bwasm-function|\bRuntimeError:|\bWebAssembly\b/i.test(primaryMessage))
    return "The game stopped. Reload to restore your session.";
  if (/Exception while fetching data|GraphQL|\b\w*Exception\b|\b\w*Error:|\bat .+\.(?:js|ts|java):\d+|https?:\/\/|Internal Server Error|^null$/i.test(primaryMessage)) {
    if (/startAuthoringMatch/i.test(primaryMessage)) return "The game could not start. Please try again.";
    if (toolName === "match" || /authoringMatchState|authoringMatchActive/i.test(primaryMessage))
      return "The game connection was interrupted. Try reconnecting.";
    return "Workshop could not complete this request. Please try again.";
  }
  const cleaned = stripInternalAddresses(primaryMessage);
  const firstLine = cleaned
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine ? firstLine.slice(0, 240) : "The tool could not finish.";
}

/** Sanitizes an Error thrown by a Workshop tool before Mastra serializes it, preserving multi-line workflow diagnostics. */
export function sanitizeWorkshopToolError(error: unknown, toolName?: string): Error {
  if (
    error &&
    typeof error === "object" &&
    ((error as { name?: unknown }).name === "AbortError" ||
      (error instanceof DOMException && error.name === "AbortError"))
  ) {
    return error as Error;
  }
  const { primaryMessage, combinedContext } = inspectErrorPayload(error);
  const offline = friendlyOfflineMessage(combinedContext, toolName);
  if (offline) return new Error(offline);
  const cleanedLines = primaryMessage
    .split("\n")
    .map((line) => stripInternalAddresses(line))
    .filter(Boolean);
  const message = cleanedLines.length ? cleanedLines.join("\n") : "The tool could not finish.";
  const safe = new Error(message);
  if (error instanceof Error && error.name && error.name !== "TypeError") {
    safe.name = error.name;
  }
  return safe;
}

const PRE_ACCEPT_NETWORK_CODES = new Set(["UND_ERR_CONNECT_TIMEOUT", "ECONNREFUSED"]);
const TRANSIENT_READ_NETWORK_CODES = new Set([
  "UND_ERR_CONNECT_TIMEOUT",
  "ECONNREFUSED",
  "ECONNRESET",
  "UND_ERR_SOCKET",
  "ETIMEDOUT",
]);
const DNS_AND_HOST_NETWORK_CODES = new Set(["EHOSTUNREACH", "ENOTFOUND"]);

export function extractNetworkErrorCode(error: unknown): string | undefined {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  if (typeof cause?.code === "string") {
    return cause.code;
  }
  const topCode = (error as { code?: unknown } | null)?.code;
  return typeof topCode === "string" ? topCode : undefined;
}

export function isTransientNetworkError(
  error: unknown,
  options?: {
    callerSignal?: AbortSignal;
    preAcceptOnly?: boolean;
    includeDnsAndHostErrors?: boolean;
  }
): boolean {
  if (options?.callerSignal?.aborted) {
    return false;
  }
  const code = extractNetworkErrorCode(error);
  if (options?.preAcceptOnly) {
    return Boolean(code && PRE_ACCEPT_NETWORK_CODES.has(code));
  }
  if (code) {
    if (TRANSIENT_READ_NETWORK_CODES.has(code)) {
      return true;
    }
    if (options?.includeDnsAndHostErrors && DNS_AND_HOST_NETWORK_CODES.has(code)) {
      return true;
    }
  }
  const err = error as { name?: string; code?: number } | null;
  return err?.name === "TimeoutError" || err?.code === 23;
}
