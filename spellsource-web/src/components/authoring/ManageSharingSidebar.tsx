import React, { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "@apollo/client/react";
import { FiExternalLink } from "@react-icons/all-files/fi/FiExternalLink";
import { FiGlobe } from "@react-icons/all-files/fi/FiGlobe";
import { FiTrash2 } from "@react-icons/all-files/fi/FiTrash2";
import { FiUsers } from "@react-icons/all-files/fi/FiUsers";
import { FiX } from "@react-icons/all-files/fi/FiX";
import {
  AuthoringAllSharesDocument,
  AuthoringThreadSharingDocument,
  RevokeAuthoringShareLinkDocument,
} from "../../__generated__/client";
import { ConversantAvatar } from "./ChatControls";
import navigation from "./AuthoringNavigation.module.css";

export default function ManageSharingSidebar({
  open,
  onClose,
  currentThreadId,
  onOpenCurrentShareDialog,
}: {
  open: boolean;
  onClose: () => void;
  currentThreadId?: string;
  onOpenCurrentShareDialog?: () => void;
}) {
  const [tab, setTab] = useState<"current" | "all">(currentThreadId ? "current" : "all");

  const { data: allData, loading: loadingAll } = useQuery(AuthoringAllSharesDocument, {
    skip: !open,
    fetchPolicy: "cache-and-network",
  });
  const { data: currentData } = useQuery(AuthoringThreadSharingDocument, {
    variables: { threadId: currentThreadId ?? "" },
    skip: !open || !currentThreadId,
    fetchPolicy: "cache-and-network",
  });
  const [revokeLink, { loading: revoking }] = useMutation(RevokeAuthoringShareLinkDocument, {
    refetchQueries: [
      { query: AuthoringAllSharesDocument },
      ...(currentThreadId
        ? [{ query: AuthoringThreadSharingDocument, variables: { threadId: currentThreadId } }]
        : []),
    ],
  });

  if (!open) return null;

  const owned = allData?.authoringAllShares?.owned ?? [];
  const sharedWithMe = allData?.authoringAllShares?.sharedWithMe ?? [];
  const current = currentData?.authoringThreadSharing;

  return (
    <aside
      aria-label="Manage sharing"
      data-testid="manage-sharing-sidebar"
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        width: "min(380px, 92vw)",
        zIndex: 60,
        background: "#181725",
        borderLeft: "1px solid rgba(255,255,255,0.12)",
        color: "#f4f3fa",
        display: "flex",
        flexDirection: "column",
        padding: 16,
        gap: 14,
        overflowY: "auto",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <strong style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 15 }}>
          <FiUsers aria-hidden="true" /> Manage Sharing
        </strong>
        <button
          type="button"
          className={navigation.iconButton}
          aria-label="Close manage sharing"
          onClick={onClose}
        >
          <FiX aria-hidden="true" />
        </button>
      </div>

      <div role="tablist" style={{ display: "flex", gap: 8 }}>
        {currentThreadId && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === "current"}
            onClick={() => setTab("current")}
            style={{
              flex: 1,
              padding: "6px 10px",
              borderRadius: 8,
              border: "1px solid rgba(255,255,255,0.14)",
              background: tab === "current" ? "#343054" : "transparent",
              color: "#f4f3fa",
              fontSize: 13,
              cursor: "pointer",
            }}
          >
            This conversation
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={tab === "all"}
          onClick={() => setTab("all")}
          style={{
            flex: 1,
            padding: "6px 10px",
            borderRadius: 8,
            border: "1px solid rgba(255,255,255,0.14)",
            background: tab === "all" ? "#343054" : "transparent",
            color: "#f4f3fa",
            fontSize: 13,
            cursor: "pointer",
          }}
        >
          All shares ({owned.length + sharedWithMe.length})
        </button>
      </div>

      {tab === "current" && currentThreadId && (
        <section style={{ display: "grid", gap: 12 }}>
          <div style={{ fontSize: 13, color: "#c2bfd6" }}>
            {current?.title || "Current conversation"}
          </div>
          {current && current.participants.length > 0 && (
            <div style={{ display: "grid", gap: 8 }}>
              {current.participants.map((p) => (
                <div
                  key={p.userSub}
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 13 }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <ConversantAvatar
                      initials={p.avatarInitials}
                      color={p.avatarColor}
                      displayName={p.displayName}
                      role={p.role}
                      size={22}
                    />
                    {p.displayName}
                  </span>
                  <span style={{ opacity: 0.72, fontSize: 12 }}>{p.role}</span>
                </div>
              ))}
            </div>
          )}
          {current?.links?.map((link) => (
            <div
              key={link.id}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "8px 10px",
                borderRadius: 8,
                background: "rgba(255,255,255,0.05)",
                fontSize: 12,
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <FiGlobe aria-hidden="true" /> {link.role === "EDITOR" ? "Editor link" : "Viewer link"}
              </span>
              <button
                type="button"
                disabled={revoking}
                aria-label="Revoke link"
                onClick={() => void revokeLink({ variables: { linkId: link.id } })}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "#e08490",
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <FiTrash2 aria-hidden="true" /> Revoke
              </button>
            </div>
          ))}
          {onOpenCurrentShareDialog && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenCurrentShareDialog();
              }}
              style={{
                padding: "8px 12px",
                borderRadius: 8,
                border: "none",
                background: "#6b5ce7",
                color: "#fff",
                fontWeight: 600,
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              Invite people or edit link…
            </button>
          )}
        </section>
      )}

      {tab === "all" && (
        <section style={{ display: "grid", gap: 16 }}>
          <div>
            <h3 style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.06em", color: "#9e9ab8", margin: "0 0 8px" }}>
              Shared by you
            </h3>
            {loadingAll && owned.length === 0 ? (
              <div style={{ fontSize: 13, opacity: 0.7 }}>Loading…</div>
            ) : owned.length === 0 ? (
              <div style={{ fontSize: 13, opacity: 0.7 }}>
                No conversations or artifacts shared yet.
              </div>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                {owned.map((item) => (
                  <div
                    key={`${item.scope}:${item.threadId ?? item.artifactKey ?? item.projectId}`}
                    style={{
                      padding: 10,
                      borderRadius: 10,
                      background: "rgba(255,255,255,0.04)",
                      border: "1px solid rgba(255,255,255,0.08)",
                      display: "grid",
                      gap: 6,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <strong style={{ fontSize: 13 }}>{item.title}</strong>
                      <span style={{ fontSize: 11, opacity: 0.7 }}>{item.scope}</span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        {item.participants.slice(0, 4).map((p) => (
                          <ConversantAvatar
                            key={p.userSub}
                            initials={p.avatarInitials}
                            color={p.avatarColor}
                            displayName={p.displayName}
                            role={p.role}
                            size={20}
                          />
                        ))}
                      </div>
                      {item.links[0] && (
                        <button
                          type="button"
                          disabled={revoking}
                          onClick={() => void revokeLink({ variables: { linkId: item.links[0].id } })}
                          style={{
                            background: "transparent",
                            border: "none",
                            color: "#e08490",
                            fontSize: 12,
                            cursor: "pointer",
                          }}
                        >
                          Revoke link
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <h3 style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.06em", color: "#9e9ab8", margin: "0 0 8px" }}>
              Shared with you
            </h3>
            {sharedWithMe.length === 0 ? (
              <div style={{ fontSize: 13, opacity: 0.7 }}>Nothing shared with you yet.</div>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                {sharedWithMe.map((item) => {
                  const href = item.threadId
                    ? `/authoring/${encodeURIComponent(item.projectId)}?threadId=${encodeURIComponent(item.threadId)}`
                    : `/authoring/${encodeURIComponent(item.projectId)}`;
                  return (
                    <Link
                      key={`${item.scope}:${item.threadId ?? item.projectId}`}
                      href={href}
                      onClick={onClose}
                      style={{
                        padding: 10,
                        borderRadius: 10,
                        background: "rgba(255,255,255,0.04)",
                        border: "1px solid rgba(255,255,255,0.08)",
                        color: "#f4f3fa",
                        textDecoration: "none",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        fontSize: 13,
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                        <ConversantAvatar
                          initials={item.owner.avatarInitials}
                          color={item.owner.avatarColor}
                          displayName={item.owner.displayName}
                          role="OWNER"
                          size={22}
                        />
                        <span>
                          {item.title} <small style={{ opacity: 0.7 }}>({item.role})</small>
                        </span>
                      </span>
                      <FiExternalLink aria-hidden="true" />
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}
    </aside>
  );
}
