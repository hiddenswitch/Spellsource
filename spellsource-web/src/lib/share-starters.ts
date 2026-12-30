export interface ShareConversionStarter {
  id: "play" | "edit" | "expand";
  label: string;
  description: string;
  prompt: string;
  href: string;
}

export interface ShareStarterContext {
  scope: "THREAD" | "ARTIFACT" | "PROJECT" | string;
  title: string;
  artifactKey?: string | null;
  artifactKind?: string | null;
  projectId: string;
  threadId?: string | null;
  inviteId: string;
}

/**
 * Generates 3 tailored conversion-oriented conversation starters for any shared
 * conversation or individual artifact landing page.
 */
export function buildShareConversionStarters(ctx: ShareStarterContext): ShareConversionStarter[] {
  const subject = ctx.title?.trim() || ctx.artifactKey?.trim() || "this creation";
  const isArtifact = ctx.scope === "ARTIFACT";
  const baseWorkshopUrl = `/authoring?fromShare=${encodeURIComponent(ctx.inviteId)}`;

  const playPrompt = isArtifact
    ? `Play a live match featuring ${subject} so I can test how it feels on the battlefield.`
    : `Start a playable match with the cards from "${subject}".`;
  const editPrompt = isArtifact
    ? `Remix and edit ${subject} — adjust its stats, mechanics, or pixel art.`
    : `Fork "${subject}" into my Workshop so I can iterate on the design and artwork.`;
  const expandPrompt = isArtifact
    ? `Build a sibling card and 30-card starter deck around ${subject}.`
    : `Create a new companion card or counter-deck inspired by "${subject}".`;

  return [
    {
      id: "play",
      label: "Play a match with this",
      description: isArtifact
        ? `Test ${subject} in an interactive Spellsource battle.`
        : "Jump straight into a playable match with these cards.",
      prompt: playPrompt,
      href: `${baseWorkshopUrl}&starter=${encodeURIComponent(playPrompt)}`,
    },
    {
      id: "edit",
      label: "Edit & remix in Workshop",
      description: isArtifact
        ? `Tweak ${subject}’s balance, abilities, or pixel art.`
        : "Fork this conversation and continue iterating with AI.",
      prompt: editPrompt,
      href: `${baseWorkshopUrl}&starter=${encodeURIComponent(editPrompt)}`,
    },
    {
      id: "expand",
      label: "Build a deck around this",
      description: isArtifact
        ? `Design synergistic cards and a deck around ${subject}.`
        : "Expand this set with new cards, art, and matchups.",
      prompt: expandPrompt,
      href: `${baseWorkshopUrl}&starter=${encodeURIComponent(expandPrompt)}`,
    },
  ];
}
