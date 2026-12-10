import type { GetServerSideProps, NextApiRequest } from "next";
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import React, { useState } from "react";
import MatchReply from "../../components/authoring/MatchReply";
import CardDisplay from "../../components/collection/card-display";
import Seo from "../../components/seo";
import { SPELLSOURCE_ORIGIN } from "../../lib/seo";
import type {
  AuthoringCardEntry,
  CardsMap,
} from "../../lib/authoring-types";
import { baseUrl, graphqlHost } from "../../lib/config";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { getSessionDirect } from "../api/auth/[...nextauth]";

interface TryCardPageProps {
  accessDenied: boolean;
  cardId: string;
  projectId: string | null;
  projectTitle: string | null;
  revisionNumber: number;
  isShared: boolean;
  canEditProject: boolean;
  viewerAuthenticated: boolean;
  cardDesc: AuthoringCardEntry["cardDesc"] | null;
  cardsMap: CardsMap;
  wholeCardImagePath: string;
  ogImageUrl: string;
  canonicalUrl: string;
}

export const getServerSideProps: GetServerSideProps<TryCardPageProps> = async (ctx) => {
  const requestedCardId = String(ctx.params?.cardId ?? "minion_beetle_knight");
  const projectId = typeof ctx.query.projectId === "string" ? ctx.query.projectId : null;

  const session = await getSessionDirect(ctx.req as unknown as NextApiRequest);
  const userSub = session?.token?.sub ?? "";
  const accessToken = (session?.token?.accessToken as string | undefined) ?? "";
  const viewerAuthenticated = Boolean(userSub);

  const rawBase = baseUrl.replace(/\/+$/, "");
  const cleanBase =
    rawBase === "http://localhost:3000" && process.env.NODE_ENV === "production"
      ? SPELLSOURCE_ORIGIN
      : rawBase;

  if (projectId) {
    const gqlClient = new AuthoringGraphQLDataClient(
      { userSub, accessToken },
      { allowAnonymous: true }
    );
    const preview = await gqlClient.getSharedCardPreview({
      projectId,
      cardKey: requestedCardId,
    });

    if (!preview) {
      ctx.res.statusCode = 403;
      return {
        props: {
          accessDenied: true,
          cardId: requestedCardId,
          projectId,
          projectTitle: null,
          revisionNumber: 0,
          isShared: false,
          canEditProject: false,
          viewerAuthenticated,
          cardDesc: null,
          cardsMap: {},
          wholeCardImagePath: "",
          ogImageUrl: `${cleanBase}/static/assets/spellsource.png`,
          canonicalUrl: `${cleanBase}/try/${encodeURIComponent(requestedCardId)}`,
        },
      };
    }

    const resolvedCardId = preview.cardKey || requestedCardId;
    const wholeCardImagePath = `/api/try/card-image?cardId=${encodeURIComponent(
      resolvedCardId
    )}&projectId=${encodeURIComponent(preview.projectId)}&rev=${preview.revisionNumber}`;
    const canonicalUrl = `${cleanBase}/try/${encodeURIComponent(
      resolvedCardId
    )}?projectId=${encodeURIComponent(preview.projectId)}`;

    return {
      props: {
        accessDenied: false,
        cardId: resolvedCardId,
        projectId: preview.projectId,
        projectTitle: preview.projectTitle,
        revisionNumber: preview.revisionNumber,
        isShared: preview.isShared,
        canEditProject: preview.canEditProject,
        viewerAuthenticated: preview.viewerAuthenticated,
        cardDesc: preview.cardDesc,
        cardsMap:
          preview.cardsMap && Object.keys(preview.cardsMap).length > 0
            ? preview.cardsMap
            : {
                [resolvedCardId]: {
                  cardKey: resolvedCardId,
                  cardDesc: preview.cardDesc,
                },
              },
        wholeCardImagePath,
        ogImageUrl: `${cleanBase}${wholeCardImagePath}`,
        canonicalUrl,
      },
    };
  }

  let cardDesc: AuthoringCardEntry["cardDesc"] = {
    id: requestedCardId,
    name: requestedCardId
      .replace(/^(minion|spell|weapon|hero)_/i, "")
      .replace(/_/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase()),
    type: requestedCardId.startsWith("spell_")
      ? "SPELL"
      : requestedCardId.startsWith("weapon_")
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
        variables: { id: requestedCardId },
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
    // Use fallback catalog descriptor when GraphQL server is offline
  }

  const wholeCardImagePath = `/api/try/card-image?cardId=${encodeURIComponent(requestedCardId)}`;
  return {
    props: {
      accessDenied: false,
      cardId: requestedCardId,
      projectId: null,
      projectTitle: null,
      revisionNumber: 1,
      isShared: true,
      canEditProject: false,
      viewerAuthenticated,
      cardDesc,
      cardsMap: {
        [requestedCardId]: {
          cardKey: requestedCardId,
          cardDesc,
        },
      },
      wholeCardImagePath,
      ogImageUrl: `${cleanBase}${wholeCardImagePath}`,
      canonicalUrl: `${cleanBase}/try/${encodeURIComponent(requestedCardId)}`,
    },
  };
};

