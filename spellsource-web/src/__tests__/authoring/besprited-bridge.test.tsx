/** @jest-environment node */
import { MessageChannel } from "node:worker_threads";
import { connectBespritedIframe } from "@hiddenswitch/besprited-mcp/browser";
import { connectEditorOperations } from "../../components/authoring/besprited-session";
import { editorActions, parseEditorAction } from "../../lib/besprited-operations";
import { editAsepriteInputSchema } from "../../server/authoring/core/tool-core";

describe("Spellsource Workshop shared Besprited integration", () => {
  test("editAsepriteInputSchema and besprited-operations support capture, paint, undo, redo, and save", () => {
    for (const [operation, opArguments, expected] of [
      ["besprited_capture", {}, { action: "capture" }],
      [
        "besprited_paint",
        { frame: 0, layer: 0, pixels: [{ x: 4, y: 5, rgba: [21, 215, 180, 255] }] },
        { action: "paint", frame: 0, layer: 0, pixels: [{ x: 4, y: 5, rgba: [21, 215, 180, 255] }] },
      ],
      ["besprited_undo", { steps: 2 }, { action: "undo", steps: 2 }],
      ["besprited_redo", {}, { action: "redo", steps: 1 }],
      ["besprited_save", {}, { action: "save" }],
    ] as const) {
      const parsed = editAsepriteInputSchema.parse({
        cardKey: "active",
        operation,
        opArguments,
      });
      const action = parseEditorAction({
        ...parsed.opArguments,
        action: parsed.operation.replace(/^besprited_/, ""),
      });
      expect(action).toEqual(expected);
      expect(editorActions.parse(action)).toEqual(expected);
    }
  });

  test("connectEditorOperations polls /api/authoring/besprited and drives connectBespritedIframe", async () => {
    const prevFetch = globalThis.fetch;
    const prevMC = (globalThis as unknown as { MessageChannel: unknown }).MessageChannel;
    (globalThis as unknown as { MessageChannel: unknown }).MessageChannel = MessageChannel;

    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
    const apiRequests: Array<Record<string, unknown>> = [];
    let dispatchedCommand = false;

    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
      apiRequests.push(body);
      if (body.kind === "open") {
        return new Response(JSON.stringify({ session: "sess-123" }), { status: 200 });
      }
      if (body.kind === "poll") {
        if (!dispatchedCommand) {
          dispatchedCommand = true;
          return new Response(
            JSON.stringify({ command: { id: "cmd-1", action: "capture" } }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ command: null }), { status: 200 });
      }
      if (body.kind === "reply") {
        return new Response(null, { status: 200 });
      }
      return new Response(null, { status: 204 });
    }) as typeof fetch;

    const fakeIframe = {
      contentWindow: {
        postMessage(
          _msg: unknown,
          _origin: string,
          transfer?: Array<{
            onmessage?: (ev: { data: Record<string, unknown> }) => void;
            postMessage: (msg: unknown) => void;
          }>
        ) {
          const port = transfer?.[0];
          if (!port) return;
          port.onmessage = ({ data }) => {
            if (data.type === "editor-operation") {
              port.postMessage({
                type: "operation-frame",
                id: data.id,
                bytes: fakePng.slice(0),
              });
            }
          };
          setTimeout(() => port.postMessage({ type: "ready" }), 5);
        },
      },
    } as unknown as HTMLIFrameElement;

    try {
      const conn = connectBespritedIframe(fakeIframe, {
        initial: new ArrayBuffer(16),
        origin: "https://spellsource.test",
      });
      await conn.waitUntilReady();
      const errors: string[] = [];
      const polling = connectEditorOperations(
        conn,
        { project: "00000000-0000-4000-8000-000000000001", asset: "a".repeat(64) },
        (e) => errors.push(e)
      );
      polling.saved(7);

      for (let i = 0; i < 40 && !apiRequests.some((r) => r.kind === "reply"); i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      polling.close();
      conn.close();

      expect(errors).toEqual([]);
      const replyReq = apiRequests.find((r) => r.kind === "reply") as
        | { id: string; reply: { png: string; revision: number } }
        | undefined;
      expect(replyReq?.id).toBe("cmd-1");
      expect(replyReq?.reply.revision).toBe(7);
      expect(replyReq?.reply.png).toBe(Buffer.from(fakePng).toString("base64"));
    } finally {
      globalThis.fetch = prevFetch;
      (globalThis as unknown as { MessageChannel: unknown }).MessageChannel = prevMC;
    }
  });
});
