import {
  CommitAuthoringProjectPatchDocument,
  MutateAuthoringBulkRecodeDocument,
} from "../../__generated__/client";
import { useAuthoringApolloClient } from "../../lib/apollo";
import { hydrateAuthoringRevisionFromGql } from "../../lib/authoring-graphql-workspace";
import {actionFailure} from "../../lib/workshop-client-error";
import {sanitizeWorkshopErrorText} from "../../lib/authoring-error-display";
import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type FilterFn,
  type SortingState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  assignCardArt,
  contentAddressedArtHash,
  latestCardArtProposals,
} from "../../lib/assigned-card-art";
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
import { SideBySideCardDiff } from "./CodeMirrorEditor";
import { broadcastAuthoringProjectUpdate } from "./useAuthoringProjectSync";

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

export interface ParsedBulkPasteRow {
  cardKey: string;
  patch: Partial<AuthoringCardEntry["cardDesc"]>;
}

function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function slugifyCardKey(cardType: string, rawName: string, fallbackIndex: number): string {
  const prefix = (cardType || "MINION").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
  const slug = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!slug) {
    return `${prefix}_pasted_${fallbackIndex}`;
  }
  return slug.startsWith(`${prefix}_`) ? slug : `${prefix}_${slug}`;
}

/**
 * Parses bulk TSV or CSV lines (`name\ttype\tmana\tattack\thp\tdescription`, or with leading
 * `cardKey`, or 2-column `name\tdescription`) into local staged spreadsheet edits with zero LLM calls.
 */
export function parseBulkPasteRows(
  rawText: string,
  existingCardsMap: CardsMap = {}
): ParsedBulkPasteRow[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) {
    return [];
  }

  const existingByNormalizedName = new Map<string, string>();
  for (const [key, entry] of Object.entries(existingCardsMap)) {
    const nm = entry.cardDesc.name?.trim().toLowerCase();
    if (nm) {
      existingByNormalizedName.set(nm, key);
    }
  }

  const usedKeys = new Set<string>();
  const results: ParsedBulkPasteRow[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const cols = line.includes("\t")
      ? line.split("\t").map((c) => c.trim())
      : splitCsvLine(line);

    if (cols.every((c) => !c)) {
      continue;
    }

    // Skip optional header row
    const firstLower = cols[0].toLowerCase();
    const secondLower = (cols[1] ?? "").toLowerCase();
    if (
      idx === 0 &&
      ((firstLower === "name" && (secondLower === "type" || secondLower === "description")) ||
        ((firstLower === "cardkey" || firstLower === "card_key" || firstLower === "id") &&
          secondLower === "name"))
    ) {
      continue;
    }

    let explicitKey = "";
    let name = "";
    let rawType = "MINION";
    let rawMana = "2";
    let rawAtk = "2";
    let rawHp = "2";
    let description = "";

    const looksLikeExplicitKey =
      cols.length >= 7 &&
      /^[a-z0-9_]+$/.test(cols[0]) &&
      /^(minion|spell|weapon|hero|token|enchantment|equipment|class|quest|secret)_/.test(cols[0]);

    if (looksLikeExplicitKey) {
      [explicitKey, name, rawType, rawMana, rawAtk, rawHp] = cols;
      description = cols.slice(6).join(" ").trim();
    } else if (cols.length >= 6) {
      [name, rawType, rawMana, rawAtk, rawHp] = cols;
      description = cols.slice(5).join(" ").trim();
    } else if (cols.length === 2) {
      [name, description] = cols;
    } else {
      name = cols[0] ?? `Pasted Card ${idx + 1}`;
      rawType = cols[1] || "MINION";
      rawMana = cols[2] ?? "2";
      rawAtk = cols[3] ?? "2";
      rawHp = cols[4] ?? "2";
      description = cols.slice(5).join(" ").trim();
    }

    const normalizedTypeCandidate = (rawType || "MINION").trim().toUpperCase();
    const cardType = CARD_TYPES.includes(normalizedTypeCandidate)
      ? normalizedTypeCandidate
      : "MINION";

    const parsedMana = Number.isFinite(Number(rawMana)) && rawMana !== "" ? Number(rawMana) : 0;
    const parsedAtk = Number.isFinite(Number(rawAtk)) && rawAtk !== "" ? Number(rawAtk) : 0;
    const parsedHp = Number.isFinite(Number(rawHp)) && rawHp !== "" ? Number(rawHp) : 1;

    let cardKey =
      explicitKey ||
      (existingCardsMap[name] ? name : "") ||
      existingByNormalizedName.get(name.toLowerCase()) ||
      slugifyCardKey(cardType, name, results.length + 1);

    if (usedKeys.has(cardKey) && !existingCardsMap[cardKey]) {
      let suffix = 2;
      while (usedKeys.has(`${cardKey}_${suffix}`)) {
        suffix++;
      }
      cardKey = `${cardKey}_${suffix}`;
    }
    usedKeys.add(cardKey);

    const isExisting = Boolean(existingCardsMap[cardKey]);
    const patch: Partial<AuthoringCardEntry["cardDesc"]> = {
      name: name || cardKey.replace(/_/g, " "),
      type: cardType,
      baseManaCost: parsedMana,
      description,
    };

    if (!isExisting) {
      patch.heroClass = "ANY";
      patch.rarity = "COMMON";
    }

    if (cardType === "WEAPON") {
      patch.damage = parsedAtk;
      patch.durability = Math.max(1, parsedHp);
    } else if (cardType === "MINION") {
      patch.baseAttack = parsedAtk;
      patch.baseHp = Math.max(1, parsedHp);
    }

    results.push({ cardKey, patch });
  }

  return results;
}

