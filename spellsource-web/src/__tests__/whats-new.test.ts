import type { Root, RootContent } from "mdast";
import { gameNews } from "../lib/whats-new";

const heading: RootContent = { type: "heading", depth: 2, children: [{ type: "text", value: "News" }] };
const paragraph: RootContent = {
  type: "paragraph",
  children: [
    { type: "text", value: "Use " },
    { type: "inlineCode", value: "2:1 .aseprite <b>" },
    { type: "text", value: " here." },
  ],
};
const feed: Root = { type: "root", children: [heading, paragraph] };

test("formats inline code literally inside a balanced TextMesh Pro color span", () => {
  expect(gameNews(feed)).toBe("<b><size=150%>News</size></b>\nUse <color=#FFF1B9><noparse>2:1 .aseprite <b></noparse></color> here.");
});

test("the preview includes only complete items and leaves no orphan release heading", () => {
  const item = { type: "listItem" as const, children: [paragraph] };
  const list: Root = { type: "root", children: [heading, { type: "list", children: [item, item] }] };
  const one = gameNews({ type: "root", children: [heading, item] });
  expect(gameNews(list, one.length)).toBe(one);
  expect(gameNews(list, one.length + 26)).toBe(one);
  const twoReleases: Root = { type: "root", children: [...feed.children, ...feed.children] };
  expect(gameNews(twoReleases, gameNews(feed).length + 40)).toBe(gameNews(feed));
});

test("preserves readable link labels while keeping raw HTML and unsafe link targets out of the client", () => {
  const doc: Root = {
    type: "root",
    children: [
      { type: "html", value: "<script>hidden</script>" },
      {
        type: "paragraph",
        children: [{ type: "link", url: "file:///bad", children: [{ type: "text", value: "Label" }] }],
      },
    ],
  };
  expect(gameNews(doc)).toBe("Label");
});
