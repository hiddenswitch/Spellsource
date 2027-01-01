import React, {act} from "react";
import {createRoot} from "react-dom/client";
import MultimediaCard, {extractBatchableArtReplyItems} from "../../components/authoring/AuthoringMultimediaCard";
import {ArtworkResults} from "../../components/authoring/ArtworkReply";
import {SpellsourceToolCore} from "../../server/authoring/core/tool-core";
import {submitArtPrompt} from "../../pages/api/art/generate";
import {userUploadStore} from "../../server/authoring/user-files";
import {storeContentAddressedArt} from "../../lib/s3-storage";
import {createHash} from "node:crypto";
import {uploadUrl} from "../../lib/authoring-uploads";

jest.mock("ai", () => ({tool: (definition: unknown) => definition}));
jest.mock("../../pages/api/art/generate", () => ({submitArtPrompt: jest.fn()}));
jest.mock("../../server/authoring/user-files", () => ({userUploadStore:jest.fn()}));
jest.mock("../../lib/s3-storage", () => ({storeContentAddressedArt:jest.fn()}));

test("private Krea particles use the existing sprite zoom and edit action in both chat paths", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const sha256 = "f".repeat(64);
  const url = uploadUrl("b3779d7a-1782-485f-a225-3d512d1ecda9", sha256 + "-particle.png");
  const result = {kind: "data-comfyArt", items: [], urls: [url], particles: [
    {status: "empty"}, {status: "fit", pngUrl: url, sha256},
  ]};
  expect(extractBatchableArtReplyItems("run_comfy_workflow", {}, {structured: result}))
    .toMatchObject([{src: url, painted: false, sha256}]);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (output: Record<string, unknown>) => act(async () => root.render(
    <MultimediaCard toolName="run_comfy_workflow" toolCallId="particle" result={output}/>
  ));
  try {
    await render(result);
    expect(container.querySelector("img")?.getAttribute("src")).toBe(url);
    expect(container.querySelector('[aria-label="Edit in Besprited"]')).toBeTruthy();
    await render({...result, particles: undefined});
    expect(container.querySelector('[aria-label="Edit in Besprited"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

test("generation retains private pixels, the submitted prompt and one unassigned image with a clickable preview and three actions", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAJUbE1MAAAAASUVORK5CYII=", "base64");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const owner = "b3779d7a-1782-485f-a225-3d512d1ecda9";
  const put = jest.fn(async (file:string) => ({name:hash + "-" + file}));
  (userUploadStore as jest.Mock).mockReturnValue({get:()=>({bytes}),put,close:jest.fn()});
  const finalPrompt = "A beetle. Use the first image as the style reference.";
  (submitArtPrompt as jest.Mock).mockImplementation(async (_args, _set, write) => {
    const file = await write(bytes);
    return {jobId:"one", status:"COMPLETED", prompt:finalPrompt, urls:[file.artUrl], items:[{url:file.artUrl, sha256:hash}]};
  });
  const badges: Record<string, unknown> = {};
  const commitProjectPatch = jest.fn();
  const registerArtAsset = jest.fn();
  const core = new SpellsourceToolCore({
    userSub:owner, accessToken:"signed", threadId:"thread",
    quotaManager:{acquireLease:async()=>({release:jest.fn()}),recordUsage:jest.fn()},
    gqlClient:{commitProjectPatch,registerArtAsset,appendArtSeries:async (_thread: string, [item]:any[])=>({allocated:[badges.A1={...item,badge:"A1"}],nextContext:{badges}})},
    getHeadState:async()=>({generationContext:{badges}}),onGenerationContextUpdated:jest.fn(),
    sandboxClient:{callInPodArtMcpTool:async()=>({enhancedPrompt:"A beetle."})},
  } as any);
  const rawOut = await core.generateCardArtVariations({brief:"a beetle",batchSize:1,view:"front-facing",backgroundSource:"border"});
  const output:any = { summaryText: rawOut.summaryText, ...(rawOut.structured ?? {}), media: rawOut.media ?? [] };
  expect(put).toHaveBeenCalledTimes(1);
  expect(storeContentAddressedArt).not.toHaveBeenCalled();
  expect(commitProjectPatch).not.toHaveBeenCalled();
  expect(output.media[0].base64Data).toBe("");
  const url=uploadUrl(owner, hash + "-generated-art.png");
  const container=document.createElement("div");
  const root=createRoot(container);
  const originalFetch=global.fetch;
  const blob=new Blob([new Uint8Array(bytes)],{type:"image/png"});
  global.fetch=jest.fn(async()=>({ok:true,blob:async()=>blob})) as any;
  const createUrl=jest.fn(()=> "blob:download");
  const oldCreate=URL.createObjectURL;
  URL.createObjectURL=createUrl;
  const clicked=jest.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(()=>{});
  try {
    await act(async()=>root.render(<MultimediaCard toolName="generate_card_art_variations" toolCallId="original" result={output}/>));
    expect(container.querySelectorAll('img')).toHaveLength(1);
    expect(container.querySelector('[data-tool-call-id="original"] img')?.getAttribute("src")).toBe(url);
    expect([...container.querySelectorAll("button")].map(b=>b.getAttribute("aria-label"))).toEqual(["Inspect A1","Show prompt","Edit in Besprited","Download"]);
    // Clicking the image opens the zoomed-in modal inspector instead of Besprited
    await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="Inspect A1"]')!.click());
    expect(document.body.querySelector('[data-testid="artwork-zoom-modal"]')).toBeTruthy();
    await act(async()=>document.body.querySelector<HTMLButtonElement>('[aria-label="Close inspector"]')!.click());
    expect(document.body.querySelector('[data-testid="artwork-zoom-modal"]')).toBeNull();
    expect(container.textContent).toBe("A1");
    await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="Show prompt"]')!.click());
    expect(container.querySelector("figcaption")?.textContent).toBe(finalPrompt);
    await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="Download"]')!.click());
    expect(global.fetch).toHaveBeenCalledWith(url);
    expect(createUrl).toHaveBeenCalledWith(blob);
    expect(clicked).toHaveBeenCalled();
    expect(put).toHaveBeenCalledTimes(1);
    expect(registerArtAsset).not.toHaveBeenCalled();
    const savedRaw = await core.saveGeneratedArt({source:"A1",filename:"beetle.png"});
    const saved:any = { summaryText: savedRaw.summaryText, ...(savedRaw.structured ?? {}) };
    expect(saved.url).toBe(uploadUrl(owner,hash+"-beetle.png"));
    expect(put).toHaveBeenCalledTimes(2);
    expect(registerArtAsset).toHaveBeenCalledWith(expect.objectContaining({privateUploadName:hash+"-beetle.png"}));
    expect(commitProjectPatch).not.toHaveBeenCalled();
    expect(storeContentAddressedArt).not.toHaveBeenCalled();
  } finally {
    await act(async()=>root.unmount());
    clicked.mockRestore(); URL.createObjectURL=oldCreate; global.fetch=originalFetch;
  }
});

