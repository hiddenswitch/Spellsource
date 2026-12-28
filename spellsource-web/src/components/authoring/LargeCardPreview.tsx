import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { FiCheck } from "@react-icons/all-files/fi/FiCheck";
import { FiCopy } from "@react-icons/all-files/fi/FiCopy";
import { FiX } from "@react-icons/all-files/fi/FiX";
import { displayCard } from "../../lib/card-face/portrait";
import CardDisplay from "../collection/card-display";
import BespritedArtwork from "./BespritedArtwork";
import type { AuthoringCardDesc, AuthoringCardEntry } from "../../lib/authoring-types";
import styles from "./card-preview.module.scss";

type CodeTab = "json" | "script";

function renderHighlightedJson(jsonText: string): React.ReactNode[] {
  const tokenRe =
    /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = tokenRe.exec(jsonText)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(jsonText.slice(lastIndex, match.index));
    }
    const token = match[0];
    let cls = styles.tokNumber;
    if (token.startsWith('"')) {
      cls = token.endsWith(":") ? styles.tokKey : styles.tokString;
    } else if (token === "true" || token === "false") {
      cls = styles.tokBool;
    } else if (token === "null") {
      cls = styles.tokNull;
    }
    nodes.push(
      <span key={key++} className={cls}>
        {token}
      </span>
    );
    lastIndex = match.index + token.length;
  }
  if (lastIndex < jsonText.length) {
    nodes.push(jsonText.slice(lastIndex));
  }
  return nodes;
}

export default function LargeCardPreview({
  card,
  entry,
}: {
  card: AuthoringCardDesc;
  entry?: AuthoringCardEntry;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<CodeTab>("json");
  const [copied, setCopied] = useState(false);

  const sprite = card.art?.sprite?.named;
  const src = entry?.artHash
    ? `/art/${encodeURIComponent(entry.artHash)}.png`
    : sprite &&
      (/^(?:https?:\/\/|data:|\/)/.test(sprite)
        ? sprite
        : "/api/art/" + encodeURIComponent(sprite));
  const display = displayCard(card, entry?.artHash);
  const formattedJson = useMemo(() => JSON.stringify(card, null, 2), [card]);
  const hasScript = Boolean(entry?.scriptModule?.source);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  const activeCode = tab === "script" && hasScript ? entry!.scriptModule!.source : formattedJson;

  const handleCopy = () => {
    void navigator.clipboard?.writeText(activeCode).then(() => setCopied(true)).catch(() => undefined);
  };

  const modal =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            className={styles.modalBackdrop}
            role="dialog"
            aria-modal="true"
            aria-label={`${card.name || card.id || "Card"} inspector`}
            data-testid="card-inspector-modal"
            onClick={(event) => {
              if (event.target === event.currentTarget) setOpen(false);
            }}
          >
            <div className={styles.modalDialog}>
              <header className={styles.modalHeader}>
                <div className={styles.modalTitleGroup}>
                  <strong className={styles.modalTitle}>{card.name || card.id || "Card"}</strong>
                  {card.id && <code className={styles.modalCardId}>{card.id}</code>}
                </div>
                <button
                  type="button"
                  className={styles.modalClose}
                  aria-label="Close card inspector"
                  onClick={() => setOpen(false)}
                >
                  <FiX aria-hidden />
                </button>
              </header>

              <div className={styles.modalBody}>
                <div className={styles.modalCardPane}>
                  <div className={styles.modalCardStage}>
                    <CardDisplay draft maxWidth={372} {...(display as Record<string, unknown>)} />
                  </div>
                  {Array.isArray(card.tooltips) && card.tooltips.length > 0 && (
                    <div className={styles.modalTooltips}>
                      <h3>Tooltips</h3>
                      <ul>
                        {card.tooltips.map((t, i) => (
                          <li key={i}>
                            {Array.isArray(t.keywords) && t.keywords.length > 0
                              ? `[${t.keywords.join(", ")}] `
                              : ""}
                            {t.text.replace(/<[^>]+>/g, "")}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {src && (
                    <div className={styles.modalArtworkTools}>
                      <BespritedArtwork
                        src={src}
                        sha256={entry?.artHash ?? undefined}
                        card={entry?.cardKey}
                        nativeCard={Boolean(entry?.asepriteBase64)}
                        nativeSource={entry?.asepriteBase64 ?? undefined}
                      />
                    </div>
                  )}
                </div>

                <aside className={styles.modalCodeSidebar} aria-label="Card code">
                  <div className={styles.codeHeader}>
                    <div className={styles.codeTabs} role="tablist">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "json"}
                        className={styles.codeTab}
                        onClick={() => setTab("json")}
                      >
                        Card JSON
                      </button>
                      {hasScript && (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={tab === "script"}
                          className={styles.codeTab}
                          onClick={() => setTab("script")}
                        >
                          {entry?.scriptModule?.language || "Script"}
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      className={styles.copyButton}
                      onClick={handleCopy}
                      aria-label="Copy code"
                    >
                      {copied ? <FiCheck aria-hidden /> : <FiCopy aria-hidden />}
                      <span>{copied ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                  <pre className={styles.codeBlock} data-testid="card-inspector-code">
                    <code>
                      {tab === "json" ? renderHighlightedJson(formattedJson) : activeCode}
                    </code>
                  </pre>
                </aside>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <div className={styles.cardDetails}>
      <button
        type="button"
        className={styles.cardTrigger}
        aria-label={`Inspect ${card.name || card.id || "card"}`}
        onClick={() => {
          setTab("json");
          setOpen(true);
        }}
      >
        <CardDisplay draft {...(display as Record<string, unknown>)} />
      </button>
      {modal}
    </div>
  );
}
