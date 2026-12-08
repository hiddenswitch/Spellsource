import React, { useMemo, useState } from "react";
import { assignCardArt, contentAddressedArtHash, latestCardArtProposals } from "../../lib/assigned-card-art";
import CardDisplay from "../collection/card-display";
import type {
  ArtVariationBadgeEntry,
  AuthoringCardEntry,
  AuthoringRevision,
  BulkRecodeBatch,
  BulkRecodeRow,
  CardsMap,
} from "../../lib/authoring-types";
import {
  buildBatchApplyPatches,
  countRowsNeedingLlmRecode,
  stageSpreadsheetRowEdit,
  type StagedSpreadsheetEditMap,
} from "../../lib/card-consistency";

export interface SpreadsheetBulkEditorProps {
  projectId: string;
  baseRevisionId: string;
  cardsMap: CardsMap;
  gallery?: ArtVariationBadgeEntry[];
  onGenerateSetArt?: () => void;
  onRevisionCommitted: (revision: AuthoringRevision) => void;
  onPreviewCardInWebGL?: (cardKey: string, cardDesc: AuthoringCardEntry["cardDesc"]) => void;
}

const CARD_TYPES = ["MINION", "SPELL", "WEAPON", "HERO", "HERO_POWER", "ENCHANTMENT", "CLASS"];
const RARITIES = ["FREE", "COMMON", "RARE", "EPIC", "LEGENDARY"];

