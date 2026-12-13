import { uploadedFile } from "./authoring-uploads";
import { resolveArtSeed } from "./art-prompt";
import { FieldButton } from "../components/blockly/field-button";
import { argsList, newBlock } from "./blockly-utils";
import Blockly, { BlockSvg, WorkspaceSvg } from "blockly";
import { ContextType } from "react";
import { BlocklyDataContext } from "../pages/card-editor";
import { isArray } from "lodash";

type BlockWithPrivate = Blockly.Block & {
  _interval?: number | ReturnType<typeof setInterval>;
  _request?: AbortController;
};

export type ImageDef = {
  id: string;
  name: string;
  src: string;
  height: number;
  width: number;
};

export const randomizeSeed = (p1: any) => {
  const field = p1 as FieldButton;
  const block = field.getSourceBlock()!;
  if (block.isInFlyout) return;

  block.setFieldValue(Math.round(Math.random() * 10000000), "seed");
};

export const generateArt = async (p1: any) => {
  const field = p1 as FieldButton;

  const block = field.getSourceBlock()! as BlockWithPrivate;
  if (block.isInFlyout) return;

  if (block._request) {
    block._request.abort();
    onRequestStop(block);
    return;
  }

  const request = new AbortController();
  block._request = request;
  block.setFieldValue("Stop", "button");
  block.setFieldValue(`Processing...`, "counter");

  let elapsed = 0;

  block._interval = setInterval(() => {
    elapsed++;
    block.setFieldValue(`Processing... ${elapsed}s`, "counter");
  }, 1000);
  let errorMessage = "";
  try {
    const reference = block.getInputTargetBlock("reference");
    const referenceInput = reference ? await resolveReferenceArt(reference, request.signal) : undefined;
    const promptText = (name: string) => block.getFieldValue(name) ?? block.getInputTargetBlock(name)?.toString() ?? "";
    const response = await fetch("/api/art/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        async: true,
        positiveText: promptText("positive_text"),
        negativeText: promptText("negative_text"),
        seed: resolveArtSeed(block.getFieldValue("seed")),
        batchSize: block.getFieldValue("batch_size"),
        ...referenceInput,
      }),
      signal: request.signal,
    });
    let result = await response.json();
    if (response.ok && result?.status === "QUEUED") {
      const statusUrl = result.statusUrl;
      while (result.status === "QUEUED") {
        await waitForArtPoll(request.signal);
        const status = await fetch(statusUrl, { signal: request.signal, cache: "no-store" });
        result = await status.json();
        if (!status.ok || result.status === "FAILED") throw new Error(result?.error || "Could not generate card art");
      }
      result = result.urls;
    }
    if (!response.ok || !isArray(result) || !result.length) {
      throw new Error(result?.error || "Could not generate card art");
    }
    if (block._request === request) await onGenerateArt(block, result, request);
  } catch (error) {
    if (!request.signal.aborted) errorMessage = error instanceof Error ? error.message : "Could not generate card art";
  } finally {
    if (block._request === request) {
      onRequestStop(block);
      if (errorMessage && !block.isDisposed()) block.setFieldValue(errorMessage, "counter");
    }
  }
};

function waitForArtPoll(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) throw new DOMException("Art request stopped", "AbortError");
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 2000);
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function resolveReferenceArt(reference: Blockly.Block, signal: AbortSignal) {
  const source = reference.getFieldValue("src") || Blockly.Blocks[reference.type].art?.src;
  if (!source) throw new Error("Choose an image from the art toolbox");
  const url = new URL(source, window.location.origin);
  if (url.origin !== window.location.origin) throw new Error("Choose an uploaded or catalogue image");
  const canonicalHash = url.pathname.match(/^\/(?:api\/)?art\/([a-f0-9]{64})\.png$/i)?.[1];
  if (canonicalHash) return {referenceArtHash: canonicalHash.toLowerCase()};
  if (!/^\/(?:static\/|api\/art\/)/.test(url.pathname)) throw new Error("Choose an uploaded or catalogue image");

  const image = await fetch(url, { signal });
  if (!image.ok) throw new Error("Could not open the reference image");
  const upload = await fetch("/api/art/upload?reference=1", {
    method: "POST", body: await image.blob(), signal,
  });
  const result = await upload.json();
  if (!upload.ok || !result.sha256) throw new Error(result?.error || "Could not store the reference image");
  return result.artUrl ? {privateReference: result.artUrl as string} : {referenceArtHash: result.sha256 as string};
}

