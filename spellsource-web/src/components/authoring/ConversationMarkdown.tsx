import React, {useMemo} from "react";
import {remark} from "remark";
import gfm from "remark-gfm";
import html from "remark-html";
import {rewriteSandboxArtifactUrl, uploadApi, uploadNamePattern} from "../../lib/authoring-uploads";
import {StudyPresentation, type StudyFile} from "./StudyPresentation";

const markdown = remark().use(gfm).use(html, {sanitize: true});
type Node = {type: string; url?: string; children?: Node[]; alt?: string; value?: string};

function imageKey(src: string) {
  if (src.startsWith(uploadApi + "?")) {
    const name = new URLSearchParams(src.slice(src.indexOf("?") + 1)).get("name");
    // A generated filename includes the content hash, even when the model mistypes the owner.
    if (name && uploadNamePattern.test(name)) return name;
  }
  return src;
}

// Only collect files served by the designer's existing, authenticated artifact route.
// Never promote arbitrary Markdown URLs, HTML files or SVGs into a player.
function studyPath(src: string) {
  if (!src.startsWith(uploadApi + "?artifact=")) return;
  const path = new URLSearchParams(src.slice(src.indexOf("?") + 1)).get("artifact");
  if (path && /\.(png|apng|webp|gif|zip)$/i.test(path) &&
      rewriteSandboxArtifactUrl("/workspace/artifacts/" + path) === src) return path;
}

function plainText(node: Node): string {
  return node.alt || node.value || node.children?.map(plainText).join("") || "";
}

function onlyFiles(node: Node): boolean {
  if (node.type === "link" || node.type === "image") return Boolean(studyPath(node.url || ""));
  if (node.type === "text") return /^[\s·•|,.:/–—-]*$/.test(node.value || "");
  return node.type === "break" || Boolean(node.children?.every(onlyFiles));
}

// Moving images into tabs can leave an empty section headed “Unity filmstrip”.
// Keep short media captions with their files. Never move prose or the title of the reply.
function mediaCaption(block?: Node) {
  if (!block || !["paragraph", "heading"].includes(block.type)) return;
  const content = block.children?.filter(child => child.type !== "break" &&
    (child.type !== "text" || child.value?.trim()));
  if (content?.length !== 1) return;
  const item = content[0];
  if (item.type !== "strong" && !(block.type === "heading" && item.type === "text")) return;
  if (item.children?.some(child => child.type !== "text")) return;
  const text = plainText(item).trim();
  if (/^(?:(?:unity|animated|compact|native|sprite|finished|source|full|revised|original) +)*(?:filmstrip|cels|animation|sprite strip|sheet|close-ups)(?: *[·—-] *[0-9]+[x×](?: zoom)?)?:?$/i.test(text)) return text;
}

interface RenderedPart {
  before: string;
  after: string;
  files: StudyFile[];
}

const MARKDOWN_RENDER_CACHE = new Map<string, RenderedPart>();
const MAX_MARKDOWN_CACHE_ENTRIES = 256;

function renderPart(text: string, displayedImages: string[], present: boolean): RenderedPart {
  const cacheKey = JSON.stringify([present, text, displayedImages]);
  const cached = MARKDOWN_RENDER_CACHE.get(cacheKey);
  if (cached) return cached;
  const images = new Set(displayedImages.map(imageKey));
  const files: StudyFile[] = [];
  const tree: {type: "root"; children: Node[]} = markdown.parse(text);
  let split = -1;

  function transform(node: Node) {
    if (!node.children) return;
    node.children = node.children.filter(child => {
      if ((child.type === "image" || child.type === "link") && child.url) {
        child.url = rewriteSandboxArtifactUrl(child.url);
        if (child.type === "image" && images.has(imageKey(child.url || ""))) return false;
        const path = present && child.url && studyPath(child.url);
        if (path) {
          files.push({src: child.url!, name: path.split("/").pop()!, label: plainText(child)});
          // The image will appear in the presentation. Keep prose around it and any real links.
          return child.type !== "image";
        }
      }
      transform(child);
      return child.type !== "paragraph" || !!child.children?.length;
    });
  }

  const kept: Node[] = [];
  for (const block of tree.children) {
    const count = files.length;
    transform(block);
    if (files.length > count) {
      const alone = onlyFiles(block);
      if (split >= 0 && files.length === count + 1) {
        const caption = alone ? kept.length > split && mediaCaption(kept.at(-1)) : mediaCaption(block);
        if (caption) {
          files[count].caption = caption;
          if (alone) kept.pop();
          continue;
        }
      }
      if (split < 0) split = kept.length;
      if (alone) continue;
    }
    if (block.type !== "paragraph" || block.children?.length) kept.push(block);
  }
  const format = (children: typeof tree.children) => String(markdown.stringify({...tree, children}))
    .replace(/<img\s+/gi, '<img loading="lazy" decoding="async" ');
  const rendered = {
    before: format(split < 0 ? kept : kept.slice(0, split)),
    after: split < 0 ? "" : format(kept.slice(split)),
    files,
  };
  if (MARKDOWN_RENDER_CACHE.size >= MAX_MARKDOWN_CACHE_ENTRIES) {
    const oldest = MARKDOWN_RENDER_CACHE.keys().next().value;
    if (oldest !== undefined) MARKDOWN_RENDER_CACHE.delete(oldest);
  }
  MARKDOWN_RENDER_CACHE.set(cacheKey, rendered);
  return rendered;
}

export function renderConversationText(text: string, displayedImages: string[] = []) {
  return renderPart(text, displayedImages, false).before;
}

const ConversationMarkdown = React.memo(function ConversationMarkdown({
  text, displayedImages = [], parts, partKey,
}: {
  text: string;
  displayedImages?: string[];
  parts?: readonly {key: string; text: string}[];
  partKey?: string;
}) {
  const {before, after, files} = useMemo(() => {
    if (!parts || !parts.some(part => part.text.includes("/artifacts/") || part.text.includes("?artifact="))) {
      return renderPart(text, displayedImages, false);
    }
    const group = parts.map(part => ({key: part.key, ...renderPart(part.text, displayedImages, true)}));
    const current = group.find(part => part.key === partKey);
    const all = new Map<string, StudyFile>();
    for (const file of group.flatMap(part => part.files)) {
      const existing = all.get(file.src);
      if (!existing || (!existing.label && file.label)) all.set(file.src, file);
    }
    if (!current || !Array.from(all.values()).some(file => !file.name.endsWith(".zip"))) {
      return renderPart(text, displayedImages, false);
    }
    return {...current, files: group.find(part => part.files.length) === current ? [...all.values()] : []};
  }, [text, displayedImages, parts, partKey]);

  // A file link inside prose keeps its wording. It downloads the original without leaving chat.
  function download(event: React.MouseEvent<HTMLDivElement>) {
    const a = (event.target as Element).closest("a");
    const path = a && studyPath(a.getAttribute("href") || "");
    if (a && path) a.download = path.split("/").pop()!;
  }
  return <>
    {before && <div className="conversation-markdown" onClick={download} dangerouslySetInnerHTML={{__html: before}} />}
    {files.length > 0 && <StudyPresentation files={files} />}
    {after && <div className="conversation-markdown" onClick={download} dangerouslySetInnerHTML={{__html: after}} />}
  </>;
});

export default ConversationMarkdown;