test("all pages use the same physical pixel scale for sprites, excluding paintings and individual view", async () => {
  const items = extractBatchableArtReplyItems("generate_card_art_variations", {}, {
    items: [24, 44, 68].map(width => ({badge: "A" + width, artUrl: "/" + width + ".png", width, height: width})),
  })!;
  items.push({src:"/painting.jpg", alt:"Painting", painted:true, width:1024, height:1024});
  const container = document.createElement("div");
  const root = createRoot(container);
  const ratio = window.devicePixelRatio;
  let cellWidth = 175.5;
  const rect = jest.spyOn(HTMLButtonElement.prototype,"getBoundingClientRect")
    .mockImplementation(() => ({width:cellWidth} as DOMRect));
  const scale = () => Number(container.querySelector<HTMLElement>("figure")!.parentElement!.style.getPropertyValue("--sprite-scale"));
  const click = (label: string) => act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
  try {
    window.devicePixelRatio = 2;
    await act(async () => root.render(<ArtworkResults items={items} pageSize={2}/>));
    // The largest sprite is on the next page. It must constrain the first two as well.
    expect(scale() * window.devicePixelRatio).toBe(5);
    await click("Next page");
    expect(scale() * window.devicePixelRatio).toBe(5);
    expect(container.querySelectorAll("img[data-grid-sprite]")).toHaveLength(1);
    cellWidth = 160;
    window.devicePixelRatio = 1.25;
    window.dispatchEvent(new Event("resize"));
    expect(scale() * window.devicePixelRatio).toBe(2);
    await click("Individual view");
    expect(container.querySelectorAll("figure")).toHaveLength(4);
    expect(container.querySelector("figure")!.parentElement!.style.getPropertyValue("--sprite-scale")).toBe("");
    await click("Grid view");
    expect(scale() * window.devicePixelRatio).toBe(2);
  } finally {
    window.devicePixelRatio = ratio;
    rect.mockRestore();
    await act(async () => root.unmount());
  }
});

test("late sprite dimensions constrain both axes and replacing an image releases its old limit", async () => {
  const rootNode = document.createElement("div");
  const root = createRoot(rootNode);
  const render = (src: string) => act(async () => root.render(<ArtworkResults
    items={[{src:"/small",width:24,height:24,alt:"Small"},{src,alt:"Tall"}]}/>));
  const rect = jest.spyOn(HTMLButtonElement.prototype,"getBoundingClientRect")
    .mockReturnValue({width:176} as DOMRect);
  try {
    await render("/tall");
    const img = rootNode.querySelector<HTMLImageElement>('img[alt="Tall"]')!;
    const grid = img.closest("figure")!.parentElement!;
    const scale = () => Number(grid.style.getPropertyValue("--sprite-scale"));
    expect(scale()).toBe(4);
    grid.querySelector("img")!.style.maxHeight = "240px";
    Object.defineProperties(img, {naturalWidth:{value:26},naturalHeight:{value:100}});
    await act(async () => img.dispatchEvent(new Event("load")));
    expect(scale()).toBe(2);
    await render("/replacement");
    expect(scale()).toBe(4);
  } finally {
    rect.mockRestore();
    await act(async () => root.unmount());
  }
});

