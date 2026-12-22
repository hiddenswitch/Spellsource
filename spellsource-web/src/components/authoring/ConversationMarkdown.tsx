import React, {useMemo} from "react";
import {remark} from "remark";
import gfm from "remark-gfm";
import html from "remark-html";
import {rewriteSandboxArtifactUrl, uploadApi, uploadNamePattern} from "../../lib/authoring-uploads";

const markdown = remark().use(gfm);
type Node = {type: string; url?: string; children?: Node[]};

function imageKey(src: string) {
  if (src.startsWith(uploadApi + "?")) {
    const name = new URLSearchParams(src.slice(src.indexOf("?") + 1)).get("name");
    // A generated filename includes the content hash, even when the model mistypes the owner.
    if (name && uploadNamePattern.test(name)) return name;
  }
  return src;
}

export function renderConversationText(text: string, displayedImages: string[] = []) {
  const images = new Set(displayedImages.map(imageKey));
  function transform(node: Node) {
    if ((node.type === "image" || node.type === "link") && typeof node.url === "string") {
      node.url = rewriteSandboxArtifactUrl(node.url);
    }
    if (!node.children) return;
    node.children = node.children.filter(child => {
      if ((child.type === "image" || child.type === "link") && typeof child.url === "string") {
        child.url = rewriteSandboxArtifactUrl(child.url);
      }
      if (child.type === "image" && images.size > 0 && images.has(imageKey(child.url || ""))) return false;
      transform(child);
      return child.type !== "paragraph" || !!child.children?.length;
    });
  }
  const processor = markdown().use(() => (tree: Node) => {transform(tree);}).use(html,{sanitize:true});
  return String(processor.processSync(text));
}

export default function ConversationMarkdown({text, displayedImages}: {text:string; displayedImages?:string[]}) {
  const rendered = useMemo(()=>renderConversationText(text,displayedImages),[text,displayedImages]);
  return <div className="conversation-markdown" dangerouslySetInnerHTML={{__html:rendered}}/>;
}
