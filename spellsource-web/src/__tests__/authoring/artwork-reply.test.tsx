import React, {act} from "react";
import {createRoot} from "react-dom/client";
import MultimediaCard from "../../components/authoring/AuthoringMultimediaCard";
import {createAuthoringAgentTools} from "../../server/authoring/tools";
import {submitArtPrompt} from "../../pages/api/art/generate";
import {userUploadStore} from "../../server/authoring/user-files";
import {storeContentAddressedArt} from "../../lib/s3-storage";
import {createHash} from "node:crypto";
import {uploadUrl} from "../../lib/authoring-uploads";

jest.mock("ai", () => ({tool: (definition: unknown) => definition}));
jest.mock("../../pages/api/art/generate", () => ({submitArtPrompt: jest.fn()}));
jest.mock("../../server/authoring/user-files", () => ({userUploadStore:jest.fn()}));
jest.mock("../../lib/s3-storage", () => ({storeContentAddressedArt:jest.fn()}));

test("generation retains private pixels, the submitted prompt and one unassigned image with a clickable preview and three actions", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAJUbE1MAAAAASUVORK5CYII=", "base64");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const owner = "b3779d7a-1782-485f-a225-3d512d1ecda9";
  const put = jest.fn(async (file:string) => ({name:hash + "-" + file}));
  (userUploadStore as jest.Mock).mockReturnValue({get:()=>({bytes}),put,close:jest.fn()});
  const finalPrompt = "A beetle. Use the first image as the style reference.";
  (submitArtPrompt as jest.Mock).mockImplementation(async (_args, _set, _style, write) => {
    const file = await write(bytes);
    return {jobId:"one", status:"COMPLETED", prompt:finalPrompt, urls:[file.artUrl], items:[{url:file.artUrl, sha256:hash}]};
  });
  const badges: Record<string, unknown> = {};
  const commitProjectPatch = jest.fn();
  const registerArtAsset = jest.fn();
  const tools = createAuthoringAgentTools({
    userSub:owner, accessToken:"signed", threadId:"thread",
    quotaManager:{acquireLease:async()=>({release:jest.fn()}),recordUsage:jest.fn()},
    gqlClient:{commitProjectPatch,registerArtAsset,appendArtSeries:async (_thread: string, [item]:any[])=>({allocated:[badges.A1={...item,badge:"A1"}],nextContext:{badges}})},
    getHeadState:async()=>({generationContext:{badges}}),onGenerationContextUpdated:jest.fn(),
    sandboxClient:{callInPodArtMcpTool:async()=>({enhancedPrompt:"A beetle."})},
  } as any);
  const output:any = await tools.generate_card_art_variations.execute!({brief:"a beetle",batchSize:1,view:"front-facing",backgroundSource:"border"},{} as any);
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
    expect([...container.querySelectorAll("button")].map(b=>b.getAttribute("aria-label"))).toEqual(["Open A1 in Besprited","Show prompt","Edit in Besprited","Download"]);
    expect(container.textContent).toBe("A1");
    await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="Show prompt"]')!.click());
    expect(container.querySelector("figcaption")?.textContent).toBe(finalPrompt);
    await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="Download"]')!.click());
    expect(global.fetch).toHaveBeenCalledWith(url);
    expect(createUrl).toHaveBeenCalledWith(blob);
    expect(clicked).toHaveBeenCalled();
    expect(put).toHaveBeenCalledTimes(1);
    expect(registerArtAsset).not.toHaveBeenCalled();
    const saved:any=await tools.save_generated_art.execute!({source:"A1",filename:"beetle.png"},{} as any);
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
