import type { GetServerSideProps, NextApiRequest } from "next";
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import React, { useState } from "react";
import MatchReply from "../../components/authoring/MatchReply";
import { displayCard } from "../../lib/card-face/portrait";
import CardDisplay from "../../components/collection/card-display";
import PublicSiteLayout, { ContentPanel } from "../../components/public-site-layout";
import * as styles from "../../components/public-site-layout.module.scss";
import { SPELLSOURCE_ORIGIN } from "../../lib/seo";
import type {
  AuthoringCardEntry,
  CardsMap,
} from "../../lib/authoring-types";
import { getPublicCatalogueCard } from "../../server/public-catalogue-card";
import { baseUrl } from "../../lib/config";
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
    ctx.res.setHeader("Cache-Control", "private, no-store");
    const gqlClient = new AuthoringGraphQLDataClient(
      { userSub, accessToken },
      { allowAnonymous: true }
    );
    const preview = await gqlClient.getSharedCardPreview({
      projectId,
      cardKey: requestedCardId,
    });

    if (!preview || preview.cardKey !== requestedCardId) {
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
          ogImageUrl: `${cleanBase}/static/assets/spellsource.png`,
          canonicalUrl: `${cleanBase}/try/${encodeURIComponent(requestedCardId)}`,
        },
      };
    }

    const resolvedCardId = preview.cardKey || requestedCardId;
    const socialImagePath = `/api/try/card-image?cardId=${encodeURIComponent(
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
        cardDesc: displayCard(preview.cardDesc, preview.cardsMap?.[resolvedCardId]?.artHash),
        cardsMap:
          preview.cardsMap && Object.keys(preview.cardsMap).length > 0
            ? preview.cardsMap
            : {
                [resolvedCardId]: {
                  cardKey: resolvedCardId,
                  cardDesc: preview.cardDesc,
                },
              },
        ogImageUrl: `${cleanBase}${socialImagePath}`,
        canonicalUrl,
      },
    };
  }

  const cardDesc = await getPublicCatalogueCard(requestedCardId);
  if (!cardDesc) return { notFound: true };

  const socialImagePath = `/api/try/card-image?cardId=${encodeURIComponent(requestedCardId)}`;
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
      ogImageUrl: `${cleanBase}${socialImagePath}`,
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
  ogImageUrl,
  canonicalUrl,
}) => {
  const router = useRouter();
  const [editingBusy, setEditingBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  if (accessDenied || !cardDesc) {
    return (
      <PublicSiteLayout title="Private or Unavailable Card | Spellsource" noindex>
        <ContentPanel variant="document">
          <div data-testid="shared-card-access-denied">
            <h1>Card unavailable</h1>
            <p>You need access to this project to view its cards.</p>
            <Link href="/authoring">Go to authoring</Link>
          </div>
        </ContentPanel>
      </PublicSiteLayout>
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
    <PublicSiteLayout title={titleText} description={summaryText} canonicalUrl={canonicalUrl}
      image={ogImageUrl} imageAlt={cardDesc.name} imageWidth={408} imageHeight={632} noindex={Boolean(projectId && !isShared)}>
      <Head><meta key="og:image:type" property="og:image:type" content="image/png" /></Head>
      <ContentPanel variant="document">
        <section className={styles.sharedCard}>
          <CardDisplay imageUrl={new URL(ogImageUrl).pathname + new URL(ogImageUrl).search} {...(cardDesc as Record<string, unknown>)} />
          <div>
            {projectTitle && <p>{projectTitle} · Revision {revisionNumber}</p>}
            <h1 data-testid="shared-card-title">{cardDesc.name || cardId}</h1>
            <p data-testid="shared-card-description">{summaryText}</p>
            {projectId && <p data-testid="shared-card-permission-badge">{canEditProject
              ? isShared ? "Shared project" : "Private draft" : "Shared for playtesting"}</p>}
            <button className="btn btn-primary" type="button" data-testid="edit-shared-card-btn"
              disabled={editingBusy} onClick={() => void handleEditCard()}>{editButtonLabel}</button>
            {actionError && <p role="alert" data-testid="shared-card-action-error">{actionError}</p>}
          </div>
        </section>
        <MatchReply key={cardId + projectId} setup={{ kind: "shared-card", projectId, cardKey: cardId }} label="Play this card" />
      </ContentPanel>
    </PublicSiteLayout>
  );
};

export default TrySharedCardPage;