export const SpreadsheetBulkEditor: React.FC<SpreadsheetBulkEditorProps> = ({
  projectId,
  baseRevisionId,
  cardsMap,
  gallery = [],
  onGenerateSetArt,
  onRevisionCommitted,
  onPreviewCardInWebGL,
}) => {
  // Local staged edits: zero LLM calls occur while editing cells!
  const [stagedEdits, setStagedEdits] = useState<StagedSpreadsheetEditMap>({});
  const [newCardKeyInput, setNewCardKeyInput] = useState("");
  const [isRecoding, setIsRecoding] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reviewBatch, setReviewBatch] = useState<BulkRecodeBatch | null>(null);
  const [approvedKeys, setApprovedKeys] = useState<Set<string>>(new Set());
  const [lastAppliedSnapshot, setLastAppliedSnapshot] = useState<{
    batchId?: string;
    baseCardsMap: CardsMap;
    batchCardKeys: string[];
  } | null>(null);

  const [artSelections, setArtSelections] = useState<Record<string, string>>({});
  const [savingArt, setSavingArt] = useState(false);
  const artChanges = Object.entries(artSelections).filter(([key, hash]) =>
    cardsMap[key] && hash !== contentAddressedArtHash(cardsMap[key].cardDesc.art?.sprite?.named)
  );

  const showArtwork = gallery.length > 0 || Object.values(cardsMap).some(entry =>
    entry.artHash || contentAddressedArtHash(entry.cardDesc.art?.sprite?.named)
  );

  const suggestedArt = useMemo(() => {
    const suggestions: Record<string, string> = {};
    for (const [key, entry] of latestCardArtProposals(gallery)) {
      if (cardsMap[key] && entry.sha256 !== (contentAddressedArtHash(cardsMap[key].cardDesc.art?.sprite?.named) ?? cardsMap[key].artHash))
        suggestions[key] = entry.sha256;
    }
    return suggestions;
  }, [gallery, cardsMap]);

  const saveArt = async () => {
    if (!artChanges.length || savingArt) return;
    setSavingArt(true);
    setErrorMsg(null);
    try {
      const next = { ...cardsMap };
      for (const [key, hash] of artChanges) next[key] = assignCardArt(next[key], hash);
      const res = await fetch("/api/authoring/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "commit_patch", projectId, expectedBaseRevisionId: baseRevisionId,
          proposedCardsMap: next, summary: `Assigned artwork to ${artChanges.length} cards`,
        }),
      });
      const data = await res.json();
      if (res.status === 409) throw new Error("These cards changed in another revision. Reload the project to review the latest art.");
      if (!res.ok || !data.revision) throw new Error(data.error || "Could not save the artwork.");
      setArtSelections({});
      onRevisionCommitted(data.revision);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setSavingArt(false);
    }
  };

  const allCardKeys = useMemo(() => {
    const keys = new Set<string>([...Object.keys(cardsMap), ...Object.keys(stagedEdits)]);
    return Array.from(keys);
  }, [cardsMap, stagedEdits]);

  const dirtyRowsList = useMemo(() => Object.values(stagedEdits), [stagedEdits]);
  const llmRecodeCount = useMemo(
    () => countRowsNeedingLlmRecode(stagedEdits),
    [stagedEdits]
  );
  const pureStatRows = useMemo(
    () => dirtyRowsList.filter((r) => !r.needsLlmRecode),
    [dirtyRowsList]
  );

  const handleCellEdit = (
    cardKey: string,
    patch: Partial<AuthoringCardEntry["cardDesc"]>
  ) => {
    const baseDesc = cardsMap[cardKey]?.cardDesc;
    setStagedEdits((prev) => stageSpreadsheetRowEdit(prev, cardKey, baseDesc, patch));
  };

  const handleAddRow = () => {
    const key =
      newCardKeyInput
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "_") || `minion_custom_${allCardKeys.length + 1}`;
    setStagedEdits((prev) =>
      stageSpreadsheetRowEdit(prev, key, undefined, {
        name: key.replace(/_/g, " "),
        type: "MINION",
        heroClass: "ANY",
        rarity: "COMMON",
        baseManaCost: 2,
        baseAttack: 2,
        baseHp: 3,
        description: "Opener: Deal 1 damage.",
      })
    );
    setNewCardKeyInput("");
  };

  // Pure stat/name/cost edits apply directly over GraphQL CAS patch with zero LLM calls!
  const handleSavePureStatChanges = async () => {
    if (pureStatRows.length === 0) return;
    setErrorMsg(null);
    const approved = new Set(pureStatRows.map((r) => r.cardKey));
    const { patches, nextCardsMap } = buildBatchApplyPatches(cardsMap, pureStatRows, approved);

    const res = await fetch("/api/authoring/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        operation: "commit_patch",
        projectId,
        expectedBaseRevisionId: baseRevisionId,
        patches,
        proposedCardsMap: nextCardsMap,
        summary: `Updated stats on ${pureStatRows.length} spreadsheet row(s)`,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setErrorMsg(json.error || "Failed to save stat edits");
      return;
    }
    setStagedEdits((prev) => {
      const next = { ...prev };
      for (const r of pureStatRows) delete next[r.cardKey];
      return next;
    });
    onRevisionCommitted(json.revision);
  };

  // Explicit user button click triggers LLM recoding + isolated sandbox tests!
  const handleCommitToLlmRecoding = async () => {
    if (dirtyRowsList.length === 0) return;
    setIsRecoding(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/authoring/bulk-recode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "commit_recode",
          projectId,
          baseRevisionId,
          rows: dirtyRowsList,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setErrorMsg(json.error || "Bulk recode failed");
        return;
      }
      const batch = json.batch as BulkRecodeBatch;
      setReviewBatch(batch);
      setApprovedKeys(
        new Set(batch.rows.filter((r) => r.approved !== false).map((r) => r.cardKey))
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRecoding(false);
    }
  };

  const handleApplyApprovedRows = async () => {
    if (!reviewBatch) return;
    setErrorMsg(null);
    const preApplySnapshot: CardsMap = JSON.parse(JSON.stringify(cardsMap));
    const appliedList = Array.from(approvedKeys);

    const res = await fetch("/api/authoring/bulk-recode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "apply_approved",
        projectId,
        baseRevisionId,
        batchId: reviewBatch.id,
        rows: reviewBatch.rows,
        approvedCardKeys: appliedList,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setErrorMsg(json.error || "Failed to apply approved rows");
      return;
    }

    setLastAppliedSnapshot({
      batchId: reviewBatch.id,
      baseCardsMap: preApplySnapshot,
      batchCardKeys: appliedList,
    });
    setReviewBatch(null);
    setStagedEdits((prev) => {
      const next = { ...prev };
      for (const k of appliedList) delete next[k];
      return next;
    });
    onRevisionCommitted(json.revision);
  };

  const handleRevertAppliedBatch = async () => {
    if (!lastAppliedSnapshot) return;
    setErrorMsg(null);
    const res = await fetch("/api/authoring/bulk-recode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "revert_batch",
        projectId,
        batchId: lastAppliedSnapshot.batchId,
        baseCardsMap: lastAppliedSnapshot.baseCardsMap,
        batchCardKeys: lastAppliedSnapshot.batchCardKeys,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setErrorMsg(json.error || "Failed to revert batch");
      return;
    }
    setLastAppliedSnapshot(null);
    onRevisionCommitted(json.revision);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, color: "#e9ecf8" }}>
      {/* Action Header */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "center",
          background: "#16192b",
          padding: "8px 12px",
          borderRadius: 6,
          border: "1px solid #2b3052",
        }}
      >
        <input
          type="text"
          value={newCardKeyInput}
          onChange={(e) => setNewCardKeyInput(e.target.value)}
          placeholder="New card key (e.g. spell_frost_lance)"
          style={{
            background: "#131524",
            color: "#fff",
            border: "1px solid #353b63",
            borderRadius: 4,
            padding: "4px 8px",
            fontSize: 12,
          }}
        />
        <button type="button" onClick={handleAddRow} style={{ fontSize: 12, padding: "4px 10px" }}>
          + Add Card Row
        </button>

        {onGenerateSetArt && Object.keys(cardsMap).length > 0 && (
          <button type="button" onClick={onGenerateSetArt}>Generate set art in chat</button>
        )}
        {Object.keys(suggestedArt).length > 0 && (
          <button type="button" disabled={savingArt} onClick={() => setArtSelections(prev => ({ ...suggestedArt, ...prev }))}>
            Stage suggested artwork
          </button>
        )}
        {artChanges.length > 0 && (
          <button type="button" disabled={savingArt} onClick={saveArt}>
            Save artwork ({artChanges.length})
          </button>
        )}
        {pureStatRows.length > 0 && (
          <button
            type="button"
            onClick={handleSavePureStatChanges}
            style={{
              fontSize: 12,
              padding: "4px 10px",
              background: "#243b55",
              color: "#fff",
              border: "1px solid #4a78a8",
              borderRadius: 4,
            }}
          >
            Save {pureStatRows.length} Pure Stat Edit(s) (0 LLM Calls)
          </button>
        )}

        <button
          type="button"
          disabled={dirtyRowsList.length === 0 || isRecoding}
          onClick={handleCommitToLlmRecoding}
          style={{
            marginLeft: "auto",
            fontSize: 12,
            padding: "5px 12px",
            borderRadius: 5,
            background: dirtyRowsList.length > 0 ? "#6b3e26" : "#22263a",
            border: dirtyRowsList.length > 0 ? "1px solid #fab982" : "1px solid #343a63",
            color: "#fff",
            fontWeight: 600,
            cursor: dirtyRowsList.length > 0 ? "pointer" : "not-allowed",
          }}
        >
          {isRecoding
            ? "Recoding & Running Sandbox JUnit Tests…"
            : `Commit ${dirtyRowsList.length} Changed Row(s) to LLM Recoding (${llmRecodeCount} Text)`}
        </button>

        {dirtyRowsList.length > 0 && (
          <button
            type="button"
            onClick={() => setStagedEdits({})}
            style={{ fontSize: 12, padding: "4px 10px" }}
          >
            Discard Staged
          </button>
        )}

        {lastAppliedSnapshot && (
          <button
            type="button"
            onClick={handleRevertAppliedBatch}
            style={{
              fontSize: 12,
              padding: "4px 10px",
              background: "#5c2129",
              color: "#fff",
              border: "1px solid #c95b6b",
              borderRadius: 4,
            }}
          >
            Revert Last Batch ({lastAppliedSnapshot.batchCardKeys.length} Cards)
          </button>
        )}
      </div>

      {errorMsg && (
        <div
          style={{
            padding: "6px 10px",
            background: "#441c24",
            border: "1px solid #c95b6b",
            borderRadius: 5,
            fontSize: 12,
          }}
        >
          {errorMsg}
        </div>
      )}

      {/* Editable Spreadsheet Table */}
      <div
        style={{
          overflowX: "auto",
          border: "1px solid #2b3052",
          borderRadius: 6,
          background: "#111320",
        }}
      >
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ background: "#191d33", textAlign: "left" }}>
              {showArtwork && <th style={{ padding: 8 }}>Artwork</th>}
              <th style={{ padding: 8 }}>Status</th>
              <th style={{ padding: 8 }}>Card Key</th>
              <th style={{ padding: 8 }}>Name</th>
              <th style={{ padding: 8 }}>Type</th>
              <th style={{ padding: 8 }}>Class</th>
              <th style={{ padding: 8 }}>Rarity</th>
              <th style={{ padding: 8 }}>Mana</th>
              <th style={{ padding: 8 }}>Atk/Dmg</th>
              <th style={{ padding: 8 }}>HP/Dur</th>
              <th style={{ padding: 8, minWidth: 260 }}>Description (Staged Locally Until Commit)</th>
            </tr>
          </thead>
          <tbody>
            {allCardKeys.map((cardKey) => {
              const base = cardsMap[cardKey]?.cardDesc;
              const staged = stagedEdits[cardKey];
              const merged: AuthoringCardEntry["cardDesc"] = {
                ...(base ?? {}),
                ...(staged?.editedFields ?? {}),
              };
              const assignedHash = contentAddressedArtHash(base?.art?.sprite?.named) ?? cardsMap[cardKey]?.artHash;
              const previewHash = artSelections[cardKey] ?? assignedHash;
              const isWeapon = (merged.type || "MINION").toUpperCase() === "WEAPON";

              return (
                <tr
                  key={cardKey}
                  style={{
                    borderTop: "1px solid #222640",
                    background: staged
                      ? staged.needsLlmRecode
                        ? "rgba(250, 185, 130, 0.09)"
                        : "rgba(94, 115, 184, 0.11)"
                      : "transparent",
                  }}
                >
                  {showArtwork && (
                    <td style={{ padding: "4px 8px" }}>
                      {previewHash && <img src={`/art/${previewHash}.png`} alt="" width={48} height={48}
                        style={{ imageRendering: "pixelated", objectFit: "contain" }} />}
                      {gallery.length > 0 && <select aria-label={`Artwork for ${cardKey}`} disabled={!base || savingArt}
                        value={artSelections[cardKey] ?? ""} onChange={e => {
                          const hash = e.target.value;
                          setArtSelections(prev => {
                            const next = { ...prev };
                            if (hash) next[cardKey] = hash;
                            else delete next[cardKey];
                            return next;
                          });
                        }}>
                        <option value="">Keep current art</option>
                        {gallery.map(item => <option key={item.badge} value={item.sha256}>{item.badge} {item.cardKey}</option>)}
                      </select>}
                    </td>
                  )}
                  <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>
                    {!staged ? (
                      <span style={{ opacity: 0.55 }}>Clean</span>
                    ) : staged.needsLlmRecode ? (
                      <span style={{ color: "#fab982", fontWeight: 600 }}>Dirty Text (Staged)</span>
                    ) : (
                      <span style={{ color: "#9ec4f0" }}>Dirty Stats</span>
                    )}
                  </td>
                  <td style={{ padding: "6px 8px", fontFamily: "monospace" }}>{cardKey}</td>
                  <td style={{ padding: "4px 6px" }}>
                    <input
                      type="text"
                      value={merged.name ?? ""}
                      onChange={(e) => handleCellEdit(cardKey, { name: e.target.value })}
                      style={{
                        width: 130,
                        background: "#171a2d",
                        color: "#fff",
                        border: "1px solid #2e3459",
                        padding: "2px 5px",
                      }}
                    />
                  </td>
                  <td style={{ padding: "4px 6px" }}>
                    <select
                      value={(merged.type ?? "MINION").toUpperCase()}
                      onChange={(e) => handleCellEdit(cardKey, { type: e.target.value })}
                      style={{ background: "#171a2d", color: "#fff", border: "1px solid #2e3459" }}
                    >
                      {CARD_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td style={{ padding: "4px 6px" }}>
                    <input
                      type="text"
                      value={merged.heroClass ?? "ANY"}
                      onChange={(e) =>
                        handleCellEdit(cardKey, { heroClass: e.target.value.toUpperCase() })
                      }
                      style={{
                        width: 72,
                        background: "#171a2d",
                        color: "#fff",
                        border: "1px solid #2e3459",
                        padding: "2px 5px",
                      }}
                    />
                  </td>
                  <td style={{ padding: "4px 6px" }}>
                    <select
                      value={(merged.rarity ?? "COMMON").toUpperCase()}
                      onChange={(e) => handleCellEdit(cardKey, { rarity: e.target.value })}
                      style={{ background: "#171a2d", color: "#fff", border: "1px solid #2e3459" }}
                    >
                      {RARITIES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td style={{ padding: "4px 6px" }}>
                    <input
                      type="number"
                      value={merged.baseManaCost ?? 0}
                      onChange={(e) =>
                        handleCellEdit(cardKey, { baseManaCost: Number(e.target.value) })
                      }
                      style={{
                        width: 52,
                        background: "#171a2d",
                        color: "#fff",
                        border: "1px solid #2e3459",
                        padding: "2px 5px",
                      }}
                    />
                  </td>
                  <td style={{ padding: "4px 6px" }}>
                    <input
                      type="number"
                      value={isWeapon ? merged.damage ?? 0 : merged.baseAttack ?? 0}
                      onChange={(e) =>
                        handleCellEdit(
                          cardKey,
                          isWeapon
                            ? { damage: Number(e.target.value) }
                            : { baseAttack: Number(e.target.value) }
                        )
                      }
                      style={{
                        width: 52,
                        background: "#171a2d",
                        color: "#fff",
                        border: "1px solid #2e3459",
                        padding: "2px 5px",
                      }}
                    />
                  </td>
                  <td style={{ padding: "4px 6px" }}>
                    <input
                      type="number"
                      value={isWeapon ? merged.durability ?? 1 : merged.baseHp ?? 1}
                      onChange={(e) =>
                        handleCellEdit(
                          cardKey,
                          isWeapon
                            ? { durability: Number(e.target.value) }
                            : { baseHp: Number(e.target.value) }
                        )
                      }
                      style={{
                        width: 52,
                        background: "#171a2d",
                        color: "#fff",
                        border: "1px solid #2e3459",
                        padding: "2px 5px",
                      }}
                    />
                  </td>
                  <td style={{ padding: "4px 6px" }}>
                    <input
                      type="text"
                      value={merged.description ?? ""}
                      onChange={(e) => handleCellEdit(cardKey, { description: e.target.value })}
                      placeholder="Card text (e.g. Opener: Deal 3 damage.)"
                      style={{
                        width: "100%",
                        background: "#171a2d",
                        color: "#fff",
                        border: "1px solid #2e3459",
                        padding: "2px 6px",
                      }}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Side-by-Side CardDesc Diff + Sandbox Test Review Modal */}
      {reviewBatch && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            background: "#14172a",
            border: "2px solid #fab982",
            borderRadius: 8,
            padding: 14,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong>
              Bulk Recode & Sandbox Verification Review ({reviewBatch.rows.length} Row(s))
            </strong>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                onClick={handleApplyApprovedRows}
                disabled={approvedKeys.size === 0}
                style={{
                  fontSize: 12,
                  padding: "5px 12px",
                  background: "#2a6f4e",
                  color: "#fff",
                  border: "1px solid #48a97b",
                  borderRadius: 4,
                  fontWeight: 600,
                }}
              >
                Apply Approved Rows ({approvedKeys.size})
              </button>
              <button
                type="button"
                onClick={() => setReviewBatch(null)}
                style={{
                  fontSize: 12,
                  padding: "5px 12px",
                  background: "#5c2129",
                  color: "#fff",
                  border: "1px solid #c95b6b",
                  borderRadius: 4,
                }}
              >
                Revert / Discard Batch
              </button>
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 12, maxHeight: 480, overflowY: "auto" }}>
            {reviewBatch.rows.map((row: BulkRecodeRow) => {
              const checked = approvedKeys.has(row.cardKey);
              const proposed = row.proposedCardDesc ?? {
                ...row.originalCardDesc,
                ...row.editedFields,
              };
              return (
                <div
                  key={row.cardKey}
                  style={{
                    background: "#1a1e36",
                    border: "1px solid #2e3459",
                    borderRadius: 6,
                    padding: 10,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setApprovedKeys((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(row.cardKey);
                            else next.delete(row.cardKey);
                            return next;
                          });
                        }}
                      />
                      {row.cardKey} — {proposed.name}
                    </label>
                    <span
                      style={{
                        fontSize: 11,
                        padding: "2px 8px",
                        borderRadius: 10,
                        background: row.sandboxPassed ? "#1d4d38" : "#5c2129",
                        color: "#fff",
                      }}
                    >
                      {row.sandboxPassed ? "SANDBOX JIT + GYM PASSED" : "SANDBOX FAILED"}
                    </span>
                    {onPreviewCardInWebGL && (
                      <button
                        type="button"
                        onClick={() => onPreviewCardInWebGL(row.cardKey, proposed)}
                        style={{ marginLeft: "auto", fontSize: 11 }}
                      >
                        Play Row in WebGL
                      </button>
                    )}
                  </div>

                  {/* Side-by-Side Diff + Visual Preview */}
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 10 }}>
                    <div>
                      <div style={{ fontSize: 11, opacity: 0.7, marginBottom: 3 }}>
                        Before (`CardDesc`)
                      </div>
                      <pre
                        style={{
                          background: "#101220",
                          padding: 8,
                          borderRadius: 4,
                          fontSize: 11,
                          maxHeight: 180,
                          overflow: "auto",
                          margin: 0,
                        }}
                      >
                        {JSON.stringify(row.originalCardDesc, null, 2)}
                      </pre>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: "#fab982", marginBottom: 3 }}>
                        Proposed Recoded (`CardDesc`)
                      </div>
                      <pre
                        style={{
                          background: "#101220",
                          padding: 8,
                          borderRadius: 4,
                          fontSize: 11,
                          maxHeight: 180,
                          overflow: "auto",
                          margin: 0,
                        }}
                      >
                        {JSON.stringify(proposed, null, 2)}
                      </pre>
                    </div>
                    <div style={{ transform: "scale(0.68)", transformOrigin: "top left", width: 170, height: 220 }}>
                      <CardDisplay
                        {...(proposed as Record<string, unknown>)}
                        baseAttack={proposed.baseAttack ?? proposed.damage}
                        baseHp={proposed.baseHp ?? proposed.durability}
                      />
                    </div>
                  </div>

                  {(row.consistencyWarnings?.length || row.sandboxAssertions?.length) ? (
                    <div style={{ fontSize: 11, opacity: 0.85 }}>
                      {row.consistencyWarnings?.map((w, i) => (
                        <div key={i} style={{ color: "#fab982" }}>
                          • {w}
                        </div>
                      ))}
                      {row.sandboxAssertions?.map((a, i) => (
                        <div key={i} style={{ color: a.passed ? "#81b29a" : "#e07a5f" }}>
                          ✓ {a.name}: {a.message}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default SpreadsheetBulkEditor;