const TrySharedCardPage: React.FC<TryCardPageProps> = ({
  accessDenied,
  cardId,
  projectId,
  projectTitle,
  revisionNumber,
  isShared,
  canEditProject,
  viewerAuthenticated,
  cardDesc,
  cardsMap,
  wholeCardImagePath,
  ogImageUrl,
  canonicalUrl,
}) => {
  const router = useRouter();
  const [editingBusy, setEditingBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  if (accessDenied || !cardDesc) {
    return (
      <>
        <Seo title="Private or Unavailable Card | Spellsource" noindex />
        <div
          data-testid="shared-card-access-denied"
          style={{
            minHeight: "100vh",
            background: "#0e101c",
            color: "#e9ecf8",
            display: "grid",
            placeItems: "center",
            padding: 24,
            fontFamily: "system-ui, -apple-system, sans-serif",
          }}
        >
          <div
            style={{
              maxWidth: 480,
              background: "#15182b",
              border: "1px solid #492c3e",
              borderRadius: 12,
              padding: 28,
              textAlign: "center",
            }}
          >
            <h1 style={{ margin: "0 0 10px", fontSize: 22 }}>Card Preview Private or Unavailable</h1>
            <p style={{ margin: "0 0 18px", fontSize: 14, opacity: 0.85, lineHeight: 1.5 }}>
              This authoring project has not been shared publicly, or you do not have permission to
              access it.
            </p>
            <Link
              href="/authoring"
              style={{
                display: "inline-block",
                padding: "9px 18px",
                borderRadius: 6,
                background: "#fab982",
                color: "#131524",
                fontWeight: 700,
                textDecoration: "none",
                fontSize: 14,
              }}
            >
              Go to Authoring Workspace
            </Link>
          </div>
        </div>
      </>
    );
  }

  const handleEditCard = async () => {
    setActionError(null);
    // 1. Authorized project owner or editor opens their editable project directly
    if (projectId && canEditProject) {
      await router.push(
        `/authoring/${encodeURIComponent(projectId)}?card=${encodeURIComponent(cardId)}`
      );
      return;
    }

    // 2. Unauthenticated visitor must sign in before editing or forking
    if (!viewerAuthenticated) {
      const callbackUrl = router.asPath || `/try/${encodeURIComponent(cardId)}`;
      await router.push(`/api/auth/signin?callbackUrl=${encodeURIComponent(callbackUrl)}`);
      return;
    }

    // 3. Authenticated non-owner forks a clean editable copy into their own workspace
    setEditingBusy(true);
    try {
      const payload = projectId
        ? {
            operation: "fork_shared_project",
            sourceProjectId: projectId,
            cardKey: cardId,
            title: `${cardDesc.name || cardId} (Fork)`,
          }
        : {
            operation: "create_project",
            title: `${cardDesc.name || cardId} (Fork)`,
            scope: "SINGLE_CARD",
            initialCardsMap: cardsMap,
          };

      const res = await fetch("/api/authoring/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { project?: { id: string }; error?: string };
      if (res.ok && json.project?.id) {
        await router.push(
          `/authoring/${encodeURIComponent(json.project.id)}?card=${encodeURIComponent(cardId)}`
        );
        return;
      }
      setActionError(json.error || "Unable to fork shared card.");
    } finally {
      setEditingBusy(false);
    }
  };

  const titleText = `${cardDesc.name || cardId} (${cardDesc.baseManaCost ?? 0} Mana ${
    cardDesc.type ?? "Card"
  }) — Try on Spellsource`;
  const summaryText =
    cardDesc.description ||
    "Playtest or edit this custom Spellsource card immediately in your browser.";

  const editButtonLabel = editingBusy
    ? "Opening Editor…"
    : projectId && canEditProject
    ? "Edit This Card"
    : viewerAuthenticated
    ? "Edit This Card (Fork Copy)"
    : "Sign In to Edit This Card";

  return (
    <>
      <Seo
        title={titleText}
        description={summaryText}
        canonicalUrl={canonicalUrl}
        image={ogImageUrl}
        imageWidth={600}
        imageHeight={840}
      />
      <Head>
        <meta key="og:image:type" property="og:image:type" content="image/png" />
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
        <div style={{ maxWidth: 1080, margin: "0 auto" }}>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 28,
              alignItems: "center",
              justifyContent: "center",
              background: "#15182b",
              border: "1px solid #2d345c",
              borderRadius: 12,
              padding: 28,
            }}
          >
            <div style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap" }}>
              <CardDisplay
                {...(cardDesc as Record<string, unknown>)}
                baseAttack={cardDesc.baseAttack ?? cardDesc.damage}
                baseHp={cardDesc.baseHp ?? cardDesc.durability}
              />

              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                <img
                  data-testid="whole-card-preview-image"
                  src={wholeCardImagePath}
                  alt={`${cardDesc.name || cardId} whole-card preview`}
                  style={{
                    width: 195,
                    height: 273,
                    borderRadius: 10,
                    border: "1px solid #353d6b",
                    boxShadow: "0 8px 22px rgba(0, 0, 0, 0.45)",
                  }}
                />
                <span style={{ fontSize: 11, opacity: 0.72 }}>
                  Share / Discord Card PNG (Rev #{revisionNumber})
                </span>
              </div>
            </div>

            <div style={{ flex: "1 1 320px", maxWidth: 520 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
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
                  {projectTitle ? `${projectTitle} • Rev #${revisionNumber}` : "Spellsource Shared Card"}
                </span>
                {projectId && (
                  <span
                    data-testid="shared-card-permission-badge"
                    style={{
                      fontSize: 11,
                      padding: "3px 9px",
                      borderRadius: 12,
                      background: canEditProject ? "#1e4b38" : "#252b48",
                      color: canEditProject ? "#8ef0c0" : "#b8c3ea",
                      fontWeight: 600,
                    }}
                  >
                    {canEditProject
                      ? isShared
                        ? "Owner • Shared"
                        : "Owner • Private Draft"
                      : "Read & Play • Fork to Edit"}
                  </span>
                )}
              </div>

              <h1 data-testid="shared-card-title" style={{ margin: "10px 0 6px", fontSize: 28 }}>
                {cardDesc.name || cardId}
              </h1>
              <p data-testid="shared-card-description" style={{ fontSize: 15, opacity: 0.9, lineHeight: 1.5 }}>
                {summaryText}
              </p>

              {actionError && (
                <div
                  data-testid="shared-card-action-error"
                  style={{
                    marginTop: 10,
                    padding: "8px 12px",
                    borderRadius: 6,
                    background: "#3b1c26",
                    border: "1px solid #8a3a4f",
                    color: "#ffb4c4",
                    fontSize: 13,
                  }}
                >
                  {actionError}
                </div>
              )}

              <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 18 }}>
                <button
                  type="button"
                  data-testid="edit-shared-card-btn"
                  disabled={editingBusy}
                  onClick={() => void handleEditCard()}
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
                  {editButtonLabel}
                </button>

              </div>
            </div>
          </div>

          <MatchReply key={cardId + projectId} setup={{ kind: "shared-card", projectId, cardKey: cardId }} label="Play this card" />

          <footer
            style={{
              marginTop: 32,
              paddingTop: 16,
              borderTop: "1px solid #262b47",
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              gap: "8px 18px",
              fontSize: 12,
              opacity: 0.78,
            }}
          >
            <a href="https://hiddenswitch.com/" style={{ color: "#cfd5f0", textDecoration: "none" }}>
              © {new Date().getFullYear()} Hidden Switch, Inc.
            </a>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 16px" }}>
              <Link href="/privacy" style={{ color: "#cfd5f0", textDecoration: "none" }}>
                Privacy Policy
              </Link>
              <Link href="/dpa" style={{ color: "#cfd5f0", textDecoration: "none" }}>
                Data Protection Agreement
              </Link>
            </div>
          </footer>
        </div>
      </div>
    </>
  );
};

export default TrySharedCardPage;
