import Head from "next/head";
import { useRouter } from "next/router";
import React from "react";
import {
  SPELLSOURCE_SITE_NAME,
  buildSpellsourceJsonLd,
  resolveSpellsourceSeo,
} from "../lib/seo";

export interface SeoProps {
  title?: string;
  description?: string;
  canonicalUrl?: string;
  image?: string;
  imageAlt?: string;
  imageWidth?: number;
  imageHeight?: number;
  type?: "website" | "article";
  noindex?: boolean;
  viewport?: string;
  schema?: Record<string, unknown>[];
}

export function Seo({
  title,
  description,
  canonicalUrl,
  image,
  imageAlt,
  imageWidth,
  imageHeight,
  type = "website",
  noindex,
  viewport = "width=device-width, initial-scale=1, viewport-fit=cover",
  schema,
}: SeoProps) {
  const router = useRouter();
  const route = router?.pathname || "/";
  const asPath = router?.asPath || route;

  const resolved = resolveSpellsourceSeo({
    route,
    asPath,
    title,
    description,
    canonicalUrl,
    image,
    imageAlt,
    noindex,
  });

  const jsonLd = buildSpellsourceJsonLd({
    canonical: resolved.canonical,
    title: resolved.title,
    description: resolved.description,
    image: resolved.image,
    cleanPath: resolved.cleanPath,
    extraSchema: schema,
  });

  return (
    <Head>
      <title key="title">{resolved.title}</title>
      <meta key="viewport" name="viewport" content={viewport} />
      <meta key="description" name="description" content={resolved.description} />
      <link key="canonical" rel="canonical" href={resolved.canonical} />
      <link key="sitemap" rel="sitemap" type="application/xml" href="/sitemap.xml" />
      <meta
        key="robots"
        name="robots"
        content={
          resolved.noindex
            ? "noindex, nofollow"
            : "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1"
        }
      />
      <meta key="author" name="author" content="Hidden Switch, Inc." />

      <meta key="og:type" property="og:type" content={type} />
      <meta key="og:site_name" property="og:site_name" content={SPELLSOURCE_SITE_NAME} />
      <meta key="og:locale" property="og:locale" content="en_US" />
      <meta key="og:title" property="og:title" content={resolved.title} />
      <meta key="og:description" property="og:description" content={resolved.description} />
      <meta key="og:url" property="og:url" content={resolved.canonical} />
      <meta key="og:image" property="og:image" content={resolved.image} />
      <meta key="og:image:alt" property="og:image:alt" content={resolved.imageAlt} />
      {imageWidth ? (
        <meta key="og:image:width" property="og:image:width" content={String(imageWidth)} />
      ) : null}
      {imageHeight ? (
        <meta key="og:image:height" property="og:image:height" content={String(imageHeight)} />
      ) : null}

      <meta key="twitter:card" name="twitter:card" content="summary_large_image" />
      <meta key="twitter:title" name="twitter:title" content={resolved.title} />
      <meta key="twitter:description" name="twitter:description" content={resolved.description} />
      <meta key="twitter:image" name="twitter:image" content={resolved.image} />
      <meta key="twitter:image:alt" name="twitter:image:alt" content={resolved.imageAlt} />

      {!resolved.noindex ? (
        <script
          key="ld-json"
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
        />
      ) : null}
    </Head>
  );
}

export default Seo;
