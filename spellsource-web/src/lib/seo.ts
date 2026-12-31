export const SPELLSOURCE_ORIGIN = "https://spellsource.com";
export const SPELLSOURCE_SITE_NAME = "Spellsource";
export const SPELLSOURCE_DEFAULT_IMAGE = `${SPELLSOURCE_ORIGIN}/static/assets/spellsource.png`;
export const SPELLSOURCE_DEFAULT_DESCRIPTION =
  "Spellsource is an open-source multiplayer tactical card battle game and AI-assisted card, pixel-art, and Rogue Run authoring studio operated by Hidden Switch, Inc.";

export interface RouteSeoEntry {
  title: string;
  description: string;
  image?: string;
  imageAlt?: string;
}

export const spellsourcePages: Record<string, RouteSeoEntry> = {
  "/": {
    title: "Spellsource | Multiplayer Tactical Card Game & Authoring Studio",
    description:
      "Play Spellsource in your browser, on Steam, or on mobile. Collect hundreds of community-built cards, forge custom hero sets and pixel art in the Authoring Studio, and battle online.",
    image: `${SPELLSOURCE_ORIGIN}/static/game-ui/spellsource-world-map.png`,
    imageAlt: "Spellsource dimetric pixel-art world map",
  },
  "/home": {
    title: "Explore Spellsource | Play, Create, Collect & Lore Wiki",
    description:
      "Choose your route in Spellsource: download or play in your browser, build custom cards, browse the card collection, and explore the world lore wiki.",
  },
  "/game": {
    title: "Play Spellsource in Your Browser | Spellsource",
    description:
      "Launch the Spellsource Unity WebGL tactical card game directly in your browser with instant guest play or signed-in cross-platform progress.",
  },
  "/authoring": {
    title: "Spellsource Authoring Studio | Card, Pixel Art & Rogue Run Forge",
    description:
      "Design custom Spellsource cards, pixel-art sprites, hero classes, and Rogue Run encounters with isolated sandbox JUnit testing and instant Unity WebGL playtesting.",
  },
  "/card-editor": {
    title: "Visual Card Editor | Spellsource",
    description:
      "Create custom Spellsource minions, spells, weapons, triggers, and enchantments visually in the browser using the Blockly card script editor.",
    image: `${SPELLSOURCE_ORIGIN}/static/assets/card-editor.png`,
    imageAlt: "Spellsource Blockly visual card editor",
  },
  "/collection": {
    title: "Card Collection & Deck Builder | Spellsource",
    description:
      "Browse every collectible Spellsource card and hero class, filter by mana cost and keywords, and build custom or premade decks.",
    image: `${SPELLSOURCE_ORIGIN}/static/assets/collection.png`,
    imageAlt: "Spellsource card collection and deck builder",
  },
  "/download": {
    title: "Download & Play Spellsource | Browser, Steam, iOS & Android",
    description:
      "Play Spellsource immediately in your web browser, install the Steam beta on Windows or macOS, or join the TestFlight iOS and Google Play Android betas.",
    image: `${SPELLSOURCE_ORIGIN}/static/assets/gameplay.png`,
    imageAlt: "Spellsource gameplay across browser, desktop, and mobile",
  },
  "/contribute": {
    title: "Contribute to Spellsource | Open-Source Card Engine",
    description:
      "Contribute Java/Groovy engine code, card scripts, tests, world lore, and pixel artwork to the open-source Spellsource project.",
  },
  "/privacy": {
    title: "Privacy Policy | Spellsource",
    description:
      "Read how Hidden Switch, Inc. collects, uses, retains, and protects player and creator personal data on Spellsource and how to exercise your privacy rights.",
  },
  "/dpa": {
    title: "Data Protection Agreement (DPA) | Spellsource",
    description:
      "Hidden Switch, Inc. Data Protection Agreement for Spellsource, including GDPR Article 28 processor terms, security measures, subprocessors, and Standard Contractual Clauses.",
  },
};

