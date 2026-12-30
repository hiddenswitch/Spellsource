import { context as otelContext, propagation as otelPropagation } from "@opentelemetry/api";
import type { GetServerSideProps, NextPage } from "next";
import Link from "next/link";
import React from "react";
import { FiEdit3 } from "@react-icons/all-files/fi/FiEdit3";
import { FiLayers } from "@react-icons/all-files/fi/FiLayers";
import { FiPlay } from "@react-icons/all-files/fi/FiPlay";
import { FiUsers } from "@react-icons/all-files/fi/FiUsers";
import Seo from "../../components/seo";
import {
  buildShareConversionStarters,
  type ShareConversionStarter,
} from "../../lib/share-starters";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import type {
  AuthoringParticipantProfile,
  AuthoringShareLinkRecord,
} from "../../server/authoring/sharing-service";

export interface SharedLandingPageProps {
  found: boolean;
  link: AuthoringShareLinkRecord | null;
  participants: AuthoringParticipantProfile[];
  starters: ShareConversionStarter[];
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  canonicalUrl: string;
}

const STARTER_ICONS: Record<ShareConversionStarter["id"], React.ReactNode> = {
  play: <FiPlay aria-hidden="true" />,
  edit: <FiEdit3 aria-hidden="true" />,
  expand: <FiLayers aria-hidden="true" />,
};

const RESOLVE_SHARED_LANDING_QUERY = `
  query ResolveAuthoringShareLink($token: String!) {
    resolveAuthoringShareLink(token: $token) {
      id
      token
      scope
      projectId
      threadId
      artifactKey
      artifactKind
      title
      role
      requiresAuth
      createdBySub
      createdAt
      expiresAt
      participants {
        userSub
        username
        displayName
        avatarInitials
        avatarColor
        role
      }
    }
  }
`;

export const getServerSideProps: GetServerSideProps<SharedLandingPageProps> = async (ctx) => {
  const token = typeof ctx.params?.token === "string" ? ctx.params.token.trim() : "";
  const host = ctx.req?.headers?.host || "spellsource.com";
  const forwardedProto = ctx.req?.headers?.["x-forwarded-proto"];
  const proto =
    typeof forwardedProto === "string" && forwardedProto.trim()
      ? forwardedProto.split(",")[0].trim()
      : host.startsWith("localhost") || host.startsWith("127.0.0.1")
      ? "http"
      : "https";
  const origin = `${proto}://${host}`;
  const canonicalUrl = `${origin}/share/${encodeURIComponent(token)}`;

  let link: AuthoringShareLinkRecord | null = null;
  if (token) {
    const extractedCtx = otelPropagation.extract(
      otelContext.active(),
      ctx.req?.headers ?? {}
    );
    link = await otelContext.with(extractedCtx, async () => {
      try {
        const gqlClient = new AuthoringGraphQLDataClient(
          { userSub: "", accessToken: "" },
          { allowAnonymous: true }
        );
        const data = await gqlClient.executeGraphQL<{
          resolveAuthoringShareLink?: AuthoringShareLinkRecord | null;
        }>(RESOLVE_SHARED_LANDING_QUERY, { token }, true);
        return data.resolveAuthoringShareLink ?? null;
      } catch {
        return null;
      }
    });
  }

  if (!link) {
    ctx.res.statusCode = 404;
    return {
      props: {
        found: false,
        link: null,
        participants: [],
        starters: [],
        ogTitle: "Shared link unavailable | Spellsource Workshop",
        ogDescription: "This Spellsource Workshop share link is invalid or has been revoked.",
        ogImage: `${origin}/static/assets/spellsource-og.png`,
        canonicalUrl,
      },
    };
  }

  const participants = link.participants ?? [];

  const starters = buildShareConversionStarters({
    scope: link.scope,
    title: link.title,
    artifactKey: link.artifactKey,
    artifactKind: link.artifactKind,
    projectId: link.projectId,
    threadId: link.threadId,
    token: link.token,
  });

  const isArtifact = link.scope === "ARTIFACT";
  const ogTitle = isArtifact
    ? `${link.title} — Spellsource Card & Art`
    : `${link.title} — Shared Spellsource Workshop Conversation`;
  const ogDescription = isArtifact
    ? `Inspect ${link.title}, play a match with it, or remix its mechanics and pixel art in Spellsource Workshop.`
    : `Read and remix "${link.title}" in Spellsource Workshop — playtest cards, edit pixel art, and build together.`;
  const ogImage =
    isArtifact && link.artifactKey
      ? `${origin}/api/try/card-image?cardId=${encodeURIComponent(link.artifactKey)}&projectId=${encodeURIComponent(link.projectId)}`
      : `${origin}/static/assets/spellsource-og.png`;

  return {
    props: {
      found: true,
      link,
      participants,
      starters,
      ogTitle,
      ogDescription,
      ogImage,
      canonicalUrl,
    },
  };
};