interface SpreadsheetTableRow {
  cardKey: string;
  base?: AuthoringCardEntry["cardDesc"];
  staged?: BulkRecodeRow;
  merged: AuthoringCardEntry["cardDesc"];
  name: string;
  type: string;
  heroClass: string;
  rarity: string;
  manaCost: number;
  attackOrDamage: number;
  hpOrDurability: number;
  description: string;
  isWeapon: boolean;
  previewHash?: string | null;
}

interface SpreadsheetTableMeta {
  artSelections: Record<string, string>;
  savingArt: boolean;
  gallery: ArtVariationBadgeEntry[];
  onSelectArt: (cardKey: string, sha256: string) => void;
  onCellEdit: (cardKey: string, patch: Partial<AuthoringCardEntry["cardDesc"]>) => void;
}

const spreadsheetGlobalFilterFn: FilterFn<SpreadsheetTableRow> = (
  row,
  _columnId,
  filterValue: { query: string; typeFilter: string }
) => {
  const { query, typeFilter } = filterValue ?? { query: "", typeFilter: "ALL" };
  if (typeFilter && typeFilter !== "ALL" && row.original.type !== typeFilter) {
    return false;
  }
  const q = (query || "").trim().toLowerCase();
  if (!q) {
    return true;
  }
  return (
    row.original.cardKey.toLowerCase().includes(q) ||
    row.original.name.toLowerCase().includes(q) ||
    row.original.description.toLowerCase().includes(q) ||
    row.original.heroClass.toLowerCase().includes(q)
  );
};