const onRequestStop = (block: BlockWithPrivate) => {
  delete block._request;
  if (block._interval) {
    clearInterval(block._interval);
    delete block._interval;
  }

  if (!block.isDisposed()) {
    const baseArgs = Object.fromEntries(argsList(Blockly.Blocks[block.type].json).map((arg) => [arg.name, arg]));
    block.setFieldValue(baseArgs["counter"].text, "counter");
    block.setFieldValue(baseArgs["button"].text, "button");
  }
};

const onGenerateArt = async (block: BlockWithPrivate, urls: string[], request: AbortController) => {
  const workspace = block.workspace as WorkspaceSvg & {
    _data: ContextType<typeof BlocklyDataContext>;
  };
  const { saveGeneratedArt, refreshGeneratedArt } = workspace._data;
  const images = urls.map(url => {
    const hash = uploadedFile(url)?.name.slice(0,64) ?? url.match(/^\/art\/([a-f0-9]{64})\.png$/i)?.[1];
    if (!hash) throw new Error("The art service returned an image without a content hash");
    return { url, hash };
  });
  await Promise.all(images.map(({ url, hash }) => saveGeneratedArt!({ variables: { hash, urls: [url] } })));
  if (block._request === request && !block.isDisposed()) {
    for (const { url, hash } of images.reverse()) {
      const artGenerated = newBlock(workspace, "Art_Generated");
      (artGenerated as BlockSvg).initSvg();
      artGenerated.setFieldValue(url, "src");
      artGenerated.setFieldValue(hash, "hash");
      const artOutput = newBlock(workspace, "Art_Output");
      (artOutput as BlockSvg).initSvg();
      artOutput.getInput("art")!.connection!.connect(artGenerated.outputConnection!);
      const targetBlock = block.nextConnection!.targetBlock();
      if (targetBlock) {
        targetBlock.previousConnection!.connect(artOutput.nextConnection!);
      }
      block.nextConnection!.connect(artOutput.previousConnection!);
    }
    workspace.render();
  }
  await refreshGeneratedArt!();
};

export async function publishBlockArtwork(card: Blockly.Block) {
  // Follow inputs only. A statement following the selected card can belong to another draft.
  const inputs = card.inputList.flatMap(input=>input.connection?.targetBlock()?.getDescendants(false) ?? []);
  const assets = inputs.filter(block=>block.type==="Art_Generated").map(block=>({
    block,url:String(block.getFieldValue("src")),
  })).filter(({url})=>url.startsWith("/api/art/uploaded/") || uploadedFile(url));
  const published = await Promise.all(assets.map(async ({url})=>{
    const response = await fetch("/api/art/publish",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({url})});
    if (!response.ok) throw new Error("Unable to publish this card’s private artwork.");
    const {sha256,artUrl} = await response.json();
    if (!/^[a-f0-9]{64}$/.test(sha256) || artUrl!=="/art/"+sha256+".png") throw new Error("Invalid artwork receipt.");
    return {sha256,artUrl};
  }));
  if (assets.some(({block,url})=>block.isDisposed() || block.getFieldValue("src")!==url || block.getRootBlock()!==card))
    throw new Error("The artwork changed during publication. Check the card and try again.");
  assets.forEach(({block},i)=>{
    block.setFieldValue(published[i].artUrl,"src");
    block.setFieldValue(published[i].sha256,"hash");
  });
}
