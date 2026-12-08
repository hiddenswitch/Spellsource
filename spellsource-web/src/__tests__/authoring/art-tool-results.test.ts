/** @jest-environment node */
import { inflateSync } from "node:zlib";
import { KubernetesAuthoringSandboxClient } from "../../server/authoring/k8s-sandbox-client";

const redPixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
const client = new KubernetesAuthoringSandboxClient({userSub: "qa", projectId: "palette"});

test("an inline palette edit returns a blue pixel and leaves the input red", async () => {
  jest.spyOn(client, "isKubernetesMode").mockReturnValue(false);
  const result = await client.callInPodArtMcpTool<{base64Png: string}>({
    toolName: "art_pixel_palettize", arguments: {base64_png: redPixel, palette: ["#0000ff"]},
  });
  function rgba(encoded: string) {
    const png = Buffer.from(encoded, "base64");
    const data = png.indexOf("IDAT");
    const size = png.readUInt32BE(data - 4);
    // Pillow emits one unfiltered row for this 1x1 RGBA fixture.
    return [...inflateSync(png.subarray(data + 4, data + 4 + size))];
  }
  expect(rgba(result.base64Png)).toEqual([0, 0, 0, 255, 255]);
  expect(rgba(redPixel)).toEqual([0, 255, 0, 0, 255]);
});

test("a path-based operation requires the project sandbox", async () => {
  jest.spyOn(client, "isKubernetesMode").mockReturnValue(false);
  await expect(client.callInPodArtMcpTool({
    toolName: "art_ase_inspect", arguments: {path: "drawing.aseprite"},
  })).rejects.toThrow(/project sandbox/);
});

test("a worker error is reported to the calling chat tool", async () => {
  const worker = new KubernetesAuthoringSandboxClient({userSub: "qa", projectId: "palette"});
  jest.spyOn(worker, "isKubernetesMode").mockReturnValue(true);
  jest.spyOn(worker as any, "getSandboxClientBearerToken").mockReturnValue("test");
  jest.spyOn(worker as any, "ensureSandboxReady").mockResolvedValue("worker");
  jest.spyOn(worker as any, "execInSandboxPod").mockResolvedValue(JSON.stringify({
    ok: false, error: "Invalid palette color",
  }));
  await expect(worker.callInPodArtMcpTool({
    toolName: "art_pixel_palettize", arguments: {base64_png: redPixel, palette: ["invalid"]},
  })).rejects.toThrow("Invalid palette color");
});