export const SpreadsheetBulkEditor: React.FC<SpreadsheetBulkEditorProps> = ({
  projectId,
  baseRevisionId,
  cardsMap,
  gallery = [],
  onGenerateSetArt,
  onRevisionCommitted,
  onPreviewCardInWebGL,
}) => {
  const apolloClient = useAuthoringApolloClient();
  // Local staged edits: zero LLM calls occur while editing cells or pasting TSV/CSV!
  const [stagedEdits, setStagedEdits] = useState<StagedSpreadsheetEditMap>({});
  const [newCardKeyInput, setNewCardKeyInput] = useState("");
  const [isRecoding, setIsRecoding] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reviewBatch, setReviewBatch] = useState<BulkRecodeBatch | null>(null);
  const [approvedKeys, setApprovedKeys] = useState<Set<string>>(new Set());
  const [lastAppliedSnapshot, setLastAppliedSnapshot] = useState<{
    batchId?: string;
    appliedRevisionId: string;
    batchCardKeys: string[];
  } | null>(null);

  // Search, type filter, sorting, and bulk TSV/CSV paste drawer state
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("ALL");
  const [sorting, setSorting] = useState<SortingState>([]);
  const [pasteDrawerOpen, setPasteDrawerOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");

  const [artSelections, setArtSelections] = useState<Record<string, string>>({});
  const [savingArt, setSavingArt] = useState(false);

  const commitAndBroadcastRevision = useCallback(
    (revision: AuthoringRevision) => {
      if (revision?.id) {
        broadcastAuthoringProjectUpdate(projectId, revision.id);
      }
      onRevisionCommitted(revision);
    },
    [projectId, onRevisionCommitted]
  );

  const artChanges = Object.entries(artSelections).filter(
    ([key, hash]) =>
      cardsMap[key] && hash !== contentAddressedArtHash(cardsMap[key].cardDesc.art?.sprite?.named)
  );

  const showArtwork =
    gallery.length > 0 ||
    Object.values(cardsMap).some(
      (entry) => entry.artHash || contentAddressedArtHash(entry.cardDesc.art?.sprite?.named)
    );

  const suggestedArt = useMemo(() => {
    const suggestions: Record<string, string> = {};
    for (const [key, entry] of latestCardArtProposals(gallery)) {
      if (
        cardsMap[key] &&
        entry.sha256 !==
          (contentAddressedArtHash(cardsMap[key].cardDesc.art?.sprite?.named) ??
            cardsMap[key].artHash)
      ) {
        suggestions[key] = entry.sha256;
      }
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
      const res = await apolloClient.mutate({
        mutation: CommitAuthoringProjectPatchDocument,
        variables: {
          input: {
            projectId,
            expectedBaseRevisionId: baseRevisionId,
            proposedCardsMapJson: JSON.stringify(next),
            artAssignmentsJson: JSON.stringify(
              artChanges.map(([cardKey, hash]) => ({
                cardKey,
                url: gallery.find((item) => item.sha256 === hash)?.artUrl,
              }))
            ),
            summary: `Assigned artwork to ${artChanges.length} cards`,
          },
        },
      });
      const patchResult = res.data?.commitAuthoringProjectPatch;
      if (patchResult && !patchResult.ok && patchResult.conflictJson) {
        throw new Error(
          "These cards changed in another revision. Reload the project to review the latest art."
        );
      }
      const hydrated = hydrateAuthoringRevisionFromGql(patchResult?.revision);
      if (!patchResult?.ok || !hydrated) {
        throw new Error("Could not save the artwork.");
      }
      setArtSelections({});
      commitAndBroadcastRevision(hydrated);
    } catch (error) {
      setErrorMsg(actionFailure(error, "Could not update the selected cards."));
    } finally {
      setSavingArt(false);
    }
  };

  const allCardKeys = useMemo(() => {
    const keys = new Set<string>([...Object.keys(cardsMap), ...Object.keys(stagedEdits)]);
    return Array.from(keys);
  }, [cardsMap, stagedEdits]);

  const dirtyRowsList = useMemo(() => Object.values(stagedEdits), [stagedEdits]);
  const llmRecodeCount = useMemo(() => countRowsNeedingLlmRecode(stagedEdits), [stagedEdits]);
  const pureStatRows = useMemo(
    () => dirtyRowsList.filter((r) => !r.needsLlmRecode),
    [dirtyRowsList]
  );

  const cardsMapRef = useRef(cardsMap);
  cardsMapRef.current = cardsMap;

  const handleCellEdit = useCallback(
    (cardKey: string, patch: Partial<AuthoringCardEntry["cardDesc"]>) => {
      const baseDesc = cardsMapRef.current[cardKey]?.cardDesc;
      setStagedEdits((prev) => stageSpreadsheetRowEdit(prev, cardKey, baseDesc, patch));
    },
    []
  );

  const handleSelectArt = useCallback((cardKey: string, hash: string) => {
    setArtSelections((prev) => {
      const next = { ...prev };
      if (hash) next[cardKey] = hash;
      else delete next[cardKey];
      return next;
    });
  }, []);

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

  const handleStageBulkPaste = () => {
    const parsedRows = parseBulkPasteRows(pasteText, cardsMap);
    if (parsedRows.length === 0) {
      setErrorMsg("No valid TSV/CSV card rows found to stage.");
      return;
    }
    setErrorMsg(null);
    setStagedEdits((prev) => {
      let next = prev;
      for (const item of parsedRows) {
        const baseDesc = cardsMap[item.cardKey]?.cardDesc;
        next = stageSpreadsheetRowEdit(next, item.cardKey, baseDesc, item.patch);
      }
      return next;
    });
    setPasteText("");
    setPasteDrawerOpen(false);
  };

  // Pure stat/name/cost edits apply directly over GraphQL CAS patch with zero LLM calls!
  const handleSavePureStatChanges = async () => {
    if (pureStatRows.length === 0) return;
    setErrorMsg(null);
    const approved = new Set(pureStatRows.map((r) => r.cardKey));
    const { patches, nextCardsMap } = buildBatchApplyPatches(cardsMap, pureStatRows, approved);

    try {
      const res = await apolloClient.mutate({
        mutation: CommitAuthoringProjectPatchDocument,
        variables: {
          input: {
            projectId,
            expectedBaseRevisionId: baseRevisionId,
            patchesJson: JSON.stringify(patches),
            proposedCardsMapJson: JSON.stringify(nextCardsMap),
            summary: `Updated stats on ${pureStatRows.length} spreadsheet row(s)`,
          },
        },
      });
      const patchResult = res.data?.commitAuthoringProjectPatch;
      const hydrated = hydrateAuthoringRevisionFromGql(patchResult?.revision);
      if (!patchResult?.ok || !hydrated) {
        setErrorMsg(
          sanitizeWorkshopErrorText(
            patchResult?.conflictJson
              ? "These cards changed in another revision. Reload before saving."
              : "Failed to save stat edits"
          )
        );
        return;
      }
      setStagedEdits((prev) => {
        const next = { ...prev };
        for (const r of pureStatRows) delete next[r.cardKey];
        return next;
      });
      commitAndBroadcastRevision(hydrated);
    } catch (err) {
      setErrorMsg(sanitizeWorkshopErrorText(err instanceof Error ? err.message : "Failed to save stat edits"));
    }
  };

  // Explicit user button click triggers LLM recoding + isolated sandbox tests!
  const handleCommitToLlmRecoding = async () => {
    if (dirtyRowsList.length === 0) return;
    setIsRecoding(true);
    setErrorMsg(null);
    try {
      const res = await apolloClient.mutate({
        mutation: MutateAuthoringBulkRecodeDocument,
        variables: {
          input: {
            action: "commit_recode",
            projectId,
            baseRevisionId,
            rowsJson: JSON.stringify(dirtyRowsList),
          },
        },
      });
      const raw = res.data?.mutateAuthoringBulkRecode?.resultJson;
      const json = raw ? (JSON.parse(raw) as { status?: number; error?: string; batch?: BulkRecodeBatch }) : {};
      if ((json.status && json.status >= 400) || !json.batch) {
        setErrorMsg(sanitizeWorkshopErrorText(json.error || "Bulk recode failed"));
        return;
      }
      const batch = json.batch;
      setReviewBatch(batch);
      setApprovedKeys(
        new Set(batch.rows.filter((r) => r.approved !== false).map((r) => r.cardKey))
      );
    } catch (err) {
      setErrorMsg(actionFailure(err, "Could not update the selected cards."));
    } finally {
      setIsRecoding(false);
    }
  };

  const handleApplyApprovedRows = async () => {
    if (!reviewBatch) return;
    setErrorMsg(null);
    const appliedList = Array.from(approvedKeys);

    try {
      const res = await apolloClient.mutate({
        mutation: MutateAuthoringBulkRecodeDocument,
        variables: {
          input: {
            action: "apply_approved",
            projectId,
            baseRevisionId: reviewBatch.baseRevisionId,
            batchId: reviewBatch.id,
            rowsJson: JSON.stringify(reviewBatch.rows),
            approvedCardKeys: appliedList,
          },
        },
      });
      const payload = res.data?.mutateAuthoringBulkRecode;
      const json = payload?.resultJson
        ? (JSON.parse(payload.resultJson) as { status?: number; error?: string; revision?: AuthoringRevision })
        : {};
      const revision = hydrateAuthoringRevisionFromGql(payload?.revision) ?? json.revision;
      if ((json.status && json.status >= 400) || !revision) {
        setErrorMsg(sanitizeWorkshopErrorText(json.error || "Failed to apply approved rows"));
        return;
      }

      setLastAppliedSnapshot({
        batchId: reviewBatch.id,
        appliedRevisionId: revision.id,
        batchCardKeys: appliedList,
      });
      setReviewBatch(null);
      setStagedEdits((prev) => {
        const next = { ...prev };
        for (const k of appliedList) delete next[k];
        return next;
      });
      commitAndBroadcastRevision(revision);
    } catch (err) {
      setErrorMsg(sanitizeWorkshopErrorText(err instanceof Error ? err.message : "Failed to apply approved rows"));
    }
  };

  const handleRevertAppliedBatch = async () => {
    if (!lastAppliedSnapshot) return;
    setErrorMsg(null);
    try {
      const res = await apolloClient.mutate({
        mutation: MutateAuthoringBulkRecodeDocument,
        variables: {
          input: {
            action: "revert_batch",
            projectId,
            batchId: lastAppliedSnapshot.batchId ?? null,
            baseRevisionId: lastAppliedSnapshot.appliedRevisionId,
            batchCardKeys: lastAppliedSnapshot.batchCardKeys,
          },
        },
      });
      const payload = res.data?.mutateAuthoringBulkRecode;
      const json = payload?.resultJson
        ? (JSON.parse(payload.resultJson) as { status?: number; error?: string; revision?: AuthoringRevision })
        : {};
      const revision = hydrateAuthoringRevisionFromGql(payload?.revision) ?? json.revision;
      if ((json.status && json.status >= 400) || !revision) {
        setErrorMsg(sanitizeWorkshopErrorText(json.error || "Failed to revert batch"));
        return;
      }
      setLastAppliedSnapshot(null);
      commitAndBroadcastRevision(revision);
    } catch (err) {
      setErrorMsg(sanitizeWorkshopErrorText(err instanceof Error ? err.message : "Failed to revert batch"));
    }
  };

  const tableData = useMemo<SpreadsheetTableRow[]>(() => {
    return allCardKeys.map((cardKey) => {
      const base = cardsMap[cardKey]?.cardDesc;
      const staged = stagedEdits[cardKey];
      const merged: AuthoringCardEntry["cardDesc"] = {
        ...base,
        ...staged?.editedFields,
      };
      const type = (merged.type ?? "MINION").toUpperCase();
      const isWeapon = type === "WEAPON";
      const assignedHash =
        contentAddressedArtHash(base?.art?.sprite?.named) ?? cardsMap[cardKey]?.artHash ?? null;
      const previewHash = artSelections[cardKey] ?? assignedHash;

      return {
        cardKey,
        base,
        staged,
        merged,
        name: merged.name ?? "",
        type,
        heroClass: (merged.heroClass ?? "ANY").toUpperCase(),
        rarity: (merged.rarity ?? "COMMON").toUpperCase(),
        manaCost: merged.baseManaCost ?? 0,
        attackOrDamage: isWeapon ? merged.damage ?? 0 : merged.baseAttack ?? 0,
        hpOrDurability: isWeapon ? merged.durability ?? 1 : merged.baseHp ?? 1,
        description: merged.description ?? "",
        isWeapon,
        previewHash,
      };
    });
  }, [allCardKeys, cardsMap, stagedEdits, artSelections]);

  const columns = useMemo<ColumnDef<SpreadsheetTableRow>[]>(() => {
    const cols: ColumnDef<SpreadsheetTableRow>[] = [];

    if (showArtwork) {
      cols.push({
        id: "artwork",
        header: "Artwork",
        enableSorting: false,
        cell: ({ row, table: tbl }) => {
          const meta = tbl.options.meta as SpreadsheetTableMeta;
          const { cardKey, base, previewHash } = row.original;
          return (
            <>
              {previewHash && (
                <img
                  src={meta.gallery.find(item => item.sha256 === previewHash)?.artUrl ?? `/art/${previewHash}.png`}
                  alt=""
                  width={48}
                  height={48}
                  style={{ imageRendering: "pixelated", objectFit: "contain" }}
                />
              )}
              {meta.gallery.length > 0 && (
                <select
                  aria-label={`Artwork for ${cardKey}`}
                  disabled={!base || meta.savingArt}
                  value={meta.artSelections[cardKey] ?? ""}
                  onChange={(e) => meta.onSelectArt(cardKey, e.target.value)}
                >
                  <option value="">Keep current art</option>
                  {meta.gallery.map((item) => (
                    <option key={item.badge} value={item.sha256}>
                      {item.badge} {item.cardKey}
                    </option>
                  ))}
                </select>
              )}
            </>
          );
        },
      });
    }

    cols.push(
      {
        id: "status",
        header: "Status",
        enableSorting: false,
        cell: ({ row }) => {
          const { staged } = row.original;
          if (!staged) {
            return <span style={{ color: "#bcbcbc" }}>Clean</span>;
          }
          if (staged.needsLlmRecode) {
            return <span style={{ color: "#fab982", fontWeight: 600 }}>Dirty Text (Staged)</span>;
          }
          return <span style={{ color: "#9ec4f0" }}>Dirty Stats</span>;
        },
      },
      {
        id: "cardKey",
        accessorKey: "cardKey",
        header: "Card Key",
        enableSorting: true,
        cell: ({ row }) => (
          <span style={{ fontFamily: "monospace" }}>{row.original.cardKey}</span>
        ),
      },
      {
        id: "name",
        accessorKey: "name",
        header: "Name",
        enableSorting: true,
        cell: ({ row, table: tbl }) => {
          const meta = tbl.options.meta as SpreadsheetTableMeta;
          const { cardKey, name } = row.original;
          return (
            <input
              type="text"
              aria-label={`Name for ${cardKey}`}
              value={name}
              onChange={(e) => meta.onCellEdit(cardKey, { name: e.target.value })}
              style={{
                width: 130,
                background: "#171a2d",
                color: "#fff",
                border: "1px solid #2e3459",
                padding: "2px 5px",
              }}
            />
          );
        },
      },
      {
        id: "type",
        accessorKey: "type",
        header: "Type",
        enableSorting: true,
        cell: ({ row, table: tbl }) => {
          const meta = tbl.options.meta as SpreadsheetTableMeta;
          const { cardKey, type } = row.original;
          return (
            <select
              aria-label={`Type for ${cardKey}`}
              value={type}
              onChange={(e) => meta.onCellEdit(cardKey, { type: e.target.value })}
              style={{ background: "#171a2d", color: "#fff", border: "1px solid #2e3459" }}
            >
              {CARD_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          );
        },
      },
      {
        id: "heroClass",
        accessorKey: "heroClass",
        header: "Class",
        enableSorting: true,
        cell: ({ row, table: tbl }) => {
          const meta = tbl.options.meta as SpreadsheetTableMeta;
          const { cardKey, heroClass } = row.original;
          return (
            <input
              type="text"
              aria-label={`Class for ${cardKey}`}
              value={heroClass}
              onChange={(e) =>
                meta.onCellEdit(cardKey, { heroClass: e.target.value.toUpperCase() })
              }
              style={{
                width: 72,
                background: "#171a2d",
                color: "#fff",
                border: "1px solid #2e3459",
                padding: "2px 5px",
              }}
            />
          );
        },
      },
      {
        id: "rarity",
        accessorKey: "rarity",
        header: "Rarity",
        enableSorting: false,
        cell: ({ row, table: tbl }) => {
          const meta = tbl.options.meta as SpreadsheetTableMeta;
          const { cardKey, rarity } = row.original;
          return (
            <select
              aria-label={`Rarity for ${cardKey}`}
              value={rarity}
              onChange={(e) => meta.onCellEdit(cardKey, { rarity: e.target.value })}
              style={{ background: "#171a2d", color: "#fff", border: "1px solid #2e3459" }}
            >
              {RARITIES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          );
        },
      },
      {
        id: "manaCost",
        accessorKey: "manaCost",
        header: "Mana",
        enableSorting: true,
        sortDescFirst: false,
        cell: ({ row, table: tbl }) => {
          const meta = tbl.options.meta as SpreadsheetTableMeta;
          const { cardKey, manaCost } = row.original;
          return (
            <input
              type="number"
              aria-label={`Mana for ${cardKey}`}
              value={manaCost}
              onChange={(e) =>
                meta.onCellEdit(cardKey, { baseManaCost: Number(e.target.value) })
              }
              style={{
                width: 52,
                background: "#171a2d",
                color: "#fff",
                border: "1px solid #2e3459",
                padding: "2px 5px",
              }}
            />
          );
        },
      },
      {
        id: "attackOrDamage",
        accessorKey: "attackOrDamage",
        header: "Atk/Dmg",
        enableSorting: true,
        sortDescFirst: false,
        cell: ({ row, table: tbl }) => {
          const meta = tbl.options.meta as SpreadsheetTableMeta;
          const { cardKey, attackOrDamage, isWeapon } = row.original;
          return (
            <input
              type="number"
              aria-label={`Attack for ${cardKey}`}
              value={attackOrDamage}
              onChange={(e) =>
                meta.onCellEdit(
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
          );
        },
      },
      {
        id: "hpOrDurability",
        accessorKey: "hpOrDurability",
        header: "HP/Dur",
        enableSorting: true,
        sortDescFirst: false,
        cell: ({ row, table: tbl }) => {
          const meta = tbl.options.meta as SpreadsheetTableMeta;
          const { cardKey, hpOrDurability, isWeapon } = row.original;
          return (
            <input
              type="number"
              aria-label={`HP for ${cardKey}`}
              value={hpOrDurability}
              onChange={(e) =>
                meta.onCellEdit(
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
          );
        },
      },
      {
        id: "description",
        accessorKey: "description",
        header: "Description (Staged Locally Until Commit)",
        enableSorting: false,
        cell: ({ row, table: tbl }) => {
          const meta = tbl.options.meta as SpreadsheetTableMeta;
          const { cardKey, description } = row.original;
          return (
            <input
              type="text"
              aria-label={`Description for ${cardKey}`}
              value={description}
              onChange={(e) => meta.onCellEdit(cardKey, { description: e.target.value })}
              placeholder="Card text (e.g. Opener: Deal 3 damage.)"
              style={{
                width: "100%",
                minWidth: 240,
                background: "#171a2d",
                color: "#fff",
                border: "1px solid #2e3459",
                padding: "2px 6px",
              }}
            />
          );
        },
      }
    );

    return cols;
  }, [showArtwork]);

  const globalFilterValue = useMemo(
    () => ({ query: searchQuery, typeFilter }),
    [searchQuery, typeFilter]
  );

  const table = useReactTable({
    data: tableData,
    columns,
    state: {
      sorting,
      globalFilter: globalFilterValue,
    },
    onSortingChange: setSorting,
    globalFilterFn: spreadsheetGlobalFilterFn,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.cardKey,
    meta: {
      artSelections,
      savingArt,
      gallery,
      onSelectArt: handleSelectArt,
      onCellEdit: handleCellEdit,
    } satisfies SpreadsheetTableMeta,
  });

  const tableRows = table.getRowModel().rows;
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const rowVirtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 40,
    overscan: 8,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();
  const scrollClientHeight = scrollContainerRef.current?.clientHeight ?? 0;
  // Overscan fallback when scroll container height is 0 in headless/JSDOM tests so all rows render
  const useHeadlessFullRender = scrollClientHeight === 0 || virtualItems.length === 0;

  const visibleRowEntries = useHeadlessFullRender
    ? tableRows.map((row, index) => ({ row, index }))
    : virtualItems.map((vItem) => ({ row: tableRows[vItem.index], index: vItem.index }));

  const paddingTop =
    !useHeadlessFullRender && virtualItems.length > 0 ? virtualItems[0]?.start ?? 0 : 0;
  const paddingBottom =
    !useHeadlessFullRender && virtualItems.length > 0
      ? rowVirtualizer.getTotalSize() - (virtualItems[virtualItems.length - 1]?.end ?? 0)
      : 0;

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

        <button
          type="button"
          onClick={() => setPasteDrawerOpen((open) => !open)}
          style={{ fontSize: 12, padding: "4px 10px" }}
        >
          Paste Rows (TSV/CSV)
        </button>

        <input
          type="search"
          aria-label="Filter spreadsheet cards"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search key, name, or text…"
          style={{
            background: "#131524",
            color: "#fff",
            border: "1px solid #353b63",
            borderRadius: 4,
            padding: "4px 8px",
            fontSize: 12,
            width: 170,
          }}
        />

        <select
          aria-label="Filter by card type"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          style={{
            background: "#131524",
            color: "#fff",
            border: "1px solid #353b63",
            borderRadius: 4,
            padding: "4px 6px",
            fontSize: 12,
          }}
        >
          <option value="ALL">All Types ({tableData.length})</option>
          {CARD_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>

        {onGenerateSetArt && Object.keys(cardsMap).length > 0 && (
          <button type="button" onClick={onGenerateSetArt}>
            Generate set art in chat
          </button>
        )}
        {Object.keys(suggestedArt).length > 0 && (
          <button
            type="button"
            disabled={savingArt}
            onClick={() => setArtSelections((prev) => ({ ...suggestedArt, ...prev }))}
          >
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

      {/* Bulk TSV / CSV Paste Import Drawer */}
      {pasteDrawerOpen && (
        <div
          data-testid="bulk-paste-drawer"
          style={{
            background: "#15192e",
            border: "1px solid #3a4270",
            borderRadius: 6,
            padding: 12,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 12 }}>
              Paste Bulk Card Rows (TSV or CSV: <code>name	type	mana	attack	hp	description</code>)
            </strong>
            <span style={{ fontSize: 11, color: "#9ec4f0" }}>
              Stages locally with 0 LLM calls until Commit
            </span>
          </div>
          <textarea
            aria-label="Bulk TSV or CSV rows"
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={5}
            placeholder={
              "Frost Lance\tSPELL\t2\t0\t0\tDeal 3 damage and Freeze.\n" +
              "Beetle Guard\tMINION\t3\t2\t5\tGuard. Opener: Gain 2 Armor."
            }
            style={{
              width: "100%",
              background: "#0f1120",
              color: "#e9ecf8",
              border: "1px solid #2e3459",
              borderRadius: 4,
              padding: 8,
              fontFamily: "monospace",
              fontSize: 12,
              boxSizing: "border-box",
            }}
          />
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button
              type="button"
              onClick={() => setPasteDrawerOpen(false)}
              style={{ fontSize: 12, padding: "4px 10px" }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleStageBulkPaste}
              disabled={!pasteText.trim()}
              style={{
                fontSize: 12,
                padding: "4px 12px",
                background: "#2a527a",
                color: "#fff",
                border: "1px solid #63a4e8",
                borderRadius: 4,
                fontWeight: 600,
              }}
            >
              Stage Pasted Rows (0 LLM Calls)
            </button>
          </div>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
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

      {/* Virtualized @tanstack/react-table + @tanstack/react-virtual Spreadsheet */}
      <div
        ref={scrollContainerRef}
        data-testid="spreadsheet-virtual-scroll"
        style={{
          maxHeight: 540,
          overflow: "auto",
          border: "1px solid #2b3052",
          borderRadius: 6,
          background: "#111320",
        }}
      >
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead style={{ position: "sticky", top: 0, zIndex: 2 }}>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id} style={{ background: "#191d33", textAlign: "left" }}>
                {headerGroup.headers.map((header) => {
                  const canSort = header.column.getCanSort();
                  const sortedDir = header.column.getIsSorted();
                  return (
                    <th
                      key={header.id}
                      style={{
                        padding: 8,
                        minWidth: header.column.id === "description" ? 260 : undefined,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {canSort ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          aria-label={`Sort by ${String(header.column.columnDef.header)}`}
                          style={{
                            background: "transparent",
                            border: "none",
                            color: sortedDir ? "#fab982" : "#e9ecf8",
                            fontWeight: 700,
                            fontSize: 12,
                            padding: 0,
                            cursor: "pointer",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                          }}
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          <span style={{ fontSize: 10, color: sortedDir ? "#fab982" : "#bcbcbc" }}>
                            {sortedDir === "asc" ? "▲" : sortedDir === "desc" ? "▼" : "⇅"}
                          </span>
                        </button>
                      ) : (
                        flexRender(header.column.columnDef.header, header.getContext())
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {paddingTop > 0 && (
              <tr aria-hidden="true">
                <td
                  colSpan={columns.length}
                  style={{ height: paddingTop, padding: 0, border: "none" }}
                />
              </tr>
            )}
            {visibleRowEntries.map(({ row }) => {
              const staged = row.original.staged;
              return (
                <tr
                  key={row.id}
                  data-card-key={row.original.cardKey}
                  data-testid={`spreadsheet-row-${row.original.cardKey}`}
                  style={{
                    borderTop: "1px solid #222640",
                    background: staged
                      ? staged.needsLlmRecode
                        ? "rgba(250, 185, 130, 0.09)"
                        : "rgba(94, 115, 184, 0.11)"
                      : "transparent",
                  }}
                >
                  {row.getVisibleCells().map((cell) => (
                    <td
                      key={cell.id}
                      style={{
                        padding:
                          cell.column.id === "status" || cell.column.id === "cardKey"
                            ? "6px 8px"
                            : "4px 6px",
                        whiteSpace: cell.column.id === "status" ? "nowrap" : undefined,
                      }}
                    >
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              );
            })}
            {paddingBottom > 0 && (
              <tr aria-hidden="true">
                <td
                  colSpan={columns.length}
                  style={{ height: paddingBottom, padding: 0, border: "none" }}
                />
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Side-by-Side CardDesc AST Diff + Sandbox Test Review Modal */}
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

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 12,
              maxHeight: 480,
              overflowY: "auto",
            }}
          >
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
                    <label
                      style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600 }}
                    >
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

                  {/* Side-by-Side AST JSON Diff + Visual Card Preview */}
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1fr auto",
                      gap: 10,
                      alignItems: "start",
                    }}
                  >
                    <SideBySideCardDiff
                      beforeJson={row.originalCardDesc}
                      afterJson={proposed}
                      beforeLabel="Before (`CardDesc`)"
                      afterLabel="Proposed Recoded (`CardDesc`)"
                      maxHeight={200}
                    />
                    <div
                      style={{
                        transform: "scale(0.68)",
                        transformOrigin: "top left",
                        width: 170,
                        height: 220,
                      }}
                    >
                      <CardDisplay draft
                        {...(proposed as Record<string, unknown>)}
                        baseAttack={proposed.baseAttack ?? proposed.damage}
                        baseHp={proposed.baseHp ?? proposed.durability}
                      />
                    </div>
                  </div>

                  {row.consistencyWarnings?.length || row.sandboxAssertions?.length ? (
                    <div style={{ fontSize: 12 }}>
                      {row.consistencyWarnings?.map((w, i) => (
                        <div key={i} style={{ color: "#fab982" }}>
                          • {w}
                        </div>
                      ))}
                      {row.sandboxAssertions?.map((a, i) => (
                        <div key={i} style={{ color: a.passed ? "#81b29a" : "#e07a5f" }}>
                          ✓ {a.name}: {a.message && sanitizeWorkshopErrorText(a.message)}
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