const SharedLandingPage: NextPage<SharedLandingPageProps> = ({
  found,
  link,
  participants,
  starters,
  ogTitle,
  ogDescription,
  ogImage,
  canonicalUrl,
}) => {
  if (!found || !link) {
    return (
      <main
        style={{
          minHeight: "100dvh",
          background: "#161522",
          color: "#f2f1f7",
          display: "grid",
          placeItems: "center",
          padding: 24,
        }}
      >
        <Seo title={ogTitle} description={ogDescription} canonicalUrl={canonicalUrl} image={ogImage} />
        <div style={{ maxWidth: 460, textAlign: "center" }}>
          <h1 style={{ fontSize: 24, marginBottom: 10 }}>Share link unavailable</h1>
          <p style={{ color: "#b7b5c8", marginBottom: 20 }}>
            This link has expired or was revoked by its owner.
          </p>
          <Link
            href="/authoring"
            style={{
              display: "inline-block",
              padding: "10px 18px",
              borderRadius: 10,
              background: "#6b5ce7",
              color: "#fff",
              textDecoration: "none",
              fontWeight: 600,
            }}
          >
            Open Spellsource Workshop
          </Link>
        </div>
      </main>
    );
  }

  const isArtifact = link.scope === "ARTIFACT";
  const openInWorkshopHref =
    link.scope === "THREAD" && link.threadId
      ? `/authoring/${encodeURIComponent(link.projectId)}?threadId=${encodeURIComponent(link.threadId)}&shareToken=${encodeURIComponent(link.token)}`
      : `/authoring/${encodeURIComponent(link.projectId)}?shareToken=${encodeURIComponent(link.token)}`;

  return (
    <main
      style={{
        minHeight: "100dvh",
        background: "radial-gradient(circle at top, #252244 0%, #141320 65%)",
        color: "#f4f3fa",
        padding: "32px 20px 64px",
      }}
    >
      <Seo
        title={ogTitle}
        description={ogDescription}
        canonicalUrl={canonicalUrl}
        image={ogImage}
        imageAlt={link.title}
      />

      <div style={{ maxWidth: 880, margin: "0 auto", display: "grid", gap: 24 }}>
        <header
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
            borderBottom: "1px solid rgba(255,255,255,0.1)",
            paddingBottom: 16,
          }}
        >
          <div>
            <div style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.08em", color: "#a8a3d8" }}>
              {isArtifact ? "Shared Artifact" : "Shared Conversation"} · {link.role === "EDITOR" ? "Can Edit" : "View Only"}
            </div>
            <h1 style={{ fontSize: 28, margin: "6px 0 0" }}>{link.title}</h1>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div
              aria-label="Conversants"
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <FiUsers aria-hidden="true" />
              {participants.slice(0, 5).map((p) => (
                <span
                  key={p.userSub}
                  title={`${p.displayName} (${p.role})`}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: "50%",
                    background: p.avatarColor,
                    color: "#fff",
                    fontSize: 11,
                    fontWeight: 700,
                    display: "inline-grid",
                    placeItems: "center",
                    border: "2px solid #141320",
                  }}
                >
                  {p.avatarInitials}
                </span>
              ))}
            </div>
            <Link
              href={openInWorkshopHref}
              style={{
                padding: "9px 16px",
                borderRadius: 10,
                background: "#6b5ce7",
                color: "#fff",
                textDecoration: "none",
                fontWeight: 600,
                fontSize: 14,
              }}
            >
              {link.role === "EDITOR" ? "Join & Edit" : "Open Conversation"}
            </Link>
          </div>
        </header>

        {isArtifact && link.artifactKey && (
          <section
            aria-label="Shared artifact preview"
            style={{
              display: "grid",
              placeItems: "center",
              padding: 24,
              borderRadius: 16,
              background: "rgba(255,255,255,0.04)",
              border: "1px solid rgba(255,255,255,0.08)",
            }}
          >
            <img
              src={`/api/try/card-image?cardId=${encodeURIComponent(link.artifactKey)}&projectId=${encodeURIComponent(link.projectId)}`}
              alt={link.title}
              style={{ maxWidth: 320, width: "100%", height: "auto", imageRendering: "pixelated" }}
            />
          </section>
        )}

        <section aria-label="Try this in Spellsource Workshop">
          <h2 style={{ fontSize: 16, color: "#cfcbe8", marginBottom: 12 }}>
            Jump in with a starter prompt
          </h2>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
              gap: 14,
            }}
          >
            {starters.map((starter) => (
              <Link
                key={starter.id}
                href={starter.href}
                data-testid={`share-starter-${starter.id}`}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  padding: 16,
                  borderRadius: 14,
                  background: "rgba(255,255,255,0.05)",
                  border: "1px solid rgba(255,255,255,0.12)",
                  color: "#f4f3fa",
                  textDecoration: "none",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, fontSize: 15 }}>
                  {STARTER_ICONS[starter.id]}
                  <span>{starter.label}</span>
                </div>
                <p style={{ margin: 0, fontSize: 13, color: "#b7b5c8", lineHeight: 1.45 }}>
                  {starter.description}
                </p>
              </Link>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
};

export default SharedLandingPage;
