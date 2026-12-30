import React, {act} from "react";
import {createRoot, type Root} from "react-dom/client";
import {StudyPresentation} from "../../components/authoring/StudyPresentation";
import ConversationMarkdown from "../../components/authoring/ConversationMarkdown";
import {closeSequence, decodeStudy, filmstripLayout, frameAt, studyScale} from "../../components/authoring/study-playback";
import {messageArtifacts} from "../../lib/authoring-artifacts";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(...texts: string[]) {
  const parts = texts.map((text, index) => ({key: String(index), text}));
  await act(async () => root.render(<>{parts.map(part =>
    <ConversationMarkdown key={part.key} text={part.text} parts={parts} partKey={part.key}/>)}</>));
}

const study = '[data-testid="study-presentation"]';
const url = "/api/authoring/uploads?artifact=thorn%2Feffect-preview.webp";
const clip = {name: "effect-preview.webp", label: "Cast", src: url};

test("one presentation per reply across tool-separated text, with the cast first and files kept private", async () => {
  await render(
    "The **thorn** hooks left.\n\n![Cels](/workspace/artifacts/thorn/cels.png)",
    "- [Editable study](/workspace/artifacts/thorn/study.zip)\n- [Filmstrip](sandbox:/workspace/artifacts/thorn/effect-filmstrip.png)\n- [Cast](" + url + ")",
    "[Watch the cast](/workspace/artifacts/thorn/effect-preview.webp) · [Cels](/workspace/artifacts/thorn/cels.png)\n\nTwo sparks."
  );
  expect(host.querySelectorAll(study)).toHaveLength(1);
  expect(host.firstElementChild?.querySelector("strong")?.textContent).toBe("thorn");
  expect(host.lastElementChild?.textContent?.trim()).toBe("Two sparks.");
  expect(host.querySelector(".conversation-markdown a, .conversation-markdown img, ul")).toBeNull();
  expect(host.querySelector("img")?.getAttribute("src")).toBe(url);
  const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[aria-label="Preview files"] button'));
  expect(tabs.map(t => t.textContent)).toEqual(["Animation", "Cels", "Filmstrip"]);
  expect(host.querySelector('[download="study.zip"]')?.getAttribute("href")).toBe("/api/authoring/uploads?artifact=thorn%2Fstudy.zip");
  await act(async () => tabs[1].click());
  expect(host.querySelector("img")?.getAttribute("src")).toContain("thorn%2Fcels.png");
  expect(host.querySelector('[download="cels.png"]')).toBeTruthy();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Enlarge preview"]')!.click());
  const inspector = document.querySelector('[data-testid="artwork-zoom-modal"]')!;
  expect(inspector.querySelector('[aria-label="Zoom scale"]')).toBeTruthy();
  expect(inspector.querySelector("img")?.getAttribute("src")).toContain("thorn%2Fcels.png");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape"})); });
  expect(document.querySelector('[data-testid="artwork-zoom-modal"]')).toBeNull();
});

test("no viewer for code, traversal, arbitrary sites, active content or a lone archive", async () => {
  await render(
    "`[cast](/workspace/artifacts/cast.gif)`\n\n[external](https://example.org/workspace/artifacts/test.gif)\n\n" +
    "[bad](/api/authoring/uploads?artifact=..%2Fbad.png) [svg](/workspace/artifacts/image.svg) [page](/workspace/artifacts/review.html)",
    "[Source](/workspace/artifacts/study.zip)"
  );
  expect(host.querySelector(study)).toBeNull();
  expect(host.querySelector("code")?.textContent).toContain("[cast]");
  expect(host.querySelector("a")?.getAttribute("href")).toMatch(/^https:\/\/example.org/);
  expect(host.querySelector("img")).toBeNull();
});

test("mixed captions remain readable and the original downloads in place", async () => {
  await render("[Native strip](/workspace/artifacts/frost-strip.png) — three cels. [Documentation](https://example.com)");
  expect(host.textContent).toContain("three cels.");
  const a = host.querySelector<HTMLAnchorElement>(".conversation-markdown a")!;
  a.addEventListener("click", e => e.preventDefault());
  a.click();
  expect(a.download).toBe("frost-strip.png");
  expect(host.querySelector(".conversation-markdown a:last-child")?.hasAttribute("download")).toBe(false);
});

