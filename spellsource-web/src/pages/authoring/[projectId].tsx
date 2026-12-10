import Seo from "../../components/seo";
import { assignCardArt, contentAddressedArtHash } from "../../lib/assigned-card-art";
import Link from "next/link";
import { useRouter } from "next/router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { Group, Panel, Separator } from "react-resizable-panels";
import ChatPane from "../../components/authoring/ChatPane";
import type {
  AuthoringChatThreadSummary,
  AuthoringSavedProjectOption,
} from "../../components/authoring/ConversationSwitcherBar";
import CardScriptEditor from "../../components/authoring/CardScriptEditor";
import CodeMirrorEditor, { SideBySideCardDiff } from "../../components/authoring/CodeMirrorEditor";
import { Buffer } from "buffer";
import { readAsepriteDocument } from "../../lib/aseprite-codec";
import ParticleTimelineEditor from "../../components/authoring/ParticleTimelineEditor";
import PixelCanvasEditor from "../../components/authoring/PixelCanvasEditor";
import RogueEncounterBuilder from "../../components/authoring/RogueEncounterBuilder";
import SpreadsheetBulkEditor from "../../components/authoring/SpreadsheetBulkEditor";
import StyleSheetBatchPanel from "../../components/authoring/StyleSheetBatchPanel";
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
import CardDisplay from "../../components/collection/card-display";
import type {
  ArtVariationBadgeEntry,
  AuthoringCardEntry,
  AuthoringGameSnapshot,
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

type RightWorkspaceTab =
  | "script"
  | "inspector"
  | "spreadsheet"
  | "pixel_vfx"
  | "play_webgl"
  | "tests_revisions";

const AuthoringWorkspacePage: React.FC = () => {
  const router = useRouter();
  const projectId = typeof router.query.projectId === "string" ? router.query.projectId : "";
  const { data: session } = useSession();
  const accessToken = (session?.token?.accessToken as string | undefined) ?? "";

  const [project, setProject] = useState<AuthoringProject | null>(null);
  const [snapshots, setSnapshots] = useState<AuthoringGameSnapshot[]>([]);
  const [previewMode, setPreviewMode] = useState<UnityAuthoringMode>("card_preview");
  const [activeTab, setActiveTab] = useState<RightWorkspaceTab>("inspector");
  const [sideCanvasPreference, setSideCanvasPreference] = useState<"docked" | "collapsed">(
    "docked"
  );
  const webglCanvasRef = useRef<UnityAuthoringCanvasHandle>(null);
  const [threads, setThreads] = useState<AuthoringChatThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string>("");
  const [savedProjects, setSavedProjects] = useState<AuthoringSavedProjectOption[]>([]);
  const [selectedCardKey, setSelectedCardKey] = useState<string>("");
  const [jsonDraft, setJsonDraft] = useState<string>("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [availableModels, setAvailableModels] = useState<
    { id: string; label: string; selfHosted: boolean }[]
  >([]);
  const [selectedModelId, setSelectedModelId] = useState<string>("");
  const [chatPrefill, setChatPrefill] = useState<string | null>(null);

  // Pixel Art & VFX Studio State
  const [artGallery, setArtGallery] = useState<ArtVariationBadgeEntry[]>([]);
  const [lockedStyleSheetHash, setLockedStyleSheetHash] = useState<string>("");
  const [dimetric2to1View, setDimetric2to1View] = useState<boolean>(false);
  const [exportedSheets, setExportedSheets] = useState<InlineSpriteSheetSpec[]>([]);
  const [particleJsonText, setParticleJsonText] = useState("");

  // Tests & Revisions State
  const [testLanguage, setTestLanguage] = useState<"GROOVY" | "JAVA">("GROOVY");
  const [testSource, setTestSource] = useState<string>(
    `runGym { ctx, player, opponent ->\n  def card = receiveCard(ctx, player, "minion_beetle_knight")\n  playCard(ctx, player, card)\n  assert player.minions.size() >= 1\n}`
  );
  const [sandboxReport, setSandboxReport] = useState<SandboxValidationReport | null>(null);
  const [runningTests, setRunningTests] = useState(false);
  const [activeConflict, setActiveConflict] = useState<RevisionConflictPayload | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [togglingShare, setTogglingShare] = useState(false);
  const [submittingTreasure, setSubmittingTreasure] = useState(false);
  const [addingToRogueRun, setAddingToRogueRun] = useState(false);

  const requestedCardQuery =
    typeof router.query.card === "string" ? router.query.card : "";

  const loadProject = useCallback(async () => {
    if (!projectId) return;
    const res = await fetch(`/api/authoring/projects?projectId=${encodeURIComponent(projectId)}`);
    if (!res.ok) {
      setLoadError(
        res.status === 401
          ? "Sign in is required to open this authoring project."
          : "Project not found or you do not have permission to access it."
      );
      return;
    }
    setLoadError(null);
    const json = (await res.json()) as {
      project: AuthoringProject & { threads?: AuthoringChatThreadSummary[] };
      snapshots: AuthoringGameSnapshot[];
      threads?: AuthoringChatThreadSummary[];
    };
    setProject(json.project);
    const defaultThreadId = json.project.chatThread?.id ?? json.project.id;
    const initialThreads =
      json.threads ??
      json.project.threads ?? [
        {
          id: defaultThreadId,
          projectId: json.project.id,
          title: "Main Conversation",
          isArchived: false,
        },
      ];
    setThreads((prev) => (prev.length > 0 && prev[0]?.projectId === json.project.id ? prev : initialThreads));
    setActiveThreadId((prev) => prev || defaultThreadId);
    const savedBadges = json.project.chatThread?.generationContextJson?.badges ?? {};
    setArtGallery(live => [
      ...live.filter(item => !savedBadges[item.badge]),
      ...Object.values(savedBadges),
    ]);
    setSnapshots(json.snapshots ?? []);
    if (json.project.defaultStyleSheetArtHash) {
      setLockedStyleSheetHash(json.project.defaultStyleSheetArtHash);
    }
    const keys = Object.keys(json.project.headRevision?.cardsMap ?? {});
    if (keys.length > 0) {
      setSelectedCardKey((prev) => {
        if (requestedCardQuery && keys.includes(requestedCardQuery)) {
          return requestedCardQuery;
        }
        return prev && keys.includes(prev) ? prev : keys[0];
      });
    }
  }, [projectId, requestedCardQuery]);

  useEffect(() => {
    void loadProject();
  }, [loadProject]);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;

    // Fetch saved projects for project switcher
    fetch("/api/authoring/projects")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { projects?: AuthoringProject[] } | null) => {
        if (!cancelled && Array.isArray(d?.projects)) {
          setSavedProjects(
            d!.projects.map((p) => ({ id: p.id, title: p.title, scope: p.scope }))
          );
        }
      })
      .catch(() => undefined);

    // Fetch multi-conversation threads via list_threads action (gracefully falls back to client state)
    fetch("/api/authoring/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        operation: "list_threads",
        action: "list_threads",
        projectId,
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          d: {
            threads?: AuthoringChatThreadSummary[];
            activeThreadId?: string;
          } | null
        ) => {
          if (!cancelled && Array.isArray(d?.threads) && d!.threads.length > 0) {
            setThreads(d!.threads);
            if (d!.activeThreadId) {
              setActiveThreadId(d!.activeThreadId);
            }
          }
        }
      )
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    fetch("/api/authoring/chat")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.models?.length) {
          setAvailableModels(d.models);
          setSelectedModelId(d.models[0].id);
        }
      })
      .catch(() => undefined);
  }, []);

  const cardsMap: CardsMap = useMemo(
    () => project?.headRevision?.cardsMap ?? {},
    [project?.headRevision?.cardsMap]
  );

  const activeEntry: AuthoringCardEntry | undefined = selectedCardKey
    ? cardsMap[selectedCardKey]
    : undefined;

  const savedSource = activeEntry?.asepriteBase64;
  const assignedArt = contentAddressedArtHash(activeEntry?.cardDesc.art?.sprite?.named)
    ?? contentAddressedArtHash(activeEntry?.artHash);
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
              revisions: [revision, ...(prev.revisions ?? []).filter((r) => r.id !== revision.id)],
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

  const resolvedThreadId = activeThreadId || project?.chatThread?.id || project?.id || "";

  const handleSelectThread = useCallback(
    async (nextThreadId: string) => {
      setActiveThreadId(nextThreadId);
      if (!project) return;
      try {
        const res = await fetch("/api/authoring/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            operation: "switch_thread",
            action: "switch_thread",
            projectId: project.id,
            threadId: nextThreadId,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            threads?: AuthoringChatThreadSummary[];
            activeThreadId?: string;
          };
          if (Array.isArray(data.threads) && data.threads.length > 0) {
            setThreads(data.threads);
          }
        }
      } catch {
        // Client-state fallback already updated activeThreadId
      }
    },
    [project]
  );

  const handleCreateThread = useCallback(
    async (requestedTitle?: string) => {
      if (!project) return;
      const fallbackTitle =
        requestedTitle?.trim() || `Conversation ${threads.length + 1}`;
      try {
        const res = await fetch("/api/authoring/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            operation: "create_thread",
            action: "create_thread",
            projectId: project.id,
            title: fallbackTitle,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            thread?: AuthoringChatThreadSummary;
            threads?: AuthoringChatThreadSummary[];
          };
          if (Array.isArray(data.threads) && data.threads.length > 0) {
            setThreads(data.threads);
            if (data.thread?.id) {
              setActiveThreadId(data.thread.id);
              return;
            }
          } else if (data.thread?.id) {
            setThreads((prev) => [...prev, data.thread!]);
            setActiveThreadId(data.thread.id);
            return;
          }
        }
      } catch {
        // Fall through to client-state creation
      }

      const clientThread: AuthoringChatThreadSummary = {
        id: `thread-${project.id}-${Date.now()}`,
        projectId: project.id,
        title: fallbackTitle,
        isArchived: false,
        createdAt: new Date().toISOString(),
      };
      setThreads((prev) => [...prev, clientThread]);
      setActiveThreadId(clientThread.id);
    },
    [project, threads.length]
  );

  const handleRenameThread = useCallback(
    async (targetThreadId: string, nextTitle: string) => {
      setThreads((prev) =>
        prev.map((t) => (t.id === targetThreadId ? { ...t, title: nextTitle } : t))
      );
      if (!project) return;
      try {
        const res = await fetch("/api/authoring/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            operation: "rename_thread",
            action: "rename_thread",
            projectId: project.id,
            threadId: targetThreadId,
            title: nextTitle,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as { threads?: AuthoringChatThreadSummary[] };
          if (Array.isArray(data.threads) && data.threads.length > 0) {
            setThreads(data.threads);
          }
        }
      } catch {
        // Optimistic client rename retained
      }
    },
    [project]
  );

  const handleArchiveThread = useCallback(
    async (targetThreadId: string) => {
      setThreads((prev) => {
        const updated = prev.map((t) =>
          t.id === targetThreadId ? { ...t, isArchived: true } : t
        );
        const remaining = updated.filter((t) => !t.isArchived);
        if (remaining.length === 0) {
          const fresh: AuthoringChatThreadSummary = {
            id: `thread-${project?.id ?? "proj"}-${Date.now()}`,
            projectId: project?.id,
            title: "New Conversation",
            isArchived: false,
          };
          setActiveThreadId(fresh.id);
          return [...updated, fresh];
        }
        if (targetThreadId === resolvedThreadId) {
          setActiveThreadId(remaining[0].id);
        }
        return updated;
      });

      if (!project) return;
      try {
        await fetch("/api/authoring/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            operation: "archive_thread",
            action: "archive_thread",
            projectId: project.id,
            threadId: targetThreadId,
          }),
        });
      } catch {
        // Optimistic client archive retained
      }
    },
    [project, resolvedThreadId]
  );

  const syncState = useAuthoringProjectSync({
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
    assignedArt?: string,
    targetKey = selectedCardKey
  ) => {
    if (!project || !targetKey) return;
    const check = validateAndNormalizeCardDesc(targetKey, nextDesc);
    const nextMap: CardsMap = {
      ...cardsMap,
      [targetKey]: {
        ...(cardsMap[targetKey] ?? { cardKey: targetKey }),
        cardKey: targetKey,
        cardDesc: check.normalizedCardDesc,
      },
    };

    if (assignedArt) nextMap[targetKey] = assignCardArt(nextMap[targetKey], assignedArt);

    const res = await fetch("/api/authoring/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        operation: "commit_patch",
        projectId: project.id,
        expectedBaseRevisionId: project.headRevisionId,
        proposedCardsMap: nextMap,
        summary,
      }),
    });
    const json = await res.json();
    if (res.status === 409 && json.conflict) {
      setActiveConflict(json.conflict);
      setActiveTab("tests_revisions");
      return;
    }
    if (res.ok && json.revision) {
      applyNewRevision(json.revision);
      setStatusBanner(
        `Saved Rev #${json.revision.revisionNumber}` +
          (check.warnings.length ? ` (${check.warnings[0]})` : "")
      );
    }
  };

  const handleAssignArtBadge = async (badgeEntry: ArtVariationBadgeEntry) => {
    const key = badgeEntry.cardKey ?? selectedCardKey;
    const entry = cardsMap[key];
    if (!entry) return;
    await commitActiveCardUpdate(entry.cardDesc, `Assigned art badge ${badgeEntry.badge} to ${key}`, badgeEntry.sha256, key);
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
      const res = await fetch("/api/authoring/sandbox-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          cardsMap,
          testsMap,
          fuzzGames: 5,
        }),
      });
      const json = await res.json();
      if (res.ok && json.report) {
        setSandboxReport(json.report);
      }
    } finally {
      setRunningTests(false);
    }
  };

  const blocklyHref = useMemo(() => {
    if (!activeEntry) return "/card-editor";
    return `/card-editor?card=${encodeURIComponent(
      JSON.stringify({
        id: selectedCardKey,
        ...activeEntry.cardDesc,
      })
    )}`;
  }, [activeEntry, selectedCardKey]);

  const handleToggleProjectSharing = async () => {
    if (!project || togglingShare) return;
    setTogglingShare(true);
    try {
      const nextShared = !project.isShared;
      const res = await fetch("/api/authoring/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "set_sharing",
          projectId: project.id,
          isShared: nextShared,
          sharedCardKey: selectedCardKey || project.sharedCardKey || null,
        }),
      });
      const json = await res.json();
      if (res.ok && json.project) {
        setProject((prev) =>
          prev
            ? {
                ...prev,
                isShared: json.project.isShared,
                sharedCardKey: json.project.sharedCardKey,
              }
            : prev
        );
        setStatusBanner(
          json.project.isShared
            ? `Shared preview enabled for ${selectedCardKey}`
            : "Project sharing disabled (Private)"
        );
      } else if (json.error) {
        setStatusBanner(json.error);
      }
    } finally {
      setTogglingShare(false);
    }
  };

  const submitTreasure = async () => {
    if (!project || !activeEntry || submittingTreasure) return;
    setSubmittingTreasure(true);
    try {
      const res = await fetch("/api/authoring/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "submit_treasure",
          revisionId: project.headRevisionId,
          cardKey: selectedCardKey,
        }),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || "Treasure submission failed");
      setStatusBanner(`Treasure review for ${activeEntry.cardDesc.name} is ${result.submission.reviewStatus.toLowerCase()}.`);
    } catch (error) {
      setStatusBanner(error instanceof Error ? error.message : "Treasure submission failed");
    } finally {
      setSubmittingTreasure(false);
    }
  };

  const handleAddCardToRogueRun = async () => {
    if (!activeEntry || addingToRogueRun) return;
    setAddingToRogueRun(true);
    try {
      const desc = activeEntry.cardDesc;
      const cardType = (desc.type || "MINION").toUpperCase();
      const attack = cardType === "WEAPON" ? (desc.damage ?? 2) : (desc.baseAttack ?? 3);
      const hp = cardType === "WEAPON" ? (desc.durability ?? 2) : (desc.baseHp ?? 4);
      const res = await fetch("/api/authoring/rogue-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "author_card",
          name: desc.name || selectedCardKey,
          cardType,
          manaCost: desc.baseManaCost ?? 3,
          attack,
          hp,
          description: desc.description ?? "",
          artSpriteNamed: desc.art?.sprite?.named ?? null,
        }),
      });
      const json = (await res.json()) as {
        cardId?: string;
        rogueRun?: { id?: string; state?: string };
        error?: string;
      };
      if (res.ok && json.cardId) {
        setStatusBanner(
          `Added "${desc.name || selectedCardKey}" to Rogue Run #${json.rogueRun?.id ?? ""} (${
            json.rogueRun?.state ?? "PRE_MATCH"
          })`
        );
      } else {
        setStatusBanner(json.error || "Could not add card to Rogue Run");
      }
    } finally {
      setAddingToRogueRun(false);
    }
  };

  if (loadError) {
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
          <p style={{ margin: "0 0 16px", fontSize: 14, opacity: 0.85 }}>{loadError}</p>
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

  if (!projectId || !project) {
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

  const isWeapon = (activeEntry?.cardDesc.type ?? "MINION").toUpperCase() === "WEAPON";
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

  return (
    <>
      <Seo title={`${project.title} | Spellsource Authoring`} noindex />

      <div
        style={{
          height: "100vh",
          width: "100vw",
          display: "flex",
          flexDirection: "column",
          background: "#0e101c",
          color: "#e9ecf8",
          overflow: "hidden",
          fontFamily: "system-ui, -apple-system, sans-serif",
        }}
      >
        {/* Workspace Chrome Bar */}
        <header
          style={{
            height: 48,
            padding: "0 14px",
            borderBottom: "1px solid #262b47",
            background: "#141729",
            display: "flex",
            alignItems: "center",
            gap: 12,
            flexShrink: 0,
          }}
        >
          <Link
            href="/authoring"
            style={{
              color: "#fab982",
              textDecoration: "none",
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            ← Projects
          </Link>
          <strong style={{ fontSize: 14 }}>{project.title}</strong>
          <span
            style={{
              fontSize: 10,
              padding: "2px 7px",
              borderRadius: 10,
              background: "#262d52",
              color: "#9ec4f0",
            }}
          >
            {project.scope}
          </span>
          <span style={{ fontSize: 11, opacity: 0.7 }}>
            Rev #{project.headRevision?.revisionNumber ?? 1} ({project.headRevisionId.slice(0, 8)})
          </span>

          {statusBanner && (
            <span style={{ fontSize: 11, color: "#81b29a" }}>{statusBanner}</span>
          )}

          <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
            {availableModels.length > 0 && (
              <select
                value={selectedModelId}
                onChange={(e) => setSelectedModelId(e.target.value)}
                title="Active Server-Side AI SDK Model"
                style={{
                  background: "#0f111d",
                  color: "#fff",
                  border: "1px solid #323861",
                  borderRadius: 4,
                  padding: "3px 8px",
                  fontSize: 12,
                }}
              >
                {availableModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} {m.selfHosted ? "[vLLM]" : "[OpenAI]"}
                  </option>
                ))}
              </select>
            )}

            {selectedCardKey && (
              <>
                <button
                  type="button"
                  data-testid="toggle-share-project-btn"
                  disabled={togglingShare}
                  onClick={() => void handleToggleProjectSharing()}
                  style={{
                    fontSize: 12,
                    padding: "4px 10px",
                    borderRadius: 5,
                    background: project.isShared ? "#2a6f4e" : "#2b2f4c",
                    border: project.isShared ? "1px solid #48a97b" : "1px solid #474e7a",
                    color: "#fff",
                    cursor: "pointer",
                    fontWeight: 600,
                  }}
                >
                  {togglingShare
                    ? "Updating…"
                    : project.isShared
                    ? "Stop sharing project source"
                    : "Share project source and allow forks"}
                </button>

                <Link
                  href={`/try/${encodeURIComponent(selectedCardKey)}?projectId=${encodeURIComponent(
                    project.id
                  )}`}
                  data-testid="open-shared-preview-link"
                  style={{
                    fontSize: 12,
                    padding: "4px 10px",
                    borderRadius: 5,
                    background: "#243b55",
                    border: "1px solid #4a78a8",
                    color: "#fff",
                    textDecoration: "none",
                  }}
                >
                  Open Shared Preview
                </Link>

                {session?.token?.sub === project.ownerSub && (
                  <button
                    type="button"
                    disabled={submittingTreasure}
                    onClick={() => void submitTreasure()}
                    title="Submit this saved card for review as a community Rogue Run treasure"
                  >
                    {submittingTreasure ? "Submitting…" : "Submit treasure for review"}
                  </button>
                )}

                <button
                  type="button"
                  data-testid="add-to-rogue-run-btn"
                  disabled={addingToRogueRun}
                  onClick={() => void handleAddCardToRogueRun()}
                  style={{
                    fontSize: 12,
                    padding: "4px 10px",
                    borderRadius: 5,
                    background: "#3d2b56",
                    border: "1px solid #7c5cd6",
                    color: "#fff",
                    cursor: "pointer",
                    fontWeight: 600,
                  }}
                >
                  {addingToRogueRun ? "Adding to Run…" : "Add to Rogue Run"}
                </button>
              </>
            )}

            <span
              data-testid="authoring-sync-badge"
              style={{
                fontSize: 11,
                padding: "3px 8px",
                borderRadius: 12,
                background: syncState.wsConnected ? "#17332a" : "#1e223d",
                border: `1px solid ${syncState.wsConnected ? "#48a97b" : "#3c4473"}`,
                color: syncState.wsConnected ? "#a8f0c6" : "#cfd5f0",
              }}
              title={`Real-time project sync (${syncState.transport})`}
            >
              {syncState.wsConnected ? "Live WS Sync" : "Multi-Tab Sync"}
            </span>

            <Link
              href={blocklyHref}
              style={{
                fontSize: 12,
                padding: "4px 10px",
                borderRadius: 5,
                background: "#1e223d",
                border: "1px solid #3c4473",
                color: "#e9ecf8",
                textDecoration: "none",
              }}
            >
              Open in Blockly
            </Link>
          </div>
        </header>

        {/* Resizable Split-Pane Body */}
        <div style={{ flex: 1, minHeight: 0 }}>
          <Group orientation="horizontal" id="spellsource-authoring-split">
            {/* LEFT PANE: Conversational Thread */}
            <Panel defaultSize="38%" minSize="22%">
              <ChatPane
                projectId={project.id}
                threadId={resolvedThreadId || project.id}
                threads={threads}
                activeThreadId={resolvedThreadId || project.id}
                onSelectThread={handleSelectThread}
                onCreateThread={handleCreateThread}
                onRenameThread={handleRenameThread}
                onArchiveThread={handleArchiveThread}
                savedProjects={savedProjects}
                activeProjectId={project.id}
                onSelectProject={(nextProjId) => {
                  if (nextProjId && nextProjId !== project.id) {
                    void router.push(`/authoring/${encodeURIComponent(nextProjId)}`);
                  }
                }}
                selectedModelId={selectedModelId}
                dimetricView={dimetric2to1View}
                styleSheetReference={lockedStyleSheetHash.trim()}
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
                    return [...items.filter((i) => !existing.has(i.badge)), ...prev];
                  });
                }}
                onRestoreRevision={async (revId) => {
                  const target = project.revisions?.find((r) => r.id === revId);
                  if (!target) return;
                  const res = await fetch("/api/authoring/projects", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      operation: "commit_patch",
                      projectId: project.id,
                      expectedBaseRevisionId: project.headRevisionId,
                      proposedCardsMap: target.cardsMap,
                      summary: `Restored cards from Rev #${target.revisionNumber}`,
                    }),
                  });
                  const json = await res.json();
                  if (res.ok && json.revision) applyNewRevision(json.revision);
                }}
                onOpenSnapshot={() => {
                  setSideCanvasPreference("docked");
                  setPreviewMode("live_match");
                }}
                onLiveSessionStarted={() => {
                  setSideCanvasPreference("docked");
                  setPreviewMode("live_match");
                }}
              />
            </Panel>

            <Separator
              style={{
                width: 6,
                background: "#1c2038",
                cursor: "col-resize",
                borderLeft: "1px solid #2b3154",
                borderRight: "1px solid #2b3154",
              }}
            />

            {/* RIGHT PANE: 5 Synchronized Workspace Tabs */}
            <Panel defaultSize="62%" minSize="32%">
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  height: "100%",
                  background: "#0f111d",
                }}
              >
                {/* Synchronized Tab Bar + Active Card Selector */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "6px 12px",
                    background: "#15182b",
                    borderBottom: "1px solid #262b47",
                    flexWrap: "wrap",
                  }}
                >
                  {(
                    [
                      ["inspector", "1. Inspector"],
                      ["script", "Card code"],
                      ["spreadsheet", "2. Spreadsheet Bulk Editor"],
                      ["pixel_vfx", "3. Pixel Art & VFX Studio"],
                      ["play_webgl", "4. Play & Preview (Unity WebGL)"],
                      ["tests_revisions", "5. Tests & Revisions"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setActiveTab(id)}
                      style={{
                        padding: "6px 12px",
                        borderRadius: 5,
                        border:
                          activeTab === id ? "1px solid #fab982" : "1px solid transparent",
                        background: activeTab === id ? "#27213d" : "transparent",
                        color: activeTab === id ? "#fab982" : "#cfd5f0",
                        fontSize: 12,
                        fontWeight: activeTab === id ? 600 : 400,
                        cursor: "pointer",
                      }}
                    >
                      {label}
                    </button>
                  ))}

                  <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      type="button"
                      data-testid="workspace-toggle-side-canvas-btn"
                      onClick={() => {
                        if (activeTab === "play_webgl") {
                          setActiveTab("inspector");
                          setSideCanvasPreference("docked");
                        } else {
                          setSideCanvasPreference((prev) =>
                            prev === "docked" ? "collapsed" : "docked"
                          );
                        }
                      }}
                      style={{
                        fontSize: 11,
                        padding: "4px 8px",
                        borderRadius: 4,
                        background:
                          effectiveDockMode === "collapsed" ? "#1c2038" : "#27213d",
                        border:
                          effectiveDockMode === "collapsed"
                            ? "1px solid #3c4473"
                            : "1px solid #fab982",
                        color: effectiveDockMode === "collapsed" ? "#cfd5f0" : "#fab982",
                        cursor: "pointer",
                      }}
                    >
                      {effectiveDockMode === "maximized"
                        ? "Dock Side-Canvas"
                        : effectiveDockMode === "docked"
                        ? "Hide Side-Canvas"
                        : "Show Side-Canvas"}
                    </button>
                    <span style={{ fontSize: 11, opacity: 0.75 }}>Card:</span>
                    <select
                      value={selectedCardKey}
                      onChange={(e) => setSelectedCardKey(e.target.value)}
                      style={{
                        background: "#0f111d",
                        color: "#fff",
                        border: "1px solid #323861",
                        borderRadius: 4,
                        padding: "3px 8px",
                        fontSize: 12,
                      }}
                    >
                      {Object.keys(cardsMap).map((k) => (
                        <option key={k} value={k}>
                          {k} ({cardsMap[k]?.cardDesc.name || k})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Workspace Split Body: Editor Tabs + Persistent Dockable Battlefield Side-Canvas */}
                <div
                  style={{
                    flex: 1,
                    minHeight: 0,
                    display: "flex",
                    flexDirection: effectiveDockMode === "collapsed" ? "column" : "row",
                    overflow: "hidden",
                  }}
                >
                  <div
                    data-testid="workspace-editor-pane"
                    style={{
                      display: activeTab === "play_webgl" ? "none" : "block",
                      flex: "1 1 58%",
                      minWidth: 0,
                      minHeight: 0,
                      overflowY: "auto",
                      padding: 14,
                    }}
                  >
                  {/* TAB 1: INSPECTOR */}
                  {activeEntry && <div hidden={activeTab !== "script"}>
                    <CardScriptEditor key={projectId + "/" + selectedCardKey} projectId={projectId}
                      cardKey={selectedCardKey} entry={activeEntry} revisionId={project.headRevisionId} onSaved={loadProject} />
                  </div>}
                  {activeTab === "inspector" && activeEntry && (
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "minmax(260px, 1fr) 260px",
                        gap: 18,
                        alignItems: "start",
                      }}
                    >
                      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                        {/* Visual Form */}
                        <div
                          style={{
                            background: "#15182b",
                            padding: 12,
                            borderRadius: 8,
                            border: "1px solid #2b3154",
                            display: "grid",
                            gridTemplateColumns: "1fr 1fr",
                            gap: 10,
                            fontSize: 12,
                          }}
                        >
                          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            Name
                            <input
                              type="text"
                              value={activeEntry.cardDesc.name ?? ""}
                              onChange={(e) =>
                                void commitActiveCardUpdate(
                                  { ...activeEntry.cardDesc, name: e.target.value },
                                  `Renamed ${selectedCardKey}`
                                )
                              }
                              style={{ background: "#0e101d", color: "#fff", border: "1px solid #323861", padding: "5px 8px" }}
                            />
                          </label>

                          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            Type
                            <select
                              value={(activeEntry.cardDesc.type ?? "MINION").toUpperCase()}
                              onChange={(e) =>
                                void commitActiveCardUpdate(
                                  { ...activeEntry.cardDesc, type: e.target.value },
                                  `Changed ${selectedCardKey} type`
                                )
                              }
                              style={{ background: "#0e101d", color: "#fff", border: "1px solid #323861", padding: "5px 8px" }}
                            >
                              {[
                                "MINION",
                                "SPELL",
                                "WEAPON",
                                "HERO",
                                "HERO_POWER",
                                "CLASS",
                                "ENCHANTMENT",
                                "ROGUE_CHOICE",
                              ].map((t) => (
                                <option key={t} value={t}>
                                  {t}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            Hero Class
                            <input
                              type="text"
                              value={activeEntry.cardDesc.heroClass ?? "ANY"}
                              onChange={(e) =>
                                void commitActiveCardUpdate(
                                  {
                                    ...activeEntry.cardDesc,
                                    heroClass: e.target.value.toUpperCase(),
                                  },
                                  `Updated ${selectedCardKey} heroClass`
                                )
                              }
                              style={{ background: "#0e101d", color: "#fff", border: "1px solid #323861", padding: "5px 8px" }}
                            />
                          </label>

                          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            Mana Cost
                            <input
                              type="number"
                              value={activeEntry.cardDesc.baseManaCost ?? 0}
                              onChange={(e) =>
                                void commitActiveCardUpdate(
                                  {
                                    ...activeEntry.cardDesc,
                                    baseManaCost: Number(e.target.value),
                                  },
                                  `Updated ${selectedCardKey} baseManaCost`
                                )
                              }
                              style={{ background: "#0e101d", color: "#fff", border: "1px solid #323861", padding: "5px 8px" }}
                            />
                          </label>

                          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            {isWeapon ? "Weapon Damage" : "Base Attack"}
                            <input
                              type="number"
                              value={
                                isWeapon
                                  ? activeEntry.cardDesc.damage ?? 1
                                  : activeEntry.cardDesc.baseAttack ?? 0
                              }
                              onChange={(e) =>
                                void commitActiveCardUpdate(
                                  {
                                    ...activeEntry.cardDesc,
                                    ...(isWeapon
                                      ? { damage: Number(e.target.value) }
                                      : { baseAttack: Number(e.target.value) }),
                                  },
                                  `Updated ${selectedCardKey} attack/damage`
                                )
                              }
                              style={{ background: "#0e101d", color: "#fff", border: "1px solid #323861", padding: "5px 8px" }}
                            />
                          </label>

                          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            {isWeapon ? "Weapon Durability" : "Base HP"}
                            <input
                              type="number"
                              value={
                                isWeapon
                                  ? activeEntry.cardDesc.durability ?? 2
                                  : activeEntry.cardDesc.baseHp ?? 1
                              }
                              onChange={(e) =>
                                void commitActiveCardUpdate(
                                  {
                                    ...activeEntry.cardDesc,
                                    ...(isWeapon
                                      ? { durability: Number(e.target.value) }
                                      : { baseHp: Number(e.target.value) }),
                                  },
                                  `Updated ${selectedCardKey} hp/durability`
                                )
                              }
                              style={{ background: "#0e101d", color: "#fff", border: "1px solid #323861", padding: "5px 8px" }}
                            />
                          </label>

                          <label
                            style={{
                              gridColumn: "1 / -1",
                              display: "flex",
                              flexDirection: "column",
                              gap: 4,
                            }}
                          >
                            Card Text (`description`)
                            <textarea
                              rows={2}
                              value={activeEntry.cardDesc.description ?? ""}
                              onChange={(e) =>
                                void commitActiveCardUpdate(
                                  { ...activeEntry.cardDesc, description: e.target.value },
                                  `Updated ${selectedCardKey} description`
                                )
                              }
                              style={{ background: "#0e101d", color: "#fff", border: "1px solid #323861", padding: "6px 8px" }}
                            />
                          </label>
                        </div>

                        {/* Scope-specific Interactive Rogue Encounter Builder */}
                        {project.scope === "ROGUE_ENCOUNTER" && (
                          <RogueEncounterBuilder
                            projectId={project.id}
                            headRevisionId={project.headRevisionId}
                            cardsMap={cardsMap}
                            encounterSpec={project.headRevision?.encounterSpec}
                            onCommitEncounter={async ({
                              cardsMap: nextCards,
                              encounterSpec: nextEncounter,
                              summary,
                            }) => {
                              const res = await fetch("/api/authoring/projects", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  operation: "commit_patch",
                                  projectId: project.id,
                                  expectedBaseRevisionId: project.headRevisionId,
                                  proposedCardsMap: nextCards,
                                  encounterSpec: nextEncounter,
                                  summary,
                                }),
                              });
                              const json = await res.json();
                              if (res.status === 409 && json.conflict) {
                                setActiveConflict(json.conflict);
                                setActiveTab("tests_revisions");
                                return;
                              }
                              if (res.ok && json.revision) {
                                applyNewRevision(json.revision);
                                setStatusBanner(
                                  `Saved Rogue Encounter (Rev #${json.revision.revisionNumber})`
                                );
                              }
                            }}
                            onLaunchSeededEncounter={async (seed) => {
                              setPreviewMode("live_match");
                              setActiveTab("play_webgl");
                              await fetch("/api/authoring/projects", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  operation: "start_match",
                                  projectId: project.id,
                                  expectedBaseRevisionId: project.headRevisionId,
                                  mode: "ROGUE_ENCOUNTER",
                                  scenario: { seed },
                                }),
                              });
                            }}
                          />
                        )}

                        {/* Canonical CardDesc JSON Editor (CodeMirror 6) */}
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
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                            }}
                          >
                            <strong style={{ fontSize: 12 }}>
                              Canonical `CardDesc` JSON (`net.demilich.metastone.game.cards.desc.CardDesc`)
                            </strong>
                            <button
                              type="button"
                              onClick={() => {
                                try {
                                  const parsed = JSON.parse(jsonDraft);
                                  setJsonError(null);
                                  void commitActiveCardUpdate(
                                    parsed,
                                    `Edited ${selectedCardKey} CardDesc JSON`
                                  );
                                } catch (e) {
                                  setJsonError(e instanceof Error ? e.message : String(e));
                                }
                              }}
                              style={{
                                fontSize: 12,
                                padding: "3px 10px",
                                background: "#2a6f4e",
                                color: "#fff",
                                border: "1px solid #48a97b",
                                borderRadius: 4,
                              }}
                            >
                              Validate & Commit JSON
                            </button>
                          </div>
                          {jsonError && (
                            <div style={{ fontSize: 11, color: "#ff8a8a" }}>{jsonError}</div>
                          )}
                          <CodeMirrorEditor
                            value={jsonDraft}
                            onChange={setJsonDraft}
                            language="json"
                            height="310px"
                            ariaLabel="Canonical CardDesc JSON editor"
                          />
                        </div>
                      </div>

                      {/* Live CardDisplay Preview */}
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          gap: 10,
                          background: "#15182b",
                          padding: 14,
                          borderRadius: 8,
                          border: "1px solid #2b3154",
                        }}
                      >
                        <strong style={{ fontSize: 12 }}>Live Card Preview</strong>
                        <CardDisplay
                          {...(activeEntry.cardDesc as Record<string, unknown>)}
                          baseAttack={
                            activeEntry.cardDesc.baseAttack ?? activeEntry.cardDesc.damage
                          }
                          baseHp={
                            activeEntry.cardDesc.baseHp ?? activeEntry.cardDesc.durability
                          }
                        />
                        <Link
                          href={blocklyHref}
                          style={{
                            fontSize: 12,
                            color: "#fab982",
                            textDecoration: "underline",
                          }}
                        >
                          Round-Trip in Blockly `/card-editor` →
                        </Link>
                      </div>
                    </div>
                  )}

                  {/* TAB 2: SPREADSHEET BULK EDITOR */}
                  {activeTab === "spreadsheet" && (
                    <SpreadsheetBulkEditor
                      projectId={project.id}
                      baseRevisionId={project.headRevisionId}
                      cardsMap={cardsMap}
                      gallery={artGallery}
                      onGenerateSetArt={() => setChatPrefill("Generate one sprite for each saved card that needs artwork. Use the cards’ names and descriptions for distinct subjects and keep the set visually consistent. Show the results for review.")}
                      onRevisionCommitted={applyNewRevision}
                      onPreviewCardInWebGL={(cardKey) => {
                        setSelectedCardKey(cardKey);
                        setPreviewMode("card_preview");
                        setActiveTab("play_webgl");
                      }}
                    />
                  )}

                  {/* TAB 3: PIXEL ART & VFX STUDIO */}
                  {activeTab === "pixel_vfx" && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                      {/* Studio Header: 2:1 Dimetric Toggle (#1962) + 2x2 Style-Reference Sheet Lock */}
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
                        <label style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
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

                      {/* 2x2 Style-Reference Sheet Composer & 16-Color Faction Palette Panel */}
                      <StyleSheetBatchPanel
                        projectId={project.id}
                        defaultStyleSheetArtHash={lockedStyleSheetHash || project.defaultStyleSheetArtHash}
                        defaultPaletteHexes={project.defaultPaletteHexes}
                        gallery={artGallery}
                        cardsMap={cardsMap}
                        onLockStyleConfig={async ({
                          defaultStyleSheetArtHash: nextHash,
                          defaultPaletteHexes: nextHexes,
                        }) => {
                          setLockedStyleSheetHash(nextHash);
                          const res = await fetch("/api/authoring/projects", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              operation: "set_style_config",
                              projectId: project.id,
                              defaultStyleSheetArtHash: nextHash,
                              defaultPaletteHexes: nextHexes,
                            }),
                          });
                          if (res.ok) {
                            const json = (await res.json()) as { project?: AuthoringProject };
                            if (json.project) {
                              setProject((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      defaultStyleSheetArtHash: json.project!.defaultStyleSheetArtHash,
                                      defaultPaletteHexes: json.project!.defaultPaletteHexes,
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

                      {/* Variation Gallery */}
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
                                <img src={`/art/${item.sha256}.png`} alt={item.prompt} width={64} height={64}
                                  loading="lazy" style={{ objectFit: "contain", imageRendering: "pixelated" }} />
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

                      {/* Embedded .ase / .aseprite Pixel & Animation Editor */}
                      {restoredArt.error ? <p role="alert">{restoredArt.error}</p> : <PixelCanvasEditor
                        key={JSON.stringify([projectId, selectedCardKey, savedSource, assignedArt])}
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
                          const uploadRes = await fetch("/api/authoring/art", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              projectId: project.id,
                              cardKey: selectedCardKey,
                              pngBase64: pngDataUrl,
                              prompt: `Edited .aseprite 1x PNG for ${selectedCardKey}`,
                            }),
                          });
                          if (uploadRes.ok) {
                            const uploadJson = (await uploadRes.json()) as {
                              sha256: string;
                              artUrl: string;
                            };
                            assignedSpritePath = uploadJson.artUrl;
                            assignedSha256 = uploadJson.sha256;
                          } else {
                            const errJson = (await uploadRes.json().catch(() => ({}))) as {
                              error?: string;
                            };
                            setStatusBanner(errJson.error || "Failed to upload assigned card art");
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
                          const check = validateAndNormalizeCardDesc(selectedCardKey, nextDesc);
                          const updatedCard: AuthoringCardEntry = {
                            ...activeEntry,
                            cardDesc: check.normalizedCardDesc,
                            asepriteBase64: Buffer.from(asepriteBytes).toString("base64"),
                            ...(assignedSha256 ? { artHash: assignedSha256 } : {}),
                          };
                          const commitRes = await fetch("/api/authoring/projects", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              operation: "commit_patch",
                              projectId: project.id,
                              expectedBaseRevisionId: project.headRevisionId,
                              proposedCardsMap: { [selectedCardKey]: updatedCard },
                              summary: `Assigned content-addressed art ${assignedSpritePath} to ${selectedCardKey}`,
                            }),
                          });
                          const commitJson = await commitRes.json();
                          if (commitRes.status === 409 && commitJson.conflict) {
                            setActiveConflict(commitJson.conflict);
                            setActiveTab("tests_revisions");
                          } else if (!commitRes.ok) {
                            setStatusBanner(commitJson.error || "Could not save this card’s artwork.");
                          } else if (commitJson.revision) {
                            applyNewRevision(commitJson.revision);
                            setStatusBanner(
                              `Assigned ${assignedSpritePath} (Rev #${commitJson.revision.revisionNumber})`
                            );
                          }
                        }}
                        onExportUnitySpriteSheet={(spec) => {
                          setExportedSheets([spec]);
                          setStatusBanner(
                            `Exported 50 PPU InlineSpriteSheetSpec (${spec.frameCount} frame(s))`
                          );
                        }}
                      />}

                      {/* Interactive ParticleHierarchySpec v1.0 Spell VFX Timeline Builder (#1963) */}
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
                        onScrubInWebGL={(nextJson, timestampSec) => {
                          setParticleJsonText(nextJson);
                          setPreviewMode("vfx_preview");
                          setSideCanvasPreference("docked");
                          const loadCmd = {
                            action: "load_hierarchy_json",
                            hierarchyJson: nextJson,
                          };
                          const scrubCmd = {
                            action: "control_particles",
                            playbackAction: "simulate",
                            simulationTime: timestampSec,
                            time: timestampSec,
                          };
                          if (webglCanvasRef.current) {
                            webglCanvasRef.current.dispatchBatch([loadCmd, scrubCmd]);
                          } else {
                            dispatchUnityBridgeCommand(loadCmd);
                            dispatchUnityBridgeCommand(scrubCmd);
                          }
                        }}
                      />
                    </div>
                  )}

                  {/* TAB 5: TESTS & REVISIONS */}
                  {activeTab === "tests_revisions" && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                      {/* 3-Way Conflict Resolution Card */}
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

                      {/* Isolated Sandbox JUnit 6 / Groovy Test Editor */}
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
                            onChange={(e) => setTestLanguage(e.target.value as "GROOVY" | "JAVA")}
                            style={{ marginLeft: "auto", background: "#0e101d", color: "#fff", fontSize: 12 }}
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

                        {sandboxReport && (
                          <div
                            style={{
                              padding: 10,
                              borderRadius: 6,
                              background: "#0f1322",
                              border:
                                sandboxReport.status === "PASSED"
                                  ? "1px solid #48a97b"
                                  : "1px solid #c95b6b",
                              fontSize: 12,
                            }}
                          >
                            <div>
                              <strong>Status: {sandboxReport.status}</strong> · Backend:{" "}
                              <code>{sandboxReport.sandboxBackend}</code> ·{" "}
                              {sandboxReport.durationMs}ms
                            </div>
                            {sandboxReport.testAssertions.map((a, i) => (
                              <div
                                key={i}
                                style={{
                                  marginTop: 4,
                                  color: a.passed ? "#81b29a" : "#e07a5f",
                                }}
                              >
                                {a.passed ? "✓" : "✗"} {a.name}: {a.message}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Immutable Revision History DAG */}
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
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
                          {(project.revisions ?? (project.headRevision ? [project.headRevision] : [])).map(
                            (rev) => (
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
                                      const res = await fetch("/api/authoring/projects", {
                                        method: "POST",
                                        headers: { "Content-Type": "application/json" },
                                        body: JSON.stringify({
                                          operation: "commit_patch",
                                          projectId: project.id,
                                          expectedBaseRevisionId: project.headRevisionId,
                                          proposedCardsMap: rev.cardsMap,
                                          summary: `Restored state from Rev #${rev.revisionNumber}`,
                                        }),
                                      });
                                      const json = await res.json();
                                      if (res.ok && json.revision) applyNewRevision(json.revision);
                                    }}
                                    style={{ fontSize: 11 }}
                                  >
                                    Restore
                                  </button>
                                )}
                              </div>
                            )
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                  </div>

                  {/* PERSISTENT BATTLEFIELD SIDE-CANVAS (Never unmounts on tab switches!) */}
                  <aside
                    data-testid="persistent-battlefield-side-canvas"
                    style={
                      effectiveDockMode === "maximized"
                        ? {
                            flex: "1 1 100%",
                            width: "100%",
                            minHeight: 0,
                            overflowY: "auto",
                            padding: 14,
                          }
                        : effectiveDockMode === "docked"
                        ? {
                            flex: "0 0 42%",
                            minWidth: 320,
                            maxWidth: 540,
                            minHeight: 0,
                            borderLeft: "1px solid #262b47",
                            background: "#0c0e19",
                            overflowY: "auto",
                            padding: 10,
                          }
                        : {
                            order: -1,
                            flexShrink: 0,
                            padding: "8px 14px 0",
                            background: "#0c0e19",
                          }
                    }
                  >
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
                        const res = await fetch("/api/authoring/projects", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            operation: "start_match",
                            projectId: project.id,
                            expectedBaseRevisionId: project.headRevisionId,
                            mode: opts.mode,
                            fromSnapshotId: opts.fromSnapshotId,
                            compatibilityMode: opts.compatibilityMode,
                          }),
                        });
                        const json = await res.json();
                        return res.ok ? json.session : null;
                      }}
                      onSteerMatch={async (opts) => {
                        await fetch("/api/authoring/projects", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            operation: "steer_match",
                            sessionId: opts.sessionId,
                            steerAction: opts.action,
                            steerPayload: opts.payload,
                          }),
                        });
                      }}
                      onSaveSnapshot={async (label) => {
                        const res = await fetch("/api/authoring/projects", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            operation: "save_snapshot",
                            projectId: project.id,
                            expectedBaseRevisionId: project.headRevisionId,
                            snapshotLabel: label,
                            cardsManifestJson: cardsMap,
                          }),
                        });
                        const json = await res.json();
                        if (res.ok && json.snapshot) {
                          setSnapshots((prev) => [json.snapshot, ...prev]);
                        }
                      }}
                    />
                  </aside>
                </div>
              </div>
            </Panel>
          </Group>
        </div>
      </div>
    </>
  );
};

export default function ProjectPage() {
  const router = useRouter();
  return <AuthoringWorkspacePage key={String(router.query.projectId ?? "")} />;
}
