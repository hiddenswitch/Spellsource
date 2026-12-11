import type { EditorCommand } from "../../lib/besprited-operations";
import type { ArtworkRef } from "./BespritedArtwork";

type Result = { error: string } | { png: string; revision?: number };

async function pngData(bytes: ArrayBuffer) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the editor capture."));
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(new Blob([bytes], { type: "image/png" }));
  });
}

/** Connect only the live same-origin editor. Historical tool replies never replay a brush stroke. */
export function connectEditorOperations(port: MessagePort, ref: ArtworkRef, onError: (message: string) => void) {
  const controller = new AbortController();
  let session: string | undefined;
  let active: string | undefined;
  let reply: Result | undefined;
  let revision: number | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const send = (body: unknown) =>
    fetch("/api/authoring/besprited", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  async function receive({ data }: MessageEvent) {
    if (!active || data?.id !== active) return;
    if (data.type === "operation-failed") reply = { error: String(data.message).slice(0, 500) };
    if (data.type === "operation-frame" && data.bytes instanceof ArrayBuffer) {
      try {
        reply = { png: await pngData(data.bytes), revision };
      } catch {
        reply = { error: "Could not read the editor capture." };
      }
    }
  }
  async function poll() {
    try {
      if (!session) {
        const response = await send({ kind: "open", ...ref });
        if (!response.ok) throw new Error("The live editor could not connect to this project.");
        session = (await response.json()).session;
      }
      if (active && reply) {
        const response = await send({ kind: "reply", session, project: ref.project, id: active, reply });
        if (!response.ok && response.status !== 409) throw new Error("Could not send the editor capture.");
        active = undefined;
        reply = undefined;
      }
      const response = await send({ kind: "poll", session, project: ref.project });
      if (response.status === 410) {
        session = undefined;
        return;
      }
      if (!response.ok) throw new Error("The live editor connection was interrupted.");
      const { command }: { command: EditorCommand | null } = await response.json();
      if (command && !active) {
        active = command.id;
        port.postMessage({ ...command, type: "editor-operation" });
      } else if (!command && active) {
        active = undefined;
        reply = undefined;
      }
    } catch (error) {
      if (!controller.signal.aborted && error instanceof Error) onError(error.message);
    } finally {
      if (!controller.signal.aborted) timer = setTimeout(poll, active ? 250 : 1200);
    }
  }
  function leave() {
    if (!session) return;
    void fetch("/api/authoring/besprited", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "close", project: ref.project, session }) }).catch(() => {});
    session = undefined;
  }
  window.addEventListener("pagehide", leave);
  port.addEventListener("message", receive);
  void poll();
  return {
    saved(value: number) {
      revision = value;
    },
    close() {
      controller.abort();
      clearTimeout(timer);
      port.removeEventListener("message", receive);
      window.removeEventListener("pagehide", leave);
      leave();
    },
  };
}
