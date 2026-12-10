import React, { useMemo } from "react";
import { remark } from "remark";
import gfm from "remark-gfm";
import html from "remark-html";

const markdown = remark().use(gfm).use(html, {sanitize: true});

export default function ConversationMarkdown({text}: {text: string}) {
  const rendered = useMemo(() => String(markdown.processSync(text)), [text]);
  return <div className="conversation-markdown" dangerouslySetInnerHTML={{__html: rendered}} />;
}
