import type { Nodes, Root } from "mdast";

function richText(node: Nodes): string {
  const content = "children" in node ? node.children.map(richText).join("") : "";
  switch (node.type) {
    case "text":
      return node.value.replace(/\r?\n/g, " ").replaceAll("<", "<noparse><</noparse>");
    case "inlineCode":
      return `<color=#FFF1B9><noparse>${node.value}</noparse></color>`;
    case "strong":
      return `<b>${content}</b>`;
    case "emphasis":
      return `<i>${content}</i>`;
    case "link":
      return /^https:\/\/[^"<>\s]+$/i.test(node.url) ? `<color=#40d2f0><u><link="${node.url}">${content}</link></u></color>` : content;
    case "heading": {
      const size = [0, 200, 150, 125, 110][node.depth] ?? 100;
      return `\n<b><size=${size}%>${content}</size></b>\n`;
    }
    case "paragraph":
      return content + "\n";
    case "break":
      return "\n";
    case "listItem":
      return ` - ${content}`;
    default:
      return content;
  }
}

/** The game displays a short preview with a link to the full archive.
 * Keep paragraphs and list items intact so TMP never receives a partial tag. */
export function gameNews(root: Root, limit = 4000): string {
  let result = "";
  let beforeHeading = "";
  for (const block of root.children) {
    const items = block.type === "list" ? block.children : [block];
    for (const item of items) {
      const rendered = richText(item);
      if (!rendered.trim()) continue;
      if ((result + rendered).trim().length > limit) return (beforeHeading || result).trim();
      beforeHeading = item.type === "heading" ? result : "";
      result += rendered;
    }
  }
  return result.trim();
}
