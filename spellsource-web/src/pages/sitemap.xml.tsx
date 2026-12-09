import type { GetServerSideProps } from "next";
import { SPELLSOURCE_ORIGIN } from "../lib/seo";
import { collectSitemapPaths } from "../server/sitemap";

export const getServerSideProps: GetServerSideProps = async ({ res }) => {
  const paths = await collectSitemapPaths();
  const urls = paths
    .map((routePath) => `  <url><loc>${SPELLSOURCE_ORIGIN}${routePath}</loc></url>`)
    .join("\n");

  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
  res.write(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
  );
  res.end();

  return { props: {} };
};

export default function SitemapXml() {
  return null;
}
