import { useApolloClient, useMutation, useQuery } from "@apollo/client/react";
import { FiShare } from "@react-icons/all-files/fi/FiShare";
import { FiX } from "@react-icons/all-files/fi/FiX";
import { Buffer } from "buffer";
import { signIn, useSession } from "next-auth/react";
import Link from "next/link";
import { useRouter } from "next/router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AuthoringProjectDocument,
  CommitAuthoringProjectPatchDocument,
  RunAuthoringSandboxTestsDocument,
  UploadAuthoringArtDocument,
} from "../../__generated__/client";
import { ArtReviewBar, ArtReviewProvider } from "../../components/authoring/ArtReview";
import navigation from "../../components/authoring/AuthoringNavigation.module.css";
import CardScriptEditor from "../../components/authoring/CardScriptEditor";
import { ChatTools, ShareConversationDialog } from "../../components/authoring/ChatControls";
import ChatPane from "../../components/authoring/ChatPane";
import CodeMirrorEditor, {
  SideBySideCardDiff,
} from "../../components/authoring/CodeMirrorEditor";
import type { AuthoringChatThreadSummary } from "../../components/authoring/ConversationSwitcherBar";
import { useConversationHistory } from "../../components/authoring/ConversationWorkspace";
import { CurrentCards } from "../../components/authoring/DeckReply";
import LargeCardPreview from "../../components/authoring/LargeCardPreview";
import ParticleTimelineEditor from "../../components/authoring/ParticleTimelineEditor";
import PixelCanvasEditor from "../../components/authoring/PixelCanvasEditor";
import SpreadsheetBulkEditor from "../../components/authoring/SpreadsheetBulkEditor";
import Studio from "../../components/authoring/Studio.module.css";
import StyleSheetBatchPanel from "../../components/authoring/StyleSheetBatchPanel";
import TestReply from "../../components/authoring/TestReply";
import UnityAuthoringEmbed, {
  dispatchUnityBridgeCommand,
  type SideCanvasDockMode,
  type UnityAuthoringCanvasHandle,
  type UnityAuthoringMode,
} from "../../components/authoring/UnityAuthoringEmbed";
import {
  broadcastAuthoringProjectUpdate,
  useAuthoringProjectSync,
} from "../../components/authoring/useAuthoringProjectSync";
import Seo from "../../components/seo";
import { readAsepriteDocument } from "../../lib/aseprite-codec";
import { assignCardArt, contentAddressedArtHash } from "../../lib/assigned-card-art";
import { sanitizeWorkshopErrorText } from "../../lib/authoring-error-display";
import {
  executeProjectActionGql,
  hydrateAuthoringProjectFromGql,
  hydrateAuthoringRevisionFromGql,
} from "../../lib/authoring-graphql-workspace";
import type {
  ArtVariationBadgeEntry,
  AuthoringCardEntry,
  AuthoringGameSnapshot,
  AuthoringLiveSession,
  AuthoringProject,
  AuthoringRevision,
  CardsMap,
  InlineSpriteSheetSpec,
  LiveSessionMode,
  RevisionConflictPayload,
  SandboxValidationReport,
  SnapshotCompatibilityMode,
  TestsMap,
} from "../../lib/authoring-types";
import { validateAndNormalizeCardDesc } from "../../lib/card-consistency";
import { revisionCards } from "../../lib/revision-cards";
import { actionFailure } from "../../lib/workshop-client-error";

const studio = Studio;

type RightWorkspaceTab =
  | "script"
  | "inspector"
  | "spreadsheet"
  | "pixel_vfx"
  | "play_webgl"
  | "tests_revisions";