test("encoded timing, whole physical pixels and labeled, intact Unity panels", () => {
  const ends = [17, 50, 67, 166];
  expect([0, 17, 48, 50, 155, 166, 183].map(ms => frameAt(ends, ms))).toEqual([0, 1, 1, 2, 3, 0, 1]);
  expect(studyScale(256, 192, 734, 420, 1)).toBe(2);
  expect(studyScale(256, 192, 352, 420, 2)).toBe(2);
  expect(studyScale(256, 192, 700, 600, 1.25)).toBe(3);
  expect(studyScale(8, 8, 352, 420, 2)).toBe(48);
  const sheet = {...clip, name: "effect-filmstrip.png"};
  expect(filmstripLayout(sheet, 1024, 624, 734)).toMatchObject({columns: 2, count: 12, width: 512, height: 1248});
  expect(filmstripLayout(sheet, 1024, 624, 350)?.columns).toBe(1);
  expect(filmstripLayout(sheet, 862, 150, 350)).toBeUndefined();
  expect(filmstripLayout(clip, 1024, 624, 350)).toBeUndefined();
});

test("decodes actual frame durations, releases images and limits preloading", async () => {
  const saved = {fetch: globalThis.fetch, ImageDecoder: globalThis.ImageDecoder};
  const close = jest.fn(), closeDecoder = jest.fn();
  let frameCount = 3;
  class FakeDecoder {
    static isTypeSupported = async () => true;
    tracks = {ready: Promise.resolve(), selectedTrack: {frameCount}};
    decode = async ({frameIndex}: {frameIndex: number}) => ({image: {
      displayWidth: 256, displayHeight: 192, duration: [17000, 33000, 166000][frameIndex], close
    }});
    close = closeDecoder;
  }
  try {
    Object.assign(globalThis, {ImageDecoder: FakeDecoder, fetch: jest.fn().mockResolvedValue({
      ok: true, blob: async () => ({type: "image/webp", arrayBuffer: async () => new ArrayBuffer(1)})
    })});
    const {signal} = new AbortController();
    const frames = (await decodeStudy(clip, signal))!;
    expect(frames.ends).toEqual([17, 50, 216]);
    closeSequence(frames);
    expect(close).toHaveBeenCalledTimes(3);
    frameCount = 400;
    expect(await decodeStudy(clip, signal)).toBeNull();
    expect(closeDecoder).toHaveBeenCalledTimes(2);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test("the Effect artifact is backed by a hierarchy and can be recognized by its private preview", () => {
  const items = messageArtifacts({projectId: "p", threadId: "t", partsJson: [
    {type: "tool-result", toolCallId: "preview", output: {vfxPreview: {animatedUrl: url}}},
    {type: "tool-result", toolCallId: "saved", output: {cardKey: "spark", particleHierarchySpec: {root: {name: "spark"}},
      vfxPreview: {animatedUrl: url, filmstripUrl: "/api/authoring/uploads?artifact=strip.png"}}}
  ]});
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({kind: "Effect", cardKey: "spark", thumbnail: url, toolCallId: "saved"});
});

test("the proposed card shares the cast viewer and mounts its hand renderer only on demand", async () => {
  const mountCard = jest.fn();
  function Card() { mountCard(); return <strong>Mint Thorn</strong>; }
  await act(async () => root.render(<StudyPresentation files={[clip]} title="Mint Thorn" card={<Card/>}/>));
  expect(mountCard).not.toHaveBeenCalled();
  const tab = (name: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === name)!;
  await act(async () => tab("Card").click());
  expect(mountCard).toHaveBeenCalled();
  expect(host.querySelectorAll(study)).toHaveLength(1);
  expect(host.querySelector("img")).toBeNull();
  await act(async () => tab("Animation").click());
  expect(host.querySelector("img")?.getAttribute("src")).toBe(url);
});

test("chat captions travel with the selected file and download instructions never replace its title", async () => {
  await render("## Mint Thorn\n\n![Mint Thorn in flight](/workspace/artifacts/flight.webp)\n\n" +
    "[Open the animated WebP directly](/workspace/artifacts/flight.webp)\n\n" +
    "**Unity filmstrip**\n\n![Launch and impact](/workspace/artifacts/filmstrip.png)\n\n" +
    "**Compact cels · 4× zoom**  \n![Three poses](/workspace/artifacts/cels.png)\n\n**Keep this private.**");
  expect(host.querySelector("h2")?.textContent).toBe("Mint Thorn");
  expect(host.querySelector('[aria-label="Inspect Mint Thorn in flight"]')).toBeTruthy();
  expect(host.querySelector('button[title="Unity filmstrip"]')).toBeTruthy();
  const cels = host.querySelector<HTMLButtonElement>('button[title="Compact cels · 4× zoom"]')!;
  expect(cels).toBeTruthy();
  expect(host.querySelectorAll(".conversation-markdown strong")).toHaveLength(1);
  expect(host.querySelector(".conversation-markdown strong")?.textContent).toBe("Keep this private.");
  await act(async () => cels.click());
  expect(host.querySelector('[aria-label="Inspect Compact cels · 4× zoom"]')).toBeTruthy();
});