export function normalizeCanonicalPath(asPath: string): string {
  const rawPath = (asPath || "/").split(/[?#]/, 1)[0] || "/";
  const trimmed = rawPath.replace(/\/+$/, "");
  return trimmed || "/";
}

export function canonicalUrlForPath(asPath: string): string {
  return `${SPELLSOURCE_ORIGIN}${normalizeCanonicalPath(asPath)}`;
}

export function noIndexRoute(route: string): boolean {
  return /^\/(?:404|api|authoring\/\[projectId\]|card-editor-example|game-3js|playtest|rogue-test|searchresults|share)(?:\/|$)/.test(
    route
  );
}

export function extractPlainTextExcerpt(htmlOrText?: string | null, maxLength = 158): string {
  if (!htmlOrText) return "";
  const plain = htmlOrText
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= maxLength) return plain;
  const cut = plain.slice(0, maxLength - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 80 ? cut.slice(0, lastSpace) : cut).replace(/[.,;:!\s-]+$/, "")}.`;
}

export function formatSpellsourceTitle(title?: string): string {
  if (!title || !title.trim()) return spellsourcePages["/"].title;
  const clean = title.trim();
  if (/spellsource/i.test(clean)) return clean;
  return `${clean} | ${SPELLSOURCE_SITE_NAME}`;
}

export function resolveSpellsourceSeo(params: {
  route: string;
  asPath: string;
  title?: string;
  description?: string;
  canonicalUrl?: string;
  image?: string;
  imageAlt?: string;
  noindex?: boolean;
}) {
  const cleanPath = normalizeCanonicalPath(params.asPath || params.route || "/");
  const preset = spellsourcePages[params.route] ?? spellsourcePages[cleanPath];
  const title = params.title
    ? formatSpellsourceTitle(params.title)
    : preset?.title ?? spellsourcePages["/"].title;
  const description =
    params.description?.trim() || preset?.description || SPELLSOURCE_DEFAULT_DESCRIPTION;
  const canonical = params.canonicalUrl || `${SPELLSOURCE_ORIGIN}${cleanPath}`;
  const rawImage = params.image || preset?.image || SPELLSOURCE_DEFAULT_IMAGE;
  const image = rawImage.startsWith("http")
    ? rawImage
    : `${SPELLSOURCE_ORIGIN}${rawImage.startsWith("/") ? "" : "/"}${rawImage}`;
  const imageAlt = params.imageAlt || preset?.imageAlt || title;
  const noindex = params.noindex ?? noIndexRoute(params.route);

  return {
    title,
    description,
    canonical,
    image,
    imageAlt,
    noindex,
    cleanPath,
  };
}

export function buildSpellsourceJsonLd(params: {
  canonical: string;
  title: string;
  description: string;
  image: string;
  cleanPath: string;
  extraSchema?: Record<string, unknown>[];
}) {
  const orgId = `${SPELLSOURCE_ORIGIN}/#organization`;
  const websiteId = `${SPELLSOURCE_ORIGIN}/#website`;
  const gameId = `${SPELLSOURCE_ORIGIN}/#videogame`;

  const nodes: Record<string, unknown>[] = [
    {
      "@type": "Organization",
      "@id": orgId,
      name: "Hidden Switch, Inc.",
      alternateName: "Hidden Switch",
      url: "https://hiddenswitch.com/",
      email: "mailto:support@hiddenswitch.com",
      logo: `${SPELLSOURCE_ORIGIN}/static/assets/icon.png`,
      sameAs: [
        "https://hiddenswitch.com",
        "https://github.com/hiddenswitch/Spellsource",
        "https://discord.gg/HmbESh2",
      ],
    },
    {
      "@type": "WebSite",
      "@id": websiteId,
      name: SPELLSOURCE_SITE_NAME,
      url: `${SPELLSOURCE_ORIGIN}/`,
      inLanguage: "en-US",
      publisher: { "@id": orgId },
    },
  ];

  const isGameOrToolSurface = ["/", "/home", "/game", "/download", "/authoring", "/card-editor"].includes(
    params.cleanPath
  );
  if (isGameOrToolSurface) {
    nodes.push({
      "@type": ["VideoGame", "WebApplication"],
      "@id": gameId,
      name: SPELLSOURCE_SITE_NAME,
      url: `${SPELLSOURCE_ORIGIN}/`,
      description: SPELLSOURCE_DEFAULT_DESCRIPTION,
      image: SPELLSOURCE_DEFAULT_IMAGE,
      applicationCategory: "Game",
      genre: ["Collectible Card Game", "Turn-Based Strategy"],
      gamePlatform: ["Web Browser", "Windows", "macOS", "iOS", "Android"],
      operatingSystem: "Any",
      inLanguage: "en-US",
      author: { "@id": orgId },
      publisher: { "@id": orgId },
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "USD",
        availability: "https://schema.org/InStock",
      },
    });
  }

  nodes.push({
    "@type": "WebPage",
    "@id": `${params.canonical}#webpage`,
    url: params.canonical,
    name: params.title,
    description: params.description,
    inLanguage: "en-US",
    isPartOf: { "@id": websiteId },
    publisher: { "@id": orgId },
    primaryImageOfPage: params.image,
    ...(isGameOrToolSurface ? { about: { "@id": gameId } } : {}),
  });

  if (params.extraSchema?.length) {
    nodes.push(...params.extraSchema);
  }

  return {
    "@context": "https://schema.org",
    "@graph": nodes,
  };
}
