import React, { useId, useState } from "react";
import { useMutation, useQuery } from "@apollo/client/react";
import { FiGlobe } from "@react-icons/all-files/fi/FiGlobe";
import { FiLink } from "@react-icons/all-files/fi/FiLink";
import { FiLink2 } from "@react-icons/all-files/fi/FiLink2";
import { FiLock } from "@react-icons/all-files/fi/FiLock";
import { FiPlus } from "@react-icons/all-files/fi/FiPlus";
import { FiTrash2 } from "@react-icons/all-files/fi/FiTrash2";
import { FiUserPlus } from "@react-icons/all-files/fi/FiUserPlus";
import { FiX } from "@react-icons/all-files/fi/FiX";
import Dropdown from "react-bootstrap/Dropdown";
import Modal from "react-bootstrap/Modal";
import {
  AuthoringAllSharesDocument,
  AuthoringThreadSharingDocument,
  InviteAuthoringCollaboratorDocument,
  RemoveAuthoringCollaboratorDocument,
  RevokeAuthoringShareLinkDocument,
  UpsertAuthoringShareLinkDocument,
} from "../../__generated__/client";
import navigation from "./AuthoringNavigation.module.css";
import ShareLink from "./ShareLink";
import share from "./sharing.module.css";

const tools = [
  ["inspector", "Card preview"],
  ["script", "Card code"],
  ["pixel_vfx", "Pixel art & VFX"],
  ["spreadsheet", "Spreadsheet"],
  ["play_webgl", "Playtest"],
  ["tests_revisions", "Tests & history"],
] as const;

export function ChatTools({ onChoose }: { onChoose: (tool: (typeof tools)[number][0]) => void }) {
  return (
    <Dropdown drop="up">
      <Dropdown.Toggle
        variant="link"
        className={navigation.iconButton}
        aria-label="Open authoring tools"
        title="Tools"
      >
        <FiPlus />
      </Dropdown.Toggle>
      <Dropdown.Menu variant="dark" className={navigation.menu}>
        {tools.map(([id, label]) => (
          <Dropdown.Item as="button" key={id} onClick={() => onChoose(id)}>
            {label}
          </Dropdown.Item>
        ))}
      </Dropdown.Menu>
    </Dropdown>
  );
}

export function ConversantAvatar({
  initials,
  color,
  displayName,
  role,
  size = 24,
}: {
  initials: string;
  color: string;
  displayName: string;
  role?: string;
  size?: number;
}) {
  const title = role ? `${displayName} (${role.toLowerCase()})` : displayName;
  return (
    <span
      title={title}
      aria-label={title}
      data-testid="conversant-avatar"
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        background: color,
        color: "#ffffff",
        fontSize: Math.max(10, Math.round(size * 0.42)),
        fontWeight: 700,
        display: "inline-grid",
        placeItems: "center",
        flexShrink: 0,
        userSelect: "none",
        border: "1.5px solid rgba(255,255,255,0.22)",
      }}
    >
      {initials}
    </span>
  );
}

