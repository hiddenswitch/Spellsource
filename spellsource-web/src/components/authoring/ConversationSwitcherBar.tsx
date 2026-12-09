import React, { useEffect, useMemo, useState } from "react";

export interface AuthoringChatThreadSummary {
  id: string;
  projectId?: string;
  title: string;
  isArchived?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface AuthoringSavedProjectOption {
  id: string;
  title: string;
  scope?: string;
}

export interface ConversationSwitcherBarProps {
  threads: AuthoringChatThreadSummary[];
  activeThreadId: string;
  onSelectThread?: (threadId: string) => void | Promise<void>;
  onCreateThread?: (title?: string) => void | Promise<void>;
  onRenameThread?: (threadId: string, nextTitle: string) => void | Promise<void>;
  onArchiveThread?: (threadId: string) => void | Promise<void>;
  savedProjects?: AuthoringSavedProjectOption[];
  activeProjectId?: string;
  onSelectProject?: (projectId: string) => void | Promise<void>;
}

export const ConversationSwitcherBar: React.FC<ConversationSwitcherBarProps> = ({
  threads,
  activeThreadId,
  onSelectThread,
  onCreateThread,
  onRenameThread,
  onArchiveThread,
  savedProjects,
  activeProjectId,
  onSelectProject,
}) => {
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const normalizedThreads = useMemo<AuthoringChatThreadSummary[]>(() => {
    if (threads.length > 0) {
      return threads;
    }
    return [
      {
        id: activeThreadId || "default-thread",
        title: "Main Conversation",
        isArchived: false,
      },
    ];
  }, [threads, activeThreadId]);

  const visibleThreads = useMemo(() => {
    const filtered = showArchived
      ? normalizedThreads
      : normalizedThreads.filter((t) => !t.isArchived);
    if (filtered.length > 0) {
      return filtered;
    }
    return normalizedThreads;
  }, [normalizedThreads, showArchived]);

  const archivedCount = useMemo(
    () => normalizedThreads.filter((t) => Boolean(t.isArchived)).length,
    [normalizedThreads]
  );

  const activeThread = useMemo(
    () =>
      normalizedThreads.find((t) => t.id === activeThreadId) ??
      visibleThreads[0] ?? {
        id: activeThreadId,
        title: "Main Conversation",
      },
    [normalizedThreads, visibleThreads, activeThreadId]
  );

  useEffect(() => {
    setIsRenaming(false);
    setRenameDraft(activeThread.title);
  }, [activeThread.id, activeThread.title]);

  const handleStartRename = () => {
    setRenameDraft(activeThread.title);
    setIsRenaming(true);
  };

  const handleCommitRename = async () => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setIsRenaming(false);
      return;
    }
    setIsRenaming(false);
    await onRenameThread?.(activeThread.id, trimmed);
  };

  return (
    <div
      data-testid="conversation-switcher-bar"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        padding: "8px 12px",
        borderBottom: "1px solid #262b47",
        background: "#131628",
        fontSize: 12,
      }}
    >
      {/* Top Row: Title + Saved Project Switcher + New/Rename/Archive Actions */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <strong style={{ fontSize: 13 }}>Conversational Card & Art Architect</strong>
          {savedProjects && savedProjects.length > 0 && onSelectProject && (
            <select
              aria-label="Switch saved authoring project"
              data-testid="conversation-project-switcher"
              value={activeProjectId ?? ""}
              onChange={(e) => {
                if (e.target.value) {
                  void onSelectProject(e.target.value);
                }
              }}
              style={{
                background: "#0f111d",
                color: "#fab982",
                border: "1px solid #323861",
                borderRadius: 4,
                padding: "2px 6px",
                fontSize: 11,
              }}
            >
              {savedProjects.map((proj) => (
                <option key={proj.id} value={proj.id}>
                  {proj.title}
                  {proj.scope ? ` (${proj.scope})` : ""}
                </option>
              ))}
            </select>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
          {onCreateThread && (
            <button
              type="button"
              data-testid="conversation-new-btn"
              onClick={() =>
                void onCreateThread(`Conversation ${normalizedThreads.length + 1}`)
              }
              style={{
                fontSize: 11,
                padding: "3px 8px",
                borderRadius: 4,
                background: "#2a6f4e",
                border: "1px solid #48a97b",
                color: "#fff",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              + New Chat
            </button>
          )}

          {onRenameThread && !isRenaming && (
            <button
              type="button"
              data-testid="conversation-rename-btn"
              onClick={handleStartRename}
              style={{
                fontSize: 11,
                padding: "3px 8px",
                borderRadius: 4,
                background: "#1c2038",
                border: "1px solid #353d6b",
                color: "#cfd5f0",
                cursor: "pointer",
              }}
            >
              Rename
            </button>
          )}

          {onArchiveThread && (
            <button
              type="button"
              data-testid="conversation-archive-btn"
              onClick={() => void onArchiveThread(activeThread.id)}
              style={{
                fontSize: 11,
                padding: "3px 8px",
                borderRadius: 4,
                background: "#2c1d27",
                border: "1px solid #6b3b53",
                color: "#f2c6d8",
                cursor: "pointer",
              }}
            >
              Archive
            </button>
          )}

          {archivedCount > 0 && (
            <button
              type="button"
              data-testid="conversation-toggle-archived-btn"
              onClick={() => setShowArchived((prev) => !prev)}
              style={{
                fontSize: 10,
                padding: "2px 6px",
                borderRadius: 4,
                background: "transparent",
                border: "1px solid #323861",
                color: "#9aa3cc",
                cursor: "pointer",
              }}
            >
              {showArchived ? "Hide Archived" : `Archived (${archivedCount})`}
            </button>
          )}
        </div>
      </div>

      {/* Inline Rename Row */}
      {isRenaming && (
        <div
          data-testid="conversation-rename-row"
          style={{ display: "flex", gap: 6, alignItems: "center" }}
        >
          <input
            type="text"
            aria-label="Conversation title"
            data-testid="conversation-rename-input"
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleCommitRename();
              } else if (e.key === "Escape") {
                setIsRenaming(false);
              }
            }}
            style={{
              flex: 1,
              background: "#0e101d",
              color: "#fff",
              border: "1px solid #fab982",
              borderRadius: 4,
              padding: "3px 8px",
              fontSize: 12,
            }}
          />
          <button
            type="button"
            data-testid="conversation-rename-save-btn"
            onClick={() => void handleCommitRename()}
            style={{
              fontSize: 11,
              padding: "3px 8px",
              borderRadius: 4,
              background: "#fab982",
              color: "#131524",
              border: "none",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            Save
          </button>
          <button
            type="button"
            data-testid="conversation-rename-cancel-btn"
            onClick={() => setIsRenaming(false)}
            style={{
              fontSize: 11,
              padding: "3px 8px",
              borderRadius: 4,
              background: "#1c2038",
              border: "1px solid #353d6b",
              color: "#cfd5f0",
              cursor: "pointer",
            }}
          >
            Cancel
          </button>
        </div>
      )}

      {/* Thread Selector Tabs */}
      <div
        role="tablist"
        aria-label="Authoring conversations"
        style={{
          display: "flex",
          gap: 6,
          overflowX: "auto",
          paddingBottom: 2,
          alignItems: "center",
        }}
      >
        {visibleThreads.map((thread) => {
          const isActive = thread.id === activeThread.id;
          return (
            <button
              key={thread.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-testid={`conversation-tab-${thread.id}`}
              onClick={() => {
                if (thread.id !== activeThreadId) {
                  void onSelectThread?.(thread.id);
                }
              }}
              style={{
                padding: "4px 10px",
                borderRadius: 12,
                border: isActive ? "1px solid #fab982" : "1px solid #2e355c",
                background: isActive ? "#27213d" : "#171a2d",
                color: isActive ? "#fab982" : thread.isArchived ? "#8b90ad" : "#cfd5f0",
                fontSize: 11,
                fontWeight: isActive ? 600 : 400,
                whiteSpace: "nowrap",
                cursor: "pointer",
                opacity: thread.isArchived ? 0.72 : 1,
              }}
            >
              {thread.title}
              {thread.isArchived ? " (Archived)" : ""}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default ConversationSwitcherBar;
