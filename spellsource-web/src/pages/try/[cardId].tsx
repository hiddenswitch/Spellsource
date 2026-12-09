import type { GetServerSideProps, NextApiRequest } from "next";
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import React, { useMemo, useState } from "react";
import UnityAuthoringEmbed from "../../components/authoring/UnityAuthoringEmbed";
import CardDisplay from "../../components/collection/card-display";
import Seo from "../../components/seo";
import { SPELLSOURCE_ORIGIN } from "../../lib/seo";
import type {
  AuthoringCardEntry,
  AuthoringLiveSession,
  CardsMap,
  PlayableMatchEntity,
  PlayableMatchSnapshot,
  PlayableSpellAction,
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

interface FlattenedActionButton {
  actionIndex: number;
  label: string;
  isSharedCardAction: boolean;
  isEndTurn: boolean;
}

function flattenPlayableActions(
  actions: PlayableSpellAction[] | undefined,
  entities: PlayableMatchEntity[],
  sharedCardId: string
): FlattenedActionButton[] {
  if (!actions || actions.length === 0) return [];
  const entityById = new Map<number, PlayableMatchEntity>();
  for (const e of entities) {
    entityById.set(e.id, e);
  }

  const out: FlattenedActionButton[] = [];
  const seen = new Set<number>();

  const pushAction = (
    idx: number,
    label: string,
    sourceEntity: PlayableMatchEntity | undefined,
    actionType: string
  ) => {
    if (idx < 0 || seen.has(idx)) return;
    seen.add(idx);
    out.push({
      actionIndex: idx,
      label,
      isSharedCardAction: sourceEntity?.cardId === sharedCardId,
      isEndTurn: actionType === "END_TURN",
    });
  };

  for (const act of actions) {
    const src = entityById.get(act.sourceId);
    const srcLabel = src?.name || act.description || act.actionType;

    if (act.actionType === "END_TURN" && act.action >= 0) {
      pushAction(act.action, "End Turn", src, act.actionType);
      continue;
    }

    if (act.targetKeyToActions && act.targetKeyToActions.length > 0) {
      // Collapse duplicate battlefield placement indices for the same untargeted summon so buttons stay concise
      let addedUntargetedSummon = false;
      for (const pair of act.targetKeyToActions) {
        if (pair.target <= 0 && act.actionType === "SUMMON") {
          if (addedUntargetedSummon) continue;
          addedUntargetedSummon = true;
          pushAction(pair.action, `Play ${srcLabel}`, src, act.actionType);
        } else {
          const tgt = entityById.get(pair.target);
          const tgtLabel = tgt
            ? `${tgt.name}${tgt.owner === 1 ? " (Enemy)" : " (Friendly)"}`
            : pair.friendlyBattlefieldIndex >= 0
            ? `Slot ${pair.friendlyBattlefieldIndex + 1}`
            : `Target #${pair.target}`;
          const verb = act.actionType === "PHYSICAL_ATTACK" ? "Attack" : `Play ${srcLabel} →`;
          pushAction(
            pair.action,
            act.actionType === "PHYSICAL_ATTACK"
              ? `${srcLabel}: ${verb} ${tgtLabel}`
              : `${verb} ${tgtLabel}`,
            src,
            act.actionType
          );
        }
      }
    }

    if (act.choices && act.choices.length > 0) {
      for (const choice of act.choices) {
        if (choice.targetKeyToActions && choice.targetKeyToActions.length > 0) {
          for (const pair of choice.targetKeyToActions) {
            const tgt = entityById.get(pair.target);
            pushAction(
              pair.action,
              `${choice.description || srcLabel}${tgt ? ` → ${tgt.name}` : ""}`,
              src,
              choice.actionType
            );
          }
        } else if (choice.action >= 0) {
          pushAction(choice.action, choice.description || srcLabel, src, choice.actionType);
        }
      }
    }

    if (act.action >= 0) {
      const label =
        act.actionType === "SPELL" || act.actionType === "EQUIP_WEAPON" || act.actionType === "SUMMON"
          ? `Play ${srcLabel}`
          : act.actionType === "HERO_POWER"
          ? `Hero Power: ${srcLabel}`
          : act.description || `Use ${srcLabel}`;
      pushAction(act.action, label, src, act.actionType);
    }
  }

  return out.sort((a, b) => {
    if (a.isSharedCardAction !== b.isSharedCardAction) {
      return a.isSharedCardAction ? -1 : 1;
    }
    if (a.isEndTurn !== b.isEndTurn) {
      return a.isEndTurn ? 1 : -1;
    }
    return a.actionIndex - b.actionIndex;
  });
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
  const [matchSnapshot, setMatchSnapshot] = useState<PlayableMatchSnapshot | null>(null);
  const [startingMatch, setStartingMatch] = useState(false);
  const [executingAction, setExecutingAction] = useState(false);
  const [showWebGlCanvas, setShowWebGlCanvas] = useState(false);
  const [editingBusy, setEditingBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const entities = useMemo(
    () => matchSnapshot?.gameState?.entities ?? [],
    [matchSnapshot?.gameState?.entities]
  );

  const actionButtons = useMemo(
    () => flattenPlayableActions(matchSnapshot?.actions?.all, entities, cardId),
    [matchSnapshot?.actions?.all, entities, cardId]
  );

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

  const handleTryCard = async () => {
    setStartingMatch(true);
    setActionError(null);
    try {
      const res = await fetch("/api/authoring/share-play", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "start_shared_match",
          projectId,
          cardKey: cardId,
        }),
      });
      const json = (await res.json()) as { match?: PlayableMatchSnapshot; error?: string };
      if (!res.ok || !json.match) {
        setActionError(json.error || "Unable to launch playable draft match.");
        return;
      }
      setMatchSnapshot(json.match);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setStartingMatch(false);
    }
  };

  const handlePerformMatchAction = async (actionIndex: number) => {
    if (!matchSnapshot || executingAction) return;
    setExecutingAction(true);
    setActionError(null);
    try {
      const res = await fetch("/api/authoring/share-play", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "play_action",
          sessionId: matchSnapshot.sessionId,
          playerSecret: matchSnapshot.playerSecret,
          actionIndex,
        }),
      });
      const json = (await res.json()) as { match?: PlayableMatchSnapshot; error?: string };
      if (!res.ok || !json.match) {
        setActionError(json.error || "Action failed.");
        return;
      }
      setMatchSnapshot(json.match);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setExecutingAction(false);
    }
  };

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

  const handleStartUnityEmbedMatch = async (): Promise<AuthoringLiveSession | null> => {
    let snap = matchSnapshot;
    if (!snap) {
      const res = await fetch("/api/authoring/share-play", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "start_shared_match",
          projectId,
          cardKey: cardId,
        }),
      });
      const json = (await res.json()) as { match?: PlayableMatchSnapshot };
      if (res.ok && json.match) {
        snap = json.match;
        setMatchSnapshot(snap);
      }
    }
    if (!snap) return null;
    return {
      id: snap.sessionId,
      projectId: projectId || `catalog-${cardId}`,
      activeRevisionId: snap.activeRevisionId || `rev-${revisionNumber}`,
      serverGameId: snap.gameId,
      playerKey: snap.playerKey,
      playerSecret: snap.playerSecret,
      mode: "BOT",
      controlledPlayerMask: 1,
      status: "ACTIVE",
      updatedAt: new Date().toISOString(),
    };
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

  const localPlayerEntity = entities.find((e) => e.entityType === "PLAYER" && e.owner === 0);
  const localHero = entities.find(
    (e) => (e.entityType === "HERO" || e.cardType === "HERO") && e.owner === 0 && e.location?.zone === "HERO"
  );
  const enemyHero = entities.find(
    (e) => (e.entityType === "HERO" || e.cardType === "HERO") && e.owner === 1 && e.location?.zone === "HERO"
  );
  const playerHand = entities
    .filter((e) => e.owner === 0 && e.location?.zone === "HAND")
    .sort((a, b) => (a.location?.index ?? 0) - (b.location?.index ?? 0));
  const playerBoard = entities
    .filter((e) => e.owner === 0 && e.location?.zone === "BATTLEFIELD")
    .sort((a, b) => (a.location?.index ?? 0) - (b.location?.index ?? 0));
  const enemyBoard = entities
    .filter((e) => e.owner === 1 && e.location?.zone === "BATTLEFIELD")
    .sort((a, b) => (a.location?.index ?? 0) - (b.location?.index ?? 0));

  const currentMana = localPlayerEntity?.mana ?? localHero?.mana ?? 1;
  const currentMaxMana = localPlayerEntity?.maxMana ?? localHero?.maxMana ?? 1;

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
                  data-testid="try-shared-card-btn"
                  disabled={startingMatch}
                  onClick={() => void handleTryCard()}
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
                  {startingMatch
                    ? "Starting Match…"
                    : matchSnapshot
                    ? "Restart Try Match"
                    : "Try This Card"}
                </button>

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

          {/* Live Playable Draft Match Arena */}
          {matchSnapshot && (
            <div
              data-testid="shared-playable-match-arena"
              style={{
                marginTop: 24,
                background: "#131628",
                border: "1px solid #303864",
                borderRadius: 12,
                padding: 22,
                display: "flex",
                flexDirection: "column",
                gap: 16,
              }}
            >
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  borderBottom: "1px solid #252b4d",
                  paddingBottom: 12,
                }}
              >
                <div>
                  <strong style={{ fontSize: 16 }}>
                    Live Draft Playtest • Turn {matchSnapshot.turnNumber}
                  </strong>
                  <div style={{ fontSize: 12, opacity: 0.78 }}>
                    Game #{matchSnapshot.gameId} •{" "}
                    {matchSnapshot.gameOver
                      ? matchSnapshot.gameOver.localPlayerWon
                        ? "Victory!"
                        : "Defeat"
                      : matchSnapshot.summary || "Your turn — play your shared card or end turn"}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setShowWebGlCanvas((v) => !v)}
                  style={{
                    padding: "6px 12px",
                    borderRadius: 6,
                    background: "#1e2442",
                    border: "1px solid #3d477a",
                    color: "#d9e2ff",
                    fontSize: 12,
                    cursor: "pointer",
                  }}
                >
                  {showWebGlCanvas ? "Hide Unity 3D Canvas" : "Open Unity 3D Canvas"}
                </button>
              </div>

              {/* Heroes & Mana */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                  gap: 12,
                }}
              >
                <div
                  data-testid="playable-enemy-hero"
                  style={{
                    background: "#1c1729",
                    border: "1px solid #4d2e46",
                    borderRadius: 8,
                    padding: 12,
                  }}
                >
                  <div style={{ fontSize: 11, color: "#f39bb2", fontWeight: 700 }}>
                    OPPONENT HERO
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 700, marginTop: 2 }}>
                    {enemyHero?.name || "Opponent"}
                  </div>
                  <div style={{ fontSize: 13, marginTop: 4 }}>
                    HP: <strong>{enemyHero?.hp ?? 30}</strong>
                    {(enemyHero?.armor ?? 0) > 0 ? ` (+${enemyHero?.armor} Armor)` : ""}
                  </div>
                </div>

                <div
                  data-testid="playable-local-hero"
                  style={{
                    background: "#16242c",
                    border: "1px solid #2f6b5a",
                    borderRadius: 8,
                    padding: 12,
                  }}
                >
                  <div style={{ fontSize: 11, color: "#8ef0c0", fontWeight: 700 }}>YOUR HERO</div>
                  <div style={{ fontSize: 15, fontWeight: 700, marginTop: 2 }}>
                    {localHero?.name || "Player"}
                  </div>
                  <div style={{ fontSize: 13, marginTop: 4 }}>
                    HP: <strong>{localHero?.hp ?? 30}</strong>
                    {(localHero?.armor ?? 0) > 0 ? ` (+${localHero?.armor} Armor)` : ""} • Mana:{" "}
                    <strong>
                      {currentMana}/{currentMaxMana}
                    </strong>
                  </div>
                </div>
              </div>

              {/* Battlefield Minions */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr",
                  gap: 10,
                  background: "#0e101f",
                  border: "1px solid #252b4d",
                  borderRadius: 8,
                  padding: 12,
                }}
              >
                <div>
                  <div style={{ fontSize: 11, opacity: 0.7, marginBottom: 6 }}>
                    Opponent Battlefield ({enemyBoard.length})
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {enemyBoard.length === 0 ? (
                      <span style={{ fontSize: 12, opacity: 0.5 }}>Empty</span>
                    ) : (
                      enemyBoard.map((m) => (
                        <div
                          key={m.id}
                          data-testid={`enemy-minion-${m.cardId}`}
                          style={{
                            padding: "6px 10px",
                            borderRadius: 6,
                            background: "#261a2c",
                            border: "1px solid #59365c",
                            fontSize: 12,
                          }}
                        >
                          <strong>{m.name}</strong> ({m.attack ?? 0}/{m.hp ?? 0})
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div style={{ borderTop: "1px solid #1e2340", paddingTop: 8 }}>
                  <div style={{ fontSize: 11, opacity: 0.7, marginBottom: 6 }}>
                    Your Battlefield ({playerBoard.length})
                  </div>
                  <div
                    data-testid="playable-local-board"
                    style={{ display: "flex", flexWrap: "wrap", gap: 8 }}
                  >
                    {playerBoard.length === 0 ? (
                      <span style={{ fontSize: 12, opacity: 0.5 }}>No minions on board yet</span>
                    ) : (
                      playerBoard.map((m) => (
                        <div
                          key={m.id}
                          data-testid={`local-minion-${m.cardId}`}
                          style={{
                            padding: "6px 10px",
                            borderRadius: 6,
                            background: m.cardId === cardId ? "#1e3d33" : "#1a223b",
                            border:
                              m.cardId === cardId
                                ? "1px solid #57c994"
                                : "1px solid #384475",
                            fontSize: 12,
                          }}
                        >
                          <strong>{m.name}</strong> ({m.attack ?? 0}/{m.hp ?? 0})
                          {m.taunt ? " • Guard" : ""}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>

              {/* Player Hand */}
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                  Your Hand ({playerHand.length})
                </div>
                <div
                  data-testid="playable-local-hand"
                  style={{ display: "flex", flexWrap: "wrap", gap: 8 }}
                >
                  {playerHand.map((c) => (
                    <div
                      key={c.id}
                      data-testid={`hand-card-${c.cardId}`}
                      style={{
                        padding: "8px 12px",
                        borderRadius: 7,
                        background: c.cardId === cardId ? "#233b32" : "#1a1e36",
                        border:
                          c.cardId === cardId ? "2px solid #fab982" : "1px solid #313863",
                        fontSize: 12,
                        maxWidth: 220,
                      }}
                    >
                      <div style={{ fontWeight: 700 }}>
                        [{c.manaCost ?? c.baseManaCost ?? 0}] {c.name}
                      </div>
                      {c.description && (
                        <div style={{ fontSize: 11, opacity: 0.8, marginTop: 2 }}>
                          {c.description}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* One-Click/Tap Legal Engine Actions */}
              {!matchSnapshot.gameOver && (
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                    Legal Actions
                  </div>
                  <div
                    data-testid="playable-legal-actions"
                    style={{ display: "flex", flexWrap: "wrap", gap: 8 }}
                  >
                    {actionButtons.map((btn) => (
                      <button
                        key={btn.actionIndex}
                        type="button"
                        disabled={executingAction}
                        data-testid={
                          btn.isSharedCardAction
                            ? "play-shared-card-action-btn"
                            : btn.isEndTurn
                            ? "end-turn-action-btn"
                            : `match-action-btn-${btn.actionIndex}`
                        }
                        onClick={() => void handlePerformMatchAction(btn.actionIndex)}
                        style={{
                          padding: "8px 14px",
                          borderRadius: 6,
                          background: btn.isSharedCardAction
                            ? "#2a6f4e"
                            : btn.isEndTurn
                            ? "#3b2c4e"
                            : "#222846",
                          border: btn.isSharedCardAction
                            ? "1px solid #5ee0a4"
                            : "1px solid #454f85",
                          color: "#fff",
                          fontWeight: btn.isSharedCardAction ? 700 : 600,
                          fontSize: 13,
                          cursor: "pointer",
                        }}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {showWebGlCanvas && (
                <div style={{ height: 560, marginTop: 8 }}>
                  <UnityAuthoringEmbed
                    projectId={projectId || `try-${cardId}`}
                    revisionId={`share-${cardId}-r${revisionNumber}`}
                    cardsMap={cardsMap}
                    selectedCardKey={cardId}
                    initialMode="live_match"
                    onStartMatch={handleStartUnityEmbedMatch}
                  />
                </div>
              )}
            </div>
          )}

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