const AuthoringWorkspacePage: React.FC = () => {
  const router = useRouter();
  const apolloClient = useApolloClient();
  const projectId =
    typeof router.query.projectId === "string" ? router.query.projectId : "";
  const { data: session, status: sessionStatus } = useSession();
  const accessToken = (session?.token?.accessToken as string | undefined) ?? "";
  const isFullAuthenticatedUser = Boolean(
    accessToken && sessionStatus === "authenticated" && !session?.token?.isGuest
  );

  const [project, setProject] = useState<
    (AuthoringProject & { threads?: AuthoringChatThreadSummary[] }) | null
  >(null);
  const [snapshots, setSnapshots] = useState<AuthoringGameSnapshot[]>([]);
  const [previewMode, setPreviewMode] = useState<UnityAuthoringMode>("card_preview");
  const [widgetOpen, setWidgetOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<RightWorkspaceTab>("inspector");
  const [sideCanvasPreference, setSideCanvasPreference] = useState<
    "docked" | "collapsed"
  >("docked");
  const webglCanvasRef = useRef<UnityAuthoringCanvasHandle>(null);
  const conversations = useConversationHistory();
  const _buildId =
    typeof router.query.buildId === "string" ? router.query.buildId : undefined;
  const requestedThread =
    typeof router.query.threadId === "string" ? router.query.threadId : "";
  const [selectedCardKey, setSelectedCardKey] = useState<string>("");
  const [_jsonDraft, setJsonDraft] = useState<string>("");
  const [_jsonError, setJsonError] = useState<string | null>(null);
  const [chatPrefill, setChatPrefill] = useState<string | null>(null);

  const [artGallery, setArtGallery] = useState<ArtVariationBadgeEntry[]>([]);
  const [lockedStyleSheetHash, setLockedStyleSheetHash] = useState<string>("");
  const [dimetric2to1View, setDimetric2to1View] = useState<boolean>(false);
  const [exportedSheets, setExportedSheets] = useState<InlineSpriteSheetSpec[]>([]);
  const [particleJsonText, setParticleJsonText] = useState("");

  const [testLanguage, setTestLanguage] = useState<"GROOVY" | "JAVA">("GROOVY");
  const [testSource, setTestSource] = useState<string>(
    `runGym { ctx, player, opponent ->\n  def card = receiveCard(ctx, player, "minion_beetle_knight")\n  playCard(ctx, player, card)\n  assert player.minions.size() >= 1\n}`
  );
  const [sandboxReport, setSandboxReport] = useState<SandboxValidationReport | null>(
    null
  );
  const [runningTests, setRunningTests] = useState(false);
  const [activeConflict, setActiveConflict] =
    useState<RevisionConflictPayload | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [submittingTreasure, setSubmittingTreasure] = useState(false);

  const requestedCardQuery =
    typeof router.query.card === "string" ? router.query.card : "";

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      window.crossOriginIsolated ||
      /jsdom/i.test(window.navigator?.userAgent ?? "")
    ) {
      return;
    }
    try {
      const key = "ss-coi-reload";
      if (window.sessionStorage.getItem(key) === window.location.pathname) return;
      window.sessionStorage.setItem(key, window.location.pathname);
    } catch {
      return;
    }
    window.location.reload();
  }, []);

  const hydrateLoadedProject = useCallback(
    (
      loadedProject: AuthoringProject & { threads?: AuthoringChatThreadSummary[] },
      loadedSnapshots: AuthoringGameSnapshot[] = []
    ) => {
      setLoadError(null);
      setProject(loadedProject);
      const selectedThread = requestedThread
        ? loadedProject.threads?.find((thread) => thread.id === requestedThread)
        : loadedProject.chatThread;
      const nextBadges = Object.values(
        selectedThread?.generationContextJson?.badges ?? {}
      );
      if (nextBadges.length > 0) {
        setArtGallery((prev) => {
          const map = new Map<string, ArtVariationBadgeEntry>();
          for (const item of nextBadges) map.set(item.badge, item);
          for (const item of prev) {
            if (!map.has(item.badge)) map.set(item.badge, item);
          }
          return [...map.values()];
        });
      }
      setSnapshots(loadedSnapshots);
      if (loadedProject.defaultStyleSheetArtHash) {
        setLockedStyleSheetHash(loadedProject.defaultStyleSheetArtHash);
      }
      const keys = Object.keys(
        revisionCards(loadedProject.headRevision?.cardsMap, true)
      );
      if (keys.length > 0) {
        setSelectedCardKey((prev) => {
          if (requestedCardQuery && keys.includes(requestedCardQuery)) {
            return requestedCardQuery;
          }
          return prev && keys.includes(prev) ? prev : keys[0];
        });
      }
    },
    [requestedCardQuery, requestedThread]
  );

  const skipProjectQuery = !projectId || sessionStatus === "loading";
  const {
    data: projectQueryData,
    loading: projectQueryLoading,
    error: projectQueryError,
    refetch: refetchProjectQuery,
  } = useQuery(AuthoringProjectDocument, {
    variables: { projectId },
    skip: skipProjectQuery,
    fetchPolicy: "cache-and-network",
  });

  const [commitPatchMut] = useMutation(CommitAuthoringProjectPatchDocument);
  const [uploadArtMut] = useMutation(UploadAuthoringArtDocument);
  const [runSandboxTestsMut] = useMutation(RunAuthoringSandboxTestsDocument);

  useEffect(() => {
    setArtGallery([]);
  }, [projectId]);

  useEffect(() => {
    if (skipProjectQuery) return;
    if (projectQueryError) {
      const msg = projectQueryError.message || "";
      setLoadError(
        /UNAUTHENTICATED|Sign in/i.test(msg)
          ? "Sign in is required to open this authoring project."
          : "Project not found or you do not have permission to access it."
      );
      return;
    }
    if (projectQueryData) {
      if (!projectQueryData.authoringProject) {
        if (!projectQueryLoading) {
          setLoadError(
            sessionStatus === "unauthenticated"
              ? "Sign in is required to open this authoring project."
              : "Project not found or you do not have permission to access it."
          );
        }
        return;
      }
      const hydrated = hydrateAuthoringProjectFromGql(
        projectQueryData.authoringProject
      );
      if (hydrated) {
        hydrateLoadedProject(hydrated.project, hydrated.snapshots);
      }
    }
  }, [
    hydrateLoadedProject,
    projectQueryData,
    projectQueryError,
    projectQueryLoading,
    sessionStatus,
    skipProjectQuery,
  ]);

  const loadProject = useCallback(async () => {
    if (!projectId || sessionStatus === "loading") return;
    try {
      const res = await refetchProjectQuery({ projectId });
      const hydrated = hydrateAuthoringProjectFromGql(res.data?.authoringProject);
      if (hydrated) {
        hydrateLoadedProject(hydrated.project, hydrated.snapshots);
      }
    } catch {
      // Errors handled by projectQueryError effect
    }
  }, [hydrateLoadedProject, projectId, refetchProjectQuery, sessionStatus]);

  const cardsMap: CardsMap = useMemo(
    () => revisionCards(project?.headRevision?.cardsMap, true),
    [project?.headRevision?.cardsMap]
  );

  const activeEntry: AuthoringCardEntry | undefined = selectedCardKey
    ? cardsMap[selectedCardKey]
    : undefined;

  const savedSource = activeEntry?.asepriteBase64;
  const assignedArt =
    contentAddressedArtHash(activeEntry?.cardDesc.art?.sprite?.named) ??
    contentAddressedArtHash(activeEntry?.artHash);
  const restoredArt = useMemo(() => {
    if (!savedSource) return {};
    try {
      return { document: readAsepriteDocument(Buffer.from(savedSource, "base64")) };
    } catch {
      return { error: "This card’s saved Aseprite document could not be opened." };
    }
  }, [savedSource]);

  useEffect(() => {
    setParticleJsonText(activeEntry?.cardDesc.art?.particleHierarchyJson ?? "");
  }, [projectId, selectedCardKey, activeEntry?.cardDesc.art?.particleHierarchyJson]);

  useEffect(() => {
    setExportedSheets([]);
  }, [projectId, selectedCardKey]);

  useEffect(() => {
    if (activeEntry) {
      setJsonDraft(JSON.stringify(activeEntry.cardDesc, null, 2));
      setJsonError(null);
    }
  }, [selectedCardKey, project?.headRevisionId]);

  const applyNewRevision = useCallback(
    (revision: AuthoringRevision) => {
      setProject((prev) =>
        prev
          ? {
              ...prev,
              headRevisionId: revision.id,
              headRevision: revision,
              revisions: [
                revision,
                ...(prev.revisions ?? []).filter((r) => r.id !== revision.id),
              ],
            }
          : prev
      );
      setActiveConflict(null);
      if (projectId) {
        broadcastAuthoringProjectUpdate(projectId, revision.id);
      }
    },
    [projectId]
  );

  const requestedBelongs =
    project?.chatThread?.id === requestedThread ||
    project?.threads?.some((thread) => thread.id === requestedThread) ||
    conversations?.threads.some(
      (thread) => thread.id === requestedThread && thread.projectId === projectId
    );
  const resolvedThreadId = requestedThread
    ? requestedBelongs
      ? requestedThread
      : ""
    : project?.chatThread?.id ?? "";

  useEffect(() => {
    if (
      !router.isReady ||
      requestedThread ||
      !project?.chatThread?.id ||
      project.id !== projectId
    ) {
      return;
    }
    const query = { ...router.query };
    delete query.folder;
    void router
      .replace(
        {
          pathname: router.pathname,
          query: { ...query, threadId: project.chatThread.id },
        },
        undefined,
        { shallow: true, scroll: false }
      )
      .catch((cause) => {
        if (!cause?.cancelled) setLoadError("Could not open the conversation.");
      });
  }, [router, requestedThread, project?.chatThread?.id, projectId]);

  const _syncState = useAuthoringProjectSync({
    projectId,
    threadId: resolvedThreadId || null,
    headRevisionId: project?.headRevisionId ?? null,
    accessToken,
    enabled: Boolean(projectId && project),
    onRemoteRevisionDetected: () => {
      void loadProject();
    },
  });

  const commitActiveCardUpdate = async (
    nextDesc: AuthoringCardEntry["cardDesc"],
    summary: string,
    assignedArtHash?: string,
    targetKey = selectedCardKey
  ) => {
    if (!project || !targetKey) return;
    const check = validateAndNormalizeCardDesc(targetKey, nextDesc);
    const nextMap: CardsMap = {
      ...project.headRevision?.cardsMap,
      [targetKey]: {
        ...(cardsMap[targetKey] ?? { cardKey: targetKey }),
        cardKey: targetKey,
        cardDesc: check.normalizedCardDesc,
      },
    };

    if (assignedArtHash) {
      nextMap[targetKey] = assignCardArt(nextMap[targetKey], assignedArtHash);
    }

    try {
      const res = await commitPatchMut({
        variables: {
          input: {
            projectId: project.id,
            expectedBaseRevisionId: project.headRevisionId,
            proposedCardsMapJson: JSON.stringify(nextMap),
            ...(assignedArtHash
              ? {
                  artAssignmentsJson: JSON.stringify([
                    {
                      cardKey: targetKey,
                      url: artGallery.find((item) => item.sha256 === assignedArtHash)
                        ?.artUrl,
                    },
                  ]),
                }
              : {}),
            summary,
          },
        },
      });
      const out = res.data?.commitAuthoringProjectPatch;
      if (out && !out.ok && out.conflictJson) {
        setActiveConflict(JSON.parse(out.conflictJson) as RevisionConflictPayload);
        setActiveTab("tests_revisions");
        return;
      }
      const nextRev = hydrateAuthoringRevisionFromGql(out?.revision);
      if (out?.ok && nextRev) {
        applyNewRevision(nextRev);
        setStatusBanner(
          `Saved Rev #${nextRev.revisionNumber}` +
            (check.warnings.length ? ` (${check.warnings[0]})` : "")
        );
      }
    } catch (err) {
      setStatusBanner(
        sanitizeWorkshopErrorText(
          err instanceof Error ? err.message : "Could not save project update."
        )
      );
    }
  };

  const handleAssignArtBadge = async (badgeEntry: ArtVariationBadgeEntry) => {
    const key = badgeEntry.cardKey ?? selectedCardKey;
    const entry = cardsMap[key];
    if (!entry) return;
    await commitActiveCardUpdate(
      entry.cardDesc,
      `Assigned art badge ${badgeEntry.badge} to ${key}`,
      badgeEntry.sha256,
      key
    );
  };

  const handleRunSandboxTests = async () => {
    if (!project) return;
    setRunningTests(true);
    try {
      const testsMap: TestsMap = {
        ...project.headRevision?.testsMap,
        [`custom_${testLanguage.toLowerCase()}_test`]: {
          testKey: `custom_${testLanguage.toLowerCase()}_test`,
          language: testLanguage,
          source: testSource,
        },
      };
      const res = await runSandboxTestsMut({
        variables: {
          projectId: project.id,
          cardsMapJson: JSON.stringify(cardsMap),
          testsMapJson: JSON.stringify(testsMap),
          fuzzGames: 5,
        },
      });
      if (res.data?.runAuthoringSandboxTests) {
        setSandboxReport(
          JSON.parse(res.data.runAuthoringSandboxTests) as SandboxValidationReport
        );
      }
    } finally {
      setRunningTests(false);
    }
  };

  const _blocklyHref = useMemo(() => {
    if (!activeEntry) return "/card-editor";
    return `/card-editor?card=${encodeURIComponent(
      JSON.stringify({
        id: selectedCardKey,
        ...activeEntry.cardDesc,
      })
    )}`;
  }, [activeEntry, selectedCardKey]);

  const _submitTreasure = async () => {
    if (!project || !activeEntry || submittingTreasure) return;
    setSubmittingTreasure(true);
    try {
      const result = await executeProjectActionGql<{
        submission?: { reviewStatus: string };
      }>(apolloClient, "submit_treasure", {
        revisionId: project.headRevisionId,
        cardKey: selectedCardKey,
      });
      if (result.status >= 400 || !result.submission) {
        throw new Error(result.error || "Treasure submission failed");
      }
      setStatusBanner(
        `Treasure review for ${activeEntry.cardDesc.name} is ${result.submission.reviewStatus.toLowerCase()}.`
      );
    } catch (error) {
      setStatusBanner(actionFailure(error, "Treasure submission failed"));
    } finally {
      setSubmittingTreasure(false);
    }
  };

  if (
    loadError ||
    (project && requestedThread && !requestedBelongs && conversations?.ready)
  ) {
    return (
      <div
        data-testid="authoring-project-access-denied"
        style={{
          minHeight: "100vh",
          background: "#0f111d",
          color: "#e9ecf8",
          display: "grid",
          placeItems: "center",
          fontFamily: "system-ui, sans-serif",
          padding: 24,
        }}
      >
        <div
          style={{
            maxWidth: 480,
            background: "#15182b",
            border: "1px solid #3a2b3f",
            borderRadius: 10,
            padding: 24,
            textAlign: "center",
          }}
        >
          <h2 style={{ margin: "0 0 8px", fontSize: 20 }}>Access Restricted</h2>
          <p style={{ margin: "0 0 16px", fontSize: 14, opacity: 0.85 }}>
            {loadError || "This conversation is unavailable in this project."}
          </p>
          <Link
            href="/authoring"
            style={{
              display: "inline-block",
              padding: "8px 16px",
              borderRadius: 6,
              background: "#fab982",
              color: "#131524",
              fontWeight: 700,
              textDecoration: "none",
              fontSize: 13,
            }}
          >
            Back to My Projects
          </Link>
        </div>
      </div>
    );
  }

  if (!projectId || !project || (requestedThread && !resolvedThreadId)) {
    return (
      <div
        style={{
          minHeight: "100vh",
          background: "#0f111d",
          color: "#e9ecf8",
          display: "grid",
          placeItems: "center",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <div>Loading Spellsource Authoring Workspace…</div>
      </div>
    );
  }

  const chatTitle =
    conversations?.threads.find((t) => t.id === resolvedThreadId)?.title ??
    project.threads?.find((t) => t.id === resolvedThreadId)?.title ??
    project.chatThread?.title;
  if (!resolvedThreadId) {
    return <p role="status">Start a new chat to continue authoring.</p>;
  }

  const effectiveDockMode: SideCanvasDockMode =
    activeTab === "play_webgl" ? "maximized" : sideCanvasPreference;

  const handleDockModeChange = (nextMode: SideCanvasDockMode) => {
    if (nextMode === "maximized") {
      setSideCanvasPreference("docked");
      setActiveTab("play_webgl");
    } else if (nextMode === "docked") {
      setSideCanvasPreference("docked");
      if (activeTab === "play_webgl") {
        setActiveTab("inspector");
      }
    } else {
      setSideCanvasPreference("collapsed");
      if (activeTab === "play_webgl") {
        setActiveTab("inspector");
      }
    }
  };

  const tools = (
    <ChatTools
      onChoose={(id) => {
        if (id === "play_webgl" || id === "tests_revisions") {
          setChatPrefill(
            id === "play_webgl"
              ? "Prepare a private playtest with this card."
              : "Write and run a test for this card."
          );
        } else {
          setActiveTab(id);
          setWidgetOpen(true);
        }
      }}
    />
  );

  const widget = (
    <div className={studio.widget}>
      {Object.keys(cardsMap).length > 1 && (
        <select
          aria-label="Current card"
          value={selectedCardKey}
          onChange={(e) => setSelectedCardKey(e.target.value)}
        >
          {Object.entries(cardsMap).map(([key, entry]) => (
            <option key={key} value={key}>
              {entry.cardDesc.name || key}
            </option>
          ))}
        </select>
      )}
      {activeTab === "inspector" && activeEntry && (
        <LargeCardPreview card={activeEntry.cardDesc} entry={activeEntry} />
      )}
      {activeTab === "script" && activeEntry && (
        <CardScriptEditor
          key={projectId + "/" + selectedCardKey}
          projectId={projectId}
          cardKey={selectedCardKey}
          entry={activeEntry}
          revisionId={project.headRevisionId}
          onSaved={loadProject}
        />
      )}
      {activeTab === "spreadsheet" && (
        <SpreadsheetBulkEditor
          projectId={project.id}
          baseRevisionId={project.headRevisionId}
          cardsMap={cardsMap}
          gallery={artGallery}
          onGenerateSetArt={() =>
            setChatPrefill(
              "Generate one sprite for each saved card that needs artwork. Use the cards’ names and descriptions for distinct subjects and keep the set visually consistent. Show the results for review."
            )
          }
          onRevisionCommitted={applyNewRevision}
          onPreviewCardInWebGL={(cardKey) => {
            setSelectedCardKey(cardKey);
            setPreviewMode("card_preview");
            setActiveTab("play_webgl");
          }}
        />
      )}

      {activeTab === "pixel_vfx" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 12,
              alignItems: "center",
              background: "#15182b",
              padding: "10px 12px",
              borderRadius: 8,
              border: "1px solid #2b3154",
              fontSize: 12,
            }}
          >
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                fontWeight: 600,
              }}
            >
              <input
                type="checkbox"
                checked={dimetric2to1View}
                onChange={(e) => setDimetric2to1View(e.target.checked)}
              />
              Use 2:1 dimetric battlefield view
            </label>

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span>2x2 Style-Reference Sheet Lock:</span>
              <input
                type="text"
                value={lockedStyleSheetHash}
                onChange={(e) => setLockedStyleSheetHash(e.target.value)}
                placeholder="A1..An badge or 512x512 style sheet hash"
                style={{
                  width: 220,
                  background: "#0e101d",
                  color: "#fff",
                  border: "1px solid #323861",
                  padding: "3px 8px",
                }}
              />
            </div>

            <button
              type="button"
              onClick={() =>
                setChatPrefill(
                  `Generate 4 flux3-pixel variations for ${
                    activeEntry?.cardDesc.name || selectedCardKey
                  }${dimetric2to1View ? " in 2:1 dimetric view" : ""}`
                )
              }
              style={{
                marginLeft: "auto",
                padding: "4px 12px",
                borderRadius: 5,
                background: "#6b3e26",
                border: "1px solid #fab982",
                color: "#fff",
              }}
            >
              Generate A1..A4 Variations in Chat
            </button>
          </div>

          <StyleSheetBatchPanel
            projectId={project.id}
            defaultStyleSheetArtHash={
              lockedStyleSheetHash || project.defaultStyleSheetArtHash
            }
            defaultPaletteHexes={project.defaultPaletteHexes}
            gallery={artGallery}
            cardsMap={cardsMap}
            onLockStyleConfig={async ({
              defaultStyleSheetArtHash: nextHash,
              defaultPaletteHexes: nextHexes,
            }) => {
              setLockedStyleSheetHash(nextHash);
              const res = await executeProjectActionGql<{
                project?: AuthoringProject;
              }>(apolloClient, "set_style_config", {
                projectId: project.id,
                defaultStyleSheetArtHash: nextHash,
                defaultPaletteHexes: nextHexes,
              });
              if (res.status < 400) {
                if (res.project) {
                  setProject((prev) =>
                    prev
                      ? {
                          ...prev,
                          defaultStyleSheetArtHash:
                            res.project!.defaultStyleSheetArtHash,
                          defaultPaletteHexes: res.project!.defaultPaletteHexes,
                        }
                      : prev
                  );
                }
                setStatusBanner(
                  nextHash
                    ? `Locked 512x512 style sheet (${nextHash.slice(0, 8)}) and 16-color faction palette`
                    : "Updated 16-color faction palette"
                );
              }
            }}
            onBatchGenerateSetArt={(promptTemplate) => {
              setChatPrefill(promptTemplate);
            }}
          />

          {artGallery.length > 0 && (
            <div
              style={{
                background: "#15182b",
                padding: 12,
                borderRadius: 8,
                border: "1px solid #2b3154",
              }}
            >
              <strong style={{ fontSize: 12 }}>
                Generated `A1..An` Variation Contact Sheet Gallery
              </strong>
              <div
                style={{
                  display: "flex",
                  gap: 8,
                  flexWrap: "wrap",
                  marginTop: 8,
                }}
              >
                {artGallery.map((item) => (
                  <div
                    key={item.badge}
                    style={{
                      padding: 8,
                      borderRadius: 6,
                      background: "#0f111d",
                      border: "1px solid #323861",
                      fontSize: 11,
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <img
                      src={item.artUrl}
                      alt={item.prompt}
                      width={64}
                      height={64}
                      loading="lazy"
                      style={{
                        objectFit: "contain",
                        imageRendering: "pixelated",
                      }}
                    />
                    <strong style={{ color: "#fab982" }}>{item.badge}</strong>
                    <span>{item.sha256.slice(0, 8)}</span>
                    <button
                      type="button"
                      disabled={!cardsMap[item.cardKey ?? selectedCardKey]}
                      onClick={() => void handleAssignArtBadge(item)}
                      style={{ fontSize: 11 }}
                    >
                      Assign to {item.cardKey ?? selectedCardKey}
                    </button>
                    <button
                      type="button"
                      onClick={() => setLockedStyleSheetHash(item.sha256)}
                      style={{ fontSize: 11 }}
                    >
                      Lock as Style Ref
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {restoredArt.error ? (
            <p role="alert">{sanitizeWorkshopErrorText(restoredArt.error)}</p>
          ) : (
            <PixelCanvasEditor
              key={JSON.stringify([
                projectId,
                selectedCardKey,
                savedSource,
                assignedArt,
              ])}
              initialDocument={restoredArt.document}
              assignedArtHash={assignedArt}
              cardName={selectedCardKey || "sprite"}
              onSendSelectionToChat={(sel) => {
                setChatPrefill(
                  `Edit region (${sel.rect.x}, ${sel.rect.y}, ${sel.rect.width}x${sel.rect.height}) on frame ${
                    sel.frameIndex + 1
                  } layer "${sel.layerName}" of ${selectedCardKey} via edit_aseprite_asset: `
                );
              }}
              onAssignCardArtPng={async (pngDataUrl, asepriteBytes) => {
                if (!activeEntry || !project) return;
                let assignedSpritePath = pngDataUrl;
                let assignedSha256: string | null = null;
                try {
                  const uploadRes = await uploadArtMut({
                    variables: {
                      projectId: project.id,
                      cardKey: selectedCardKey,
                      pngBase64: pngDataUrl,
                      prompt: `Edited .aseprite 1x PNG for ${selectedCardKey}`,
                    },
                  });
                  const uploaded = uploadRes.data?.uploadAuthoringArt;
                  if (!uploaded) {
                    throw new Error("Failed to upload assigned card art");
                  }
                  assignedSpritePath = uploaded.artUrl;
                  assignedSha256 = uploaded.sha256;
                } catch (err) {
                  setStatusBanner(
                    sanitizeWorkshopErrorText(
                      err instanceof Error
                        ? err.message
                        : "Failed to upload assigned card art"
                    )
                  );
                  return;
                }

                const nextDesc: AuthoringCardEntry["cardDesc"] = {
                  ...activeEntry.cardDesc,
                  art: {
                    ...activeEntry.cardDesc.art,
                    sprite: {
                      ...activeEntry.cardDesc.art?.sprite,
                      named: assignedSpritePath,
                    },
                  },
                };
                const check = validateAndNormalizeCardDesc(
                  selectedCardKey,
                  nextDesc
                );
                const updatedCard: AuthoringCardEntry = {
                  ...activeEntry,
                  cardDesc: check.normalizedCardDesc,
                  asepriteBase64: Buffer.from(asepriteBytes).toString("base64"),
                  ...(assignedSha256 ? { artHash: assignedSha256 } : {}),
                };
                try {
                  const commitRes = await commitPatchMut({
                    variables: {
                      input: {
                        projectId: project.id,
                        expectedBaseRevisionId: project.headRevisionId,
                        proposedCardsMapJson: JSON.stringify({
                          ...project.headRevision?.cardsMap,
                          [selectedCardKey]: updatedCard,
                        }),
                        summary: `Assigned content-addressed art ${assignedSpritePath} to ${selectedCardKey}`,
                      },
                    },
                  });
                  const out = commitRes.data?.commitAuthoringProjectPatch;
                  if (out && !out.ok && out.conflictJson) {
                    setActiveConflict(
                      JSON.parse(out.conflictJson) as RevisionConflictPayload
                    );
                    setActiveTab("tests_revisions");
                  } else {
                    const nextRev = hydrateAuthoringRevisionFromGql(out?.revision);
                    if (out?.ok && nextRev) {
                      applyNewRevision(nextRev);
                      setStatusBanner(
                        `Assigned ${assignedSpritePath} (Rev #${nextRev.revisionNumber})`
                      );
                    }
                  }
                } catch (err) {
                  setStatusBanner(
                    sanitizeWorkshopErrorText(
                      err instanceof Error
                        ? err.message
                        : "Could not save this card’s artwork."
                    )
                  );
                }
              }}
              onExportUnitySpriteSheet={(spec) => {
                setExportedSheets([spec]);
                setStatusBanner(
                  `Exported 50 PPU InlineSpriteSheetSpec (${spec.frameCount} frame(s))`
                );
              }}
            />
          )}

          <ParticleTimelineEditor
            value={particleJsonText}
            exportedSpriteSheets={exportedSheets}
            onChange={(nextJson) => setParticleJsonText(nextJson)}
            onSaveToCard={async (nextJson) => {
              setParticleJsonText(nextJson);
              if (!activeEntry) return;
              await commitActiveCardUpdate(
                {
                  ...activeEntry.cardDesc,
                  art: {
                    ...activeEntry.cardDesc.art,
                    particleHierarchyJson: nextJson,
                  },
                },
                `Attached ParticleHierarchySpec VFX to ${selectedCardKey}`
              );
            }}
            spellCardId={selectedCardKey ?? undefined}
            embedUnity
          />
        </div>
      )}

      {activeTab === "tests_revisions" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {activeConflict && (
            <div
              style={{
                background: "#311822",
                border: "2px solid #e07a5f",
                borderRadius: 8,
                padding: 12,
                fontSize: 12,
              }}
            >
              <strong>
                3-Way Revision Conflict Detected (Base{" "}
                {activeConflict.expectedBaseRevisionId.slice(0, 6)} vs HEAD{" "}
                {activeConflict.actualHeadRevisionId.slice(0, 6)})
              </strong>
              {activeConflict.conflicts.map((c) => (
                <div key={c.cardKey} style={{ marginTop: 8 }}>
                  <div>
                    Card <code>{c.cardKey}</code> overlapping fields:{" "}
                    <strong>{c.conflictingFields.join(", ")}</strong>
                  </div>
                  {c.headCardDesc && c.proposedCardDesc && (
                    <div style={{ marginTop: 6 }}>
                      <SideBySideCardDiff
                        beforeJson={c.headCardDesc}
                        afterJson={c.proposedCardDesc}
                        beforeLabel="Latest HEAD"
                        afterLabel="Your Proposed Edit"
                      />
                    </div>
                  )}
                  <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveConflict(null);
                        void loadProject();
                      }}
                    >
                      Keep Latest HEAD
                    </button>
                    {c.proposedCardDesc && (
                      <button
                        type="button"
                        onClick={async () => {
                          setActiveConflict(null);
                          await loadProject();
                          await commitActiveCardUpdate(
                            c.proposedCardDesc as AuthoringCardEntry["cardDesc"],
                            `Resolved 3-way conflict on ${c.cardKey} with proposed edits`
                          );
                        }}
                      >
                        Force Apply Proposed
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div
            style={{
              background: "#15182b",
              padding: 12,
              borderRadius: 8,
              border: "1px solid #2b3154",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <strong style={{ fontSize: 13 }}>
                Isolated Kubernetes Sandbox JUnit 6 (`TestBase.runGym`) Runner
              </strong>
              <select
                value={testLanguage}
                onChange={(e) =>
                  setTestLanguage(e.target.value as "GROOVY" | "JAVA")
                }
                style={{
                  marginLeft: "auto",
                  background: "#0e101d",
                  color: "#fff",
                  fontSize: 12,
                }}
              >
                <option value="GROOVY">Groovy 4 Script</option>
                <option value="JAVA">Java 25 JUnit 6</option>
              </select>
              <button
                type="button"
                disabled={runningTests}
                onClick={handleRunSandboxTests}
                style={{
                  fontSize: 12,
                  padding: "4px 12px",
                  background: "#2a6f4e",
                  color: "#fff",
                  border: "1px solid #48a97b",
                  borderRadius: 4,
                }}
              >
                {runningTests
                  ? "Running in Sandbox…"
                  : "Run CardValidation + JIT + JUnit"}
              </button>
            </div>

            <CodeMirrorEditor
              value={testSource}
              onChange={setTestSource}
              language={testLanguage === "JAVA" ? "java" : "groovy"}
              height="190px"
              ariaLabel="Sandbox JUnit 6 and Groovy test editor"
            />

            {sandboxReport && <TestReply report={sandboxReport} />}
          </div>

          <div
            style={{
              background: "#15182b",
              padding: 12,
              borderRadius: 8,
              border: "1px solid #2b3154",
            }}
          >
            <strong style={{ fontSize: 13 }}>
              Immutable Append-Only Revision History DAG
            </strong>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                marginTop: 8,
              }}
            >
              {(
                project.revisions ??
                (project.headRevision ? [project.headRevision] : [])
              ).map((rev) => (
                <div
                  key={rev.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "6px 10px",
                    borderRadius: 5,
                    background:
                      rev.id === project.headRevisionId ? "#23294a" : "#101220",
                    fontSize: 12,
                  }}
                >
                  <strong>Rev #{rev.revisionNumber}</strong>
                  <span
                    style={{
                      fontSize: 10,
                      padding: "1px 6px",
                      borderRadius: 8,
                      background: "#2e355c",
                    }}
                  >
                    {rev.source}
                  </span>
                  <span>{rev.summary}</span>
                  <span style={{ marginLeft: "auto", fontSize: 11, opacity: 0.7 }}>
                    {new Date(rev.createdAt).toLocaleTimeString()}
                  </span>
                  {rev.id !== project.headRevisionId && (
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await commitPatchMut({
                          variables: {
                            input: {
                              projectId: project.id,
                              expectedBaseRevisionId: project.headRevisionId,
                              proposedCardsMapJson: JSON.stringify(rev.cardsMap),
                              summary: `Restored state from Rev #${rev.revisionNumber}`,
                            },
                          },
                        });
                        const nextRev = hydrateAuthoringRevisionFromGql(
                          res.data?.commitAuthoringProjectPatch?.revision
                        );
                        if (nextRev) applyNewRevision(nextRev);
                      }}
                      style={{ fontSize: 11 }}
                    >
                      Restore
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === "play_webgl" && (
        <UnityAuthoringEmbed
          ref={webglCanvasRef}
          dockMode={effectiveDockMode}
          onDockModeChange={handleDockModeChange}
          initialMode={previewMode}
          projectId={project.id}
          revisionId={project.headRevisionId}
          cardsMap={cardsMap}
          selectedCardKey={selectedCardKey}
          accessToken={accessToken}
          snapshots={snapshots}
          spriteSheets={exportedSheets}
          particleHierarchyJson={particleJsonText}
          onStartMatch={async (opts: {
            mode: LiveSessionMode;
            fromSnapshotId?: string;
            compatibilityMode?: SnapshotCompatibilityMode;
          }) => {
            const res = await executeProjectActionGql<{
              session?: AuthoringLiveSession | null;
            }>(apolloClient, "start_match", {
              projectId: project.id,
              expectedBaseRevisionId: project.headRevisionId,
              mode: opts.mode,
              fromSnapshotId: opts.fromSnapshotId,
              compatibilityMode: opts.compatibilityMode,
            });
            return res.status < 400 ? (res.session ?? null) : null;
          }}
          onSteerMatch={async (opts) => {
            await executeProjectActionGql(apolloClient, "steer_match", {
              sessionId: opts.sessionId,
              steerAction: opts.action,
              steerPayload: opts.payload,
            });
          }}
          onSaveSnapshot={async (label) => {
            const res = await executeProjectActionGql<{
              snapshot?: AuthoringGameSnapshot;
            }>(apolloClient, "save_snapshot", {
              projectId: project.id,
              expectedBaseRevisionId: project.headRevisionId,
              snapshotLabel: label,
              cardsManifestJson: cardsMap,
            });
            if (res.status < 400 && res.snapshot) {
              setSnapshots((prev) => [res.snapshot!, ...prev]);
            }
          }}
        />
      )}
    </div>
  );

  return (
    <main className={navigation.column}>
      <Seo title={project.title + " | Spellsource Authoring"} />
      <ShareConversationDialog
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        projectId={project.id}
        threadId={resolvedThreadId || project.id}
        title={chatTitle || project.title}
      />
      <ArtReviewProvider
        key={resolvedThreadId}
        projectId={project.id}
        threadId={resolvedThreadId}
        revision={project.headRevisionId}
        onSaved={applyNewRevision}
        enabled={isFullAuthenticatedUser}
      >
        <CurrentCards.Provider value={cardsMap}>
          <ChatPane
            historicalCards={id => id === project.headRevisionId ? undefined
              : revisionCards(project.revisions?.find(revision => revision.id === id)?.cardsMap, true)}
            header={
              <>
                <header className={navigation.header}>
                  <strong>{chatTitle || project.title}</strong>
                  {isFullAuthenticatedUser ? (
                    <button
                      className={navigation.share}
                      onClick={() => {
                        setShareOpen(true);
                      }}
                    >
                      <FiShare />
                      Share
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={navigation.share}
                      onClick={() =>
                        void signIn("keycloak", {
                          callbackUrl:
                            typeof window !== "undefined"
                              ? window.location.href
                              : "/authoring",
                        })
                      }
                    >
                      Sign in
                    </button>
                  )}
                </header>
                <ArtReviewBar />
                {statusBanner && !shareOpen && (
                  <output className={studio.status}>{statusBanner}</output>
                )}
              </>
            }
            projectId={project.id}
            threadId={resolvedThreadId || project.id}
            tools={tools}
            widget={
              widgetOpen ? (
                <>
                  <button
                    className={navigation.iconButton}
                    aria-label="Close tool"
                    onClick={() => setWidgetOpen(false)}
                  >
                    <FiX />
                  </button>
                  {widget}
                </>
              ) : null
            }
            dimetricView={dimetric2to1View}
            prefillPrompt={chatPrefill}
            onPrefillConsumed={() => setChatPrefill(null)}
            onWebglCommands={(cmds) => {
              setSideCanvasPreference("docked");
              for (const cmd of cmds) {
                if (
                  typeof cmd.mode === "string" &&
                  (cmd.mode === "card_preview" ||
                    cmd.mode === "board_preview" ||
                    cmd.mode === "vfx_preview" ||
                    cmd.mode === "live_match")
                ) {
                  setPreviewMode(cmd.mode);
                }
                if (cmd.action === "connect_authoring_match") {
                  setPreviewMode("live_match");
                }
              }
              if (webglCanvasRef.current) {
                webglCanvasRef.current.dispatchBatch(cmds);
              } else {
                for (const cmd of cmds) {
                  dispatchUnityBridgeCommand(cmd);
                }
              }
            }}
            onCardsPatched={() => {
              void loadProject();
            }}
            onAssignArtBadge={(badge) => {
              void handleAssignArtBadge(badge);
            }}
            onDeriveArtBadge={(badge) => {
              setChatPrefill(
                `Generate 4 variations of ${badge.badge}${
                  dimetric2to1View ? " in 2:1 dimetric view" : ""
                }`
              );
            }}
            onArtGridReceived={(items) => {
              setArtGallery((prev) => {
                const existing = new Set(prev.map((p) => p.badge));
                const additions = items.filter((item) => !existing.has(item.badge));
                return additions.length ? [...additions, ...prev] : prev;
              });
            }}
            onRestoreRevision={async (revId) => {
              const target = project.revisions?.find((r) => r.id === revId);
              if (!target) return;
              try {
                const res = await commitPatchMut({
                  variables: {
                    input: {
                      projectId: project.id,
                      expectedBaseRevisionId: project.headRevisionId,
                      restoreRevisionId: target.id,
                    },
                  },
                });
                const out = res.data?.commitAuthoringProjectPatch;
                const nextRev = hydrateAuthoringRevisionFromGql(out?.revision);
                if (out?.ok && nextRev) {
                  applyNewRevision(nextRev);
                } else {
                  setStatusBanner(
                    out?.conflictJson
                      ? "The project changed. Reload before restoring."
                      : "Could not restore that revision."
                  );
                }
              } catch (err) {
                setStatusBanner(
                  sanitizeWorkshopErrorText(
                    err instanceof Error
                      ? err.message
                      : "Could not restore that revision."
                  )
                );
              }
            }}
            onOpenSnapshot={() => {
              setSideCanvasPreference("docked");
              setPreviewMode("live_match");
              setActiveTab("play_webgl");
            }}
          />
        </CurrentCards.Provider>
      </ArtReviewProvider>
    </main>
  );
};

export default function ProjectPage() {
  const router = useRouter();
  return <AuthoringWorkspacePage key={String(router.query.projectId ?? "")} />;
}
