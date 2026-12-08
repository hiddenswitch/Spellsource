import type { GetServerSideProps } from "next";
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import React, { useMemo, useState } from "react";
import UnityAuthoringEmbed from "../../components/authoring/UnityAuthoringEmbed";
import CardDisplay from "../../components/collection/card-display";
import type { AuthoringCardEntry, CardsMap } from "../../lib/authoring-types";
import { baseUrl, graphqlHost } from "../../lib/config";

interface TryCardPageProps {
  cardId: string;
  projectId?: string | null;
  cardDesc: AuthoringCardEntry["cardDesc"];
  ogImageUrl: string;
  canonicalUrl: string;
}

export const getServerSideProps: GetServerSideProps<TryCardPageProps> = async (ctx) => {
  const cardId = String(ctx.params?.cardId ?? "minion_beetle_knight");
  const projectId = typeof ctx.query.projectId === "string" ? ctx.query.projectId : null;

  let cardDesc: AuthoringCardEntry["cardDesc"] = {
    id: cardId,
    name: cardId
      .replace(/^(minion|spell|weapon|hero)_/i, "")
      .replace(/_/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase()),
    type: cardId.startsWith("spell_")
      ? "SPELL"
      : cardId.startsWith("weapon_")
      ? "WEAPON"
      : "MINION",
    heroClass: "ANY",
    rarity: "RARE",
    baseManaCost: 3,
    baseAttack: 3,
    baseHp: 4,
    description: "Guard. Opener: Gain 3 Armor.",
    attributes: { TAUNT: true, BATTLECRY: true },
    collectible: true,
    fileFormatVersion: 1,
  };

  try {
    const gqlRes = await fetch(`${graphqlHost.replace(/\/+$/, "")}/graphql`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: `query GetSharedCard($id: String!) {
          cardById(id: $id) {
            id
            cardScript
          }
        }`,
        variables: { id: cardId },
      }),
    });
    if (gqlRes.ok) {
      const parsed = (await gqlRes.json()) as {
        data?: { cardById?: { cardScript?: AuthoringCardEntry["cardDesc"] } };
      };
      if (parsed.data?.cardById?.cardScript) {
        cardDesc = parsed.data.cardById.cardScript;
      }
    }
  } catch {
    // Use clean fallback card descriptor when GraphQL server is offline
  }

  const spriteNamed = cardDesc.art?.sprite?.named;
  const ogImageUrl =
    typeof spriteNamed === "string" && spriteNamed.startsWith("/")
      ? `${baseUrl.replace(/\/+$/, "")}${spriteNamed}`
      : `${baseUrl.replace(/\/+$/, "")}/static/assets/spellsource.png`;

  return {
    props: {
      cardId,
      projectId,
      cardDesc,
      ogImageUrl,
      canonicalUrl: `${baseUrl.replace(/\/+$/, "")}/try/${encodeURIComponent(cardId)}`,
    },
  };
};

