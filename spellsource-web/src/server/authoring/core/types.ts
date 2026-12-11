export interface SpellsourceMediaAttachment {
  kind:
    | "card_render"
    | "pixel_art"
    | "aseprite_sheet"
    | "editor_capture"
    | "qr_code"
    | "board_diagram"
    | "vfx_preview";
  label: string;
  mimeType: "image/png" | "application/json";
  /** Raw base64 (no `data:` prefix) -> MCP `{ type: "image", data, mimeType: "image/png" }` */
  base64Data: string;
  url?: string;
  width?: number;
  height?: number;
  metadata?: Record<string, unknown>;
}

export interface SpellsourceResourceAttachment {
  /** e.g. `spellsource://projects/<projectId>/cards/<cardKey>.json` */
  uri: string;
  mimeType: "application/json" | "text/x-groovy" | "text/x-java" | "text/typescript";
  text: string;
}

export interface UnityBridgeCommandPayload {
  /** MUST use `"action"` (NOT `"command"`) matching Unity C# `AuthoringGameBridge.cs`! */
  action: string;
  [key: string]: unknown;
}

export interface SpellsourceToolOutput<TStructured = Record<string, unknown>> {
  summaryText: string;
  structured: TStructured;
  media?: SpellsourceMediaAttachment[];
  resources?: SpellsourceResourceAttachment[];
  webglCommands?: UnityBridgeCommandPayload[];
}

/**
 * Recursively sorts all plain-object keys alphabetically while preserving array order.
 * Guarantees 100% deterministic JSON serialization for OpenAI / vLLM prefix-cache byte identity.
 */
export function canonicalizeJsonValue<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item)) as unknown as T;
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const prop = record[key];
    if (prop !== undefined) {
      sorted[key] = canonicalizeJsonValue(prop);
    }
  }
  return sorted as T;
}

export function canonicalJsonStringify(value: unknown, space?: number): string {
  return JSON.stringify(canonicalizeJsonValue(value), null, space);
}
