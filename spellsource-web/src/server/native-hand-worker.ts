export async function requestHandPng(payload: string): Promise<Buffer> {
  const endpoint = process.env.HAND_CARD_RENDERER_URL || "http://spellsource-hand-renderer:8096";
  const response = await fetch(endpoint.replace(/\/$/, "") + "/render", { method: "POST", headers: { "content-type": "application/json" }, body: payload, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("The hand renderer is temporarily unavailable.");
  if (!response.headers.get("content-type")?.startsWith("image/png")) throw new Error("Invalid hand renderer response.");
  return Buffer.from(await response.arrayBuffer());
}