const TrySharedCardPage: React.FC<TryCardPageProps> = ({
  cardId,
  projectId,
  cardDesc,
  ogImageUrl,
  canonicalUrl,
}) => {
  const router = useRouter();
  const [playLaunched, setPlayLaunched] = useState(false);
  const [forking, setForking] = useState(false);

  const cardsMap: CardsMap = useMemo(
    () => ({
      [cardId]: {
        cardKey: cardId,
        cardDesc,
      },
    }),
    [cardId, cardDesc]
  );

  const handleForkInAuthoring = async () => {
    setForking(true);
    try {
      const res = await fetch("/api/authoring/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "create_project",
          title: `${cardDesc.name || cardId} (Fork)`,
          scope: "SINGLE_CARD",
          initialCardsMap: cardsMap,
        }),
      });
      const json = await res.json();
      if (res.ok && json.project?.id) {
        await router.push(`/authoring/${json.project.id}`);
        return;
      }
      await router.push("/authoring");
    } finally {
      setForking(false);
    }
  };

  const titleText = `${cardDesc.name || cardId} (${cardDesc.baseManaCost ?? 0} Mana ${
    cardDesc.type ?? "Card"
  }) — Try on Spellsource`;
  const summaryText =
    cardDesc.description || "Playtest or fork this custom Spellsource card immediately in your browser.";

  return (
    <>
      <Head>
        <title>{titleText}</title>
        <link rel="canonical" href={canonicalUrl} />
        <meta name="description" content={summaryText} />
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="Spellsource" />
        <meta property="og:title" content={titleText} />
        <meta property="og:description" content={summaryText} />
        <meta property="og:image" content={ogImageUrl} />
        <meta property="og:url" content={canonicalUrl} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={titleText} />
        <meta name="twitter:description" content={summaryText} />
        <meta name="twitter:image" content={ogImageUrl} />
      </Head>

      <div
        style={{
          minHeight: "100vh",
          background: "linear-gradient(180deg, #0e101c 0%, #1d1b38 100%)",
          color: "#e9ecf8",
          padding: "32px 20px",
          fontFamily: "system-ui, -apple-system, sans-serif",
        }}
      >
        <div style={{ maxWidth: 1040, margin: "0 auto" }}>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 32,
              alignItems: "center",
              justifyContent: "center",
              background: "#15182b",
              border: "1px solid #2d345c",
              borderRadius: 12,
              padding: 28,
            }}
          >
            <CardDisplay
              {...(cardDesc as Record<string, unknown>)}
              baseAttack={cardDesc.baseAttack ?? cardDesc.damage}
              baseHp={cardDesc.baseHp ?? cardDesc.durability}
            />

            <div style={{ flex: "1 1 320px", maxWidth: 520 }}>
              <span
                style={{
                  fontSize: 11,
                  padding: "3px 9px",
                  borderRadius: 12,
                  background: "#283056",
                  color: "#fab982",
                  fontWeight: 600,
                }}
              >
                Custom Spellsource Card (#1960)
              </span>
              <h1 style={{ margin: "10px 0 6px", fontSize: 28 }}>
                {cardDesc.name || cardId}
              </h1>
              <p style={{ fontSize: 15, opacity: 0.9, lineHeight: 1.5 }}>{summaryText}</p>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 18 }}>
                <button
                  type="button"
                  onClick={() => setPlayLaunched(true)}
                  style={{
                    padding: "10px 20px",
                    borderRadius: 6,
                    background: "#2a6f4e",
                    border: "1px solid #48a97b",
                    color: "#fff",
                    fontWeight: 700,
                    fontSize: 14,
                    cursor: "pointer",
                  }}
                >
                  Try This Card in Browser
                </button>

                <button
                  type="button"
                  disabled={forking}
                  onClick={handleForkInAuthoring}
                  style={{
                    padding: "10px 20px",
                    borderRadius: 6,
                    background: "#fab982",
                    border: "none",
                    color: "#131524",
                    fontWeight: 700,
                    fontSize: 14,
                    cursor: "pointer",
                  }}
                >
                  {forking ? "Forking…" : "Fork & Edit in Authoring"}
                </button>

                <Link
                  href={`/card-editor?card=${encodeURIComponent(
                    JSON.stringify({ id: cardId, ...cardDesc })
                  )}`}
                  style={{
                    padding: "10px 16px",
                    borderRadius: 6,
                    background: "#1c2038",
                    border: "1px solid #3c4473",
                    color: "#e9ecf8",
                    textDecoration: "none",
                    fontSize: 14,
                  }}
                >
                  Open in Blockly
                </Link>
              </div>
            </div>
          </div>

          {playLaunched && (
            <div style={{ marginTop: 24, height: 600 }}>
              <UnityAuthoringEmbed
                projectId={projectId || `try-${cardId}`}
                revisionId={`share-${cardId}`}
                cardsMap={cardsMap}
                selectedCardKey={cardId}
                initialMode="live_match"
              />
            </div>
          )}
        </div>
      </div>
    </>
  );
};

export default TrySharedCardPage;