test("paged artwork grid keeps stable height on partial last page and uses icon buttons for paging", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const items = Array.from({ length: 12 }, (_, i) => ({
    key: `item-${i}`,
    src: `/art/${String(i).padStart(64, "a")}.png`,
    alt: `Sprite ${i + 1}`,
    title: `A${i + 1}`,
  }));
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const rectSpy = jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const isFull = this.querySelectorAll("figure").length === 8;
    return {
      width: 640,
      height: isFull ? 420 : 210,
      top: 0, left: 0, right: 640, bottom: isFull ? 420 : 210, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect;
  });
  try {
    await act(async () => root.render(<ArtworkResults items={items} />));
    const prevBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Previous page"]')!;
    const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!;
    expect(prevBtn.querySelector("svg")).toBeTruthy();
    expect(nextBtn.querySelector("svg")).toBeTruthy();
    expect(prevBtn.disabled).toBe(true);
    expect(container.querySelectorAll("figure")).toHaveLength(8);
    expect(container.querySelectorAll('[data-testid="artwork-grid-placeholder"]')).toHaveLength(0);

    await act(async () => nextBtn.click());
    expect(container.querySelectorAll("figure")).toHaveLength(4);
    expect(container.querySelectorAll('[data-testid="artwork-grid-placeholder"]')).toHaveLength(4);
    const grid = container.querySelector<HTMLDivElement>('div[style*="min-height"]')!;
    expect(grid).toBeTruthy();
    expect(grid.style.minHeight).toBe("420px");
  } finally {
    await act(async () => root.unmount());
    rectSpy.mockRestore();
    container.remove();
  }
});

test("clicking Edit in Besprited replaces the image in place with fullscreen toggle and close restores it", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const projectId = "11111111-2222-3333-4444-555555555555";
  const prevPath = window.location.pathname;
  window.history.pushState({}, "", `/authoring/${projectId}`);
  const prevIsolated = Object.getOwnPropertyDescriptor(window, "crossOriginIsolated");
  Object.defineProperty(window, "crossOriginIsolated", { value: true, configurable: true });
  const originalFetch = global.fetch;
  const aseBytes = new Uint8Array(128);
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/authoring/layered-art")) {
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => aseBytes.buffer,
      } as any;
    }
    return { ok: true, status: 200, blob: async () => new Blob([aseBytes]) } as any;
  }) as any;

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ArtworkResults
          items={[
            {
              key: "art-1",
              src: `/art/${"b".repeat(64)}.png`,
              alt: "Beetle Knight",
              title: "A1",
              sha256: "b".repeat(64),
            },
          ]}
        />
      )
    );
    expect(container.querySelector("img")).toBeTruthy();
    expect(container.querySelector('[data-testid="besprited-inline-editor"]')).toBeNull();

    // Click Edit in Besprited -> replaces image in place with BespritedFrame
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Edit in Besprited"]')!.click();
    });
    const figure = container.querySelector("figure")!;
    expect(figure.getAttribute("data-editing")).toBe("true");
    expect(container.querySelector("img")).toBeNull();
    const editor = container.querySelector('[data-testid="besprited-inline-editor"]')!;
    expect(editor).toBeTruthy();
    expect(editor.getAttribute("data-fullscreen")).toBe("false");
    const iframeBefore = editor.querySelector("iframe");
    expect(iframeBefore?.getAttribute("src")).toBe("/static/besprited/besprited.html");

    // Toggle full screen -> expands without remounting/reloading the Besprited iframe
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="besprited-inline-fullscreen-btn"]')!.click();
    });
    const fsEditor = container.querySelector('[data-testid="besprited-inline-editor"]')!;
    expect(fsEditor).toBeTruthy();
    expect(fsEditor.getAttribute("data-fullscreen")).toBe("true");
    expect(fsEditor.querySelector("iframe")).toBe(iframeBefore);

    // Close editor -> restores image in place
    await act(async () => {
      fsEditor.querySelector<HTMLButtonElement>('[data-testid="besprited-inline-close-btn"]')!.click();
    });
    expect(container.querySelector('[data-testid="besprited-inline-editor"]')).toBeNull();
    expect(container.querySelector("figure")!.getAttribute("data-editing")).toBeNull();
    expect(container.querySelector("img")).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    global.fetch = originalFetch;
    if (prevIsolated) Object.defineProperty(window, "crossOriginIsolated", prevIsolated);
    else delete (window as any).crossOriginIsolated;
    window.history.pushState({}, "", prevPath);
    container.remove();
  }
});