export function ShareConversationDialog({
  open,
  onClose,
  projectId,
  threadId,
  title,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  threadId: string;
  title: string;
}) {
  const titleId = useId();
  const [inviteInput, setInviteInput] = useState("");
  const [inviteRole, setInviteRole] = useState<"VIEWER" | "EDITOR">("VIEWER");
  const [linkRole, setLinkRole] = useState<"VIEWER" | "EDITOR">("VIEWER");
  const [copied, setCopied] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const { data, refetch } = useQuery(AuthoringThreadSharingDocument, {
    variables: { threadId },
    skip: !open || !threadId,
    fetchPolicy: "cache-and-network",
  });

  const [inviteCollaborator, { loading: inviting }] = useMutation(
    InviteAuthoringCollaboratorDocument,
    {
      refetchQueries: [
        { query: AuthoringThreadSharingDocument, variables: { threadId } },
        { query: AuthoringAllSharesDocument },
      ],
    }
  );
  const [removeCollaborator, { loading: removing }] = useMutation(
    RemoveAuthoringCollaboratorDocument,
    {
      refetchQueries: [
        { query: AuthoringThreadSharingDocument, variables: { threadId } },
        { query: AuthoringAllSharesDocument },
      ],
    }
  );
  const [upsertShareLink, { loading: updatingLink }] = useMutation(
    UpsertAuthoringShareLinkDocument,
    {
      refetchQueries: [
        { query: AuthoringThreadSharingDocument, variables: { threadId } },
        { query: AuthoringAllSharesDocument },
      ],
    }
  );
  const [revokeShareLink, { loading: revokingLink }] = useMutation(
    RevokeAuthoringShareLinkDocument,
    {
      refetchQueries: [
        { query: AuthoringThreadSharingDocument, variables: { threadId } },
        { query: AuthoringAllSharesDocument },
      ],
    }
  );

  const summary = data?.authoringThreadSharing;
  const activeLink = summary?.links?.[0] ?? null;
  const origin = typeof window === "undefined" ? "https://spellsource.com" : window.location.origin;
  const sharedUrl = activeLink ? `${origin}/share/${encodeURIComponent(activeLink.token)}` : undefined;
  const busy = inviting || removing || updatingLink || revokingLink;

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = inviteInput.trim();
    if (!cleaned) return;
    setStatus(null);
    try {
      await inviteCollaborator({
        variables: {
          input: {
            projectId,
            threadId,
            targetUserSub: cleaned,
            targetUsername: cleaned,
            targetDisplayName: cleaned,
            role: inviteRole,
          },
        },
      });
      setInviteInput("");
      setStatus(`Added ${cleaned} as ${inviteRole.toLowerCase()}.`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Could not invite collaborator.");
    }
  }

  async function handleToggleLink() {
    setStatus(null);
    setCopied(false);
    try {
      if (activeLink) {
        await revokeShareLink({ variables: { linkId: activeLink.id } });
        setStatus("Share link revoked.");
      } else {
        await upsertShareLink({
          variables: {
            input: {
              scope: "THREAD",
              projectId,
              threadId,
              title,
              role: linkRole,
              requiresAuth: linkRole === "EDITOR",
            },
          },
        });
        setStatus(
          linkRole === "EDITOR"
            ? "Created collaborative editor link (sign-in required)."
            : "Created view-only share link."
        );
      }
      await refetch();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Could not update share link.");
    }
  }

  return (
    <Modal
      show={open}
      onHide={onClose}
      centered
      dialogClassName={share.dialog}
      contentClassName={share.content}
      aria-labelledby={titleId}
    >
      <div className={share.header}>
        <h2 id={titleId}>Share “{title}”</h2>
        <button
          type="button"
          className={share.close}
          aria-label="Close sharing"
          title="Close"
          onClick={onClose}
        >
          <FiX aria-hidden="true" />
        </button>
      </div>

      <form
        onSubmit={(e) => void handleInvite(e)}
        style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}
      >
        <input
          type="text"
          value={inviteInput}
          onChange={(e) => setInviteInput(e.target.value)}
          placeholder="Add person by username or ID…"
          aria-label="Invite collaborator"
          style={{
            flex: 1,
            minWidth: 160,
            padding: "7px 10px",
            borderRadius: 8,
            border: "1px solid rgba(255,255,255,0.16)",
            background: "#1c1b29",
            color: "#f4f3fa",
            fontSize: 13,
          }}
        />
        <select
          aria-label="Collaborator role"
          value={inviteRole}
          onChange={(e) => setInviteRole(e.target.value === "EDITOR" ? "EDITOR" : "VIEWER")}
          style={{
            padding: "7px 8px",
            borderRadius: 8,
            border: "1px solid rgba(255,255,255,0.16)",
            background: "#1c1b29",
            color: "#f4f3fa",
            fontSize: 13,
          }}
        >
          <option value="VIEWER">Can view</option>
          <option value="EDITOR">Can edit</option>
        </select>
        <button type="submit" className={share.primary} disabled={busy || !inviteInput.trim()}>
          <FiUserPlus aria-hidden="true" /> Invite
        </button>
      </form>

      {summary && summary.participants.length > 0 && (
        <div style={{ display: "grid", gap: 8, marginBottom: 14 }} aria-label="People with access">
          {summary.participants.map((p) => (
            <div
              key={p.userSub}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                fontSize: 13,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <ConversantAvatar
                  initials={p.avatarInitials}
                  color={p.avatarColor}
                  displayName={p.displayName}
                  role={p.role}
                  size={24}
                />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {p.displayName}
                </span>
              </div>
              {p.role === "OWNER" ? (
                <span style={{ opacity: 0.7, fontSize: 12 }}>Owner</span>
              ) : (
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <select
                    aria-label={`Role for ${p.displayName}`}
                    value={p.role}
                    disabled={busy}
                    onChange={(e) =>
                      void inviteCollaborator({
                        variables: {
                          input: {
                            projectId,
                            threadId,
                            targetUserSub: p.userSub,
                            targetUsername: p.username,
                            targetDisplayName: p.displayName,
                            role: e.target.value === "EDITOR" ? "EDITOR" : "VIEWER",
                          },
                        },
                      })
                    }
                    style={{
                      padding: "3px 6px",
                      borderRadius: 6,
                      border: "1px solid rgba(255,255,255,0.16)",
                      background: "#1c1b29",
                      color: "#f4f3fa",
                      fontSize: 12,
                    }}
                  >
                    <option value="VIEWER">Viewer</option>
                    <option value="EDITOR">Editor</option>
                  </select>
                  <button
                    type="button"
                    aria-label={`Remove ${p.displayName}`}
                    disabled={busy}
                    onClick={() =>
                      void removeCollaborator({ variables: { threadId, userSub: p.userSub } })
                    }
                    style={{
                      background: "transparent",
                      border: "none",
                      color: "#d4848e",
                      cursor: "pointer",
                      padding: 4,
                    }}
                  >
                    <FiTrash2 aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div className={share.access}>
        {sharedUrl ? <FiGlobe aria-hidden="true" /> : <FiLock aria-hidden="true" />}
        <div style={{ flex: 1 }}>
          <strong>
            {sharedUrl
              ? activeLink?.role === "EDITOR"
                ? "Signed-in users with link can edit"
                : "Anyone with the link can view"
              : "Private conversation"}
          </strong>
          <p>
            {sharedUrl
              ? activeLink?.role === "EDITOR"
                ? "Editors join in their own isolated sandbox and can chat, steer, and edit cards."
                : "Visitors can read this conversation, playtest cards, and fork into their Workshop."
              : "Create a share link for viewing or collaborative editing."}
          </p>
        </div>
        {!sharedUrl && (
          <select
            aria-label="Link access level"
            value={linkRole}
            onChange={(e) => setLinkRole(e.target.value === "EDITOR" ? "EDITOR" : "VIEWER")}
            style={{
              padding: "5px 8px",
              borderRadius: 8,
              border: "1px solid rgba(255,255,255,0.16)",
              background: "#1c1b29",
              color: "#f4f3fa",
              fontSize: 12,
            }}
          >
            <option value="VIEWER">Anyone can view</option>
            <option value="EDITOR">Signed-in can edit</option>
          </select>
        )}
      </div>

      {sharedUrl && (
        <ShareLink
          url={sharedUrl}
          label="Conversation share link"
          copied={copied}
          onCopy={async () => {
            try {
              await navigator.clipboard.writeText(sharedUrl);
              setCopied(true);
            } catch {
              setStatus("Select and copy the link above.");
            }
          }}
        />
      )}
      {status && <output>{status}</output>}

      <div className={share.footer}>
        <button
          type="button"
          className={sharedUrl ? share.secondary : share.primary}
          disabled={busy}
          onClick={() => void handleToggleLink()}
        >
          {sharedUrl ? <FiLink2 aria-hidden="true" /> : <FiLink aria-hidden="true" />}
          {sharedUrl ? "Revoke share link" : "Create share link"}
        </button>
      </div>
    </Modal>
  );
}
