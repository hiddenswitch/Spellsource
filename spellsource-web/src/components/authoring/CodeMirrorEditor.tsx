import React, { useEffect, useMemo, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { json as jsonLang } from "@codemirror/lang-json";
import { java as javaLang } from "@codemirror/lang-java";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView } from "@codemirror/view";

export type AuthoringCodeLanguage = "json" | "java" | "groovy" | "assemblyscript";

export interface CodeMirrorEditorProps {
  value: string;
  onChange?: (nextValue: string) => void;
  language?: AuthoringCodeLanguage;
  readOnly?: boolean;
  height?: string;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
}

const CANONICAL_CARD_KEY_PRIORITY = [
  "id",
  "name",
  "baseManaCost",
  "type",
  "heroClass",
  "heroClasses",
  "rarity",
  "baseAttack",
  "baseHp",
  "damage",
  "durability",
  "race",
  "description",
  "targetSelection",
  "heroPower",
  "battlecry",
  "deathrattle",
  "spell",
  "secret",
  "quest",
  "trigger",
  "triggers",
  "aura",
  "auras",
  "attributes",
  "rogueInfo",
  "art",
  "collectible",
  "set",
  "fileFormatVersion",
];

const CARD_KEY_PRIORITY_INDEX = new Map<string, number>(
  CANONICAL_CARD_KEY_PRIORITY.map((k, idx) => [k, idx])
);

const spellsourceDarkChrome = EditorView.theme(
  {
    "&": {
      backgroundColor: "#0f1120",
      color: "#e9ecf8",
      border: "1px solid #2b3052",
      borderRadius: "6px",
      fontSize: "12px",
    },
    ".cm-scroller": {
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      lineHeight: "1.45",
    },
    "&.cm-editor .cm-gutters": {
      backgroundColor: "#14172b",
      color: "#b0badb",
      borderRight: "1px solid #242947",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "#1d2240",
      color: "#fab982",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(250, 185, 130, 0.07)",
    },
    ".cm-cursor": {
      borderLeftColor: "#fab982",
    },
  },
  { dark: true }
);

/**
 * Checks whether the current runtime provides the DOM Range layout measurement
 * APIs required by CodeMirror 6 (`document.createRange().getClientRects`).
 * During Next.js SSR or headless Node/JSDOM unit tests without layout APIs,
 * `CodeMirrorEditor` renders an accessible `<textarea>` fallback cleanly.
 */
export function hasCodeMirrorDomMeasurementSupport(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  if (typeof document.createRange !== "function") {
    return false;
  }
  try {
    const probeRange = document.createRange();
    return (
      typeof probeRange.getClientRects === "function" &&
      typeof probeRange.getBoundingClientRect === "function"
    );
  } catch {
    return false;
  }
}

export const CodeMirrorEditor: React.FC<CodeMirrorEditorProps> = ({
  value,
  onChange,
  language = "json",
  readOnly = false,
  height = "260px",
  ariaLabel,
  placeholder,
  className,
}) => {
  const [canMountCodeMirror, setCanMountCodeMirror] = useState(false);

  useEffect(() => {
    setCanMountCodeMirror(hasCodeMirrorDomMeasurementSupport());
  }, []);

  const extensions = useMemo(() => {
    const langExt = language === "json" ? jsonLang() : language === "assemblyscript" ? [] : javaLang();
    return [langExt, spellsourceDarkChrome, EditorView.lineWrapping];
  }, [language]);

  const effectiveAriaLabel = ariaLabel ?? `${language.toUpperCase()} code editor`;

  if (!canMountCodeMirror) {
    return (
      <textarea
        data-testid="codemirror-fallback-textarea"
        data-language={language}
        aria-label={effectiveAriaLabel}
        className={className}
        value={value}
        readOnly={readOnly}
        placeholder={placeholder}
        onChange={(e) => {
          if (!readOnly) {
            onChange?.(e.target.value);
          }
        }}
        style={{
          width: "100%",
          height,
          minHeight: height,
          background: "#0f1120",
          color: "#e9ecf8",
          border: "1px solid #2b3052",
          borderRadius: 6,
          padding: "8px 10px",
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
          fontSize: 12,
          lineHeight: 1.45,
          resize: "vertical",
          boxSizing: "border-box",
        }}
      />
    );
  }

  return (
    <div
      data-testid="codemirror-editor-root"
      data-language={language}
      aria-label={effectiveAriaLabel}
      className={className}
    >
      <CodeMirror
        value={value}
        height={height}
        theme={oneDark}
        extensions={extensions}
        editable={!readOnly}
        readOnly={readOnly}
        placeholder={placeholder}
        basicSetup={{
          lineNumbers: true,
          foldGutter: true,
          bracketMatching: true,
          closeBrackets: !readOnly,
          autocompletion: !readOnly,
          highlightActiveLine: !readOnly,
        }}
        onChange={(nextVal) => {
          if (!readOnly) {
            onChange?.(nextVal);
          }
        }}
      />
    </div>
  );
};

export function canonicalizeJsonAst(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonAst(item, depth + 1));
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => v !== undefined
    );
    entries.sort(([a], [b]) => {
      if (depth === 0) {
        const pa = CARD_KEY_PRIORITY_INDEX.get(a);
        const pb = CARD_KEY_PRIORITY_INDEX.get(b);
        if (pa !== undefined && pb !== undefined) return pa - pb;
        if (pa !== undefined) return -1;
        if (pb !== undefined) return 1;
      }
      return a.localeCompare(b);
    });
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      out[k] = canonicalizeJsonAst(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function formatCanonicalJson(input: unknown): string {
  if (input === undefined || input === null) {
    return "{}";
  }
  if (typeof input === "string") {
    try {
      const parsed = JSON.parse(input);
      return JSON.stringify(canonicalizeJsonAst(parsed), null, 2);
    } catch {
      return input;
    }
  }
  return JSON.stringify(canonicalizeJsonAst(input), null, 2);
}

export interface SideBySideDiffRow {
  beforeLineNumber?: number;
  beforeText?: string;
  beforeType: "unchanged" | "removed" | "empty";
  afterLineNumber?: number;
  afterText?: string;
  afterType: "unchanged" | "added" | "empty";
}

export interface ComputedSideBySideDiff {
  rows: SideBySideDiffRow[];
  addedCount: number;
  removedCount: number;
  hasChanges: boolean;
}

/**
 * Computes an AST-canonicalized line-by-line LCS side-by-side JSON diff
 * pairing removed (`-`) and added (`+`) hunks cleanly across columns.
 */
export function computeJsonSideBySideDiff(
  beforeJson: unknown,
  afterJson: unknown
): ComputedSideBySideDiff {
  const beforeLines = formatCanonicalJson(beforeJson).split("\n");
  const afterLines = formatCanonicalJson(afterJson).split("\n");
  const m = beforeLines.length;
  const n = afterLines.length;

  // Standard DP LCS table (CardDesc JSONs are ~15-150 lines, so m*n <= 25,000 ints)
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (beforeLines[i] === afterLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  type RawOp =
    | { kind: "unchanged"; text: string; beforeLine: number; afterLine: number }
    | { kind: "removed"; text: string; beforeLine: number }
    | { kind: "added"; text: string; afterLine: number };

  const ops: RawOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (beforeLines[i] === afterLines[j]) {
      ops.push({
        kind: "unchanged",
        text: beforeLines[i],
        beforeLine: i + 1,
        afterLine: j + 1,
      });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ kind: "removed", text: beforeLines[i], beforeLine: i + 1 });
      i++;
    } else {
      ops.push({ kind: "added", text: afterLines[j], afterLine: j + 1 });
      j++;
    }
  }
  while (i < m) {
    ops.push({ kind: "removed", text: beforeLines[i], beforeLine: i + 1 });
    i++;
  }
  while (j < n) {
    ops.push({ kind: "added", text: afterLines[j], afterLine: j + 1 });
    j++;
  }

  // Pair contiguous removed + added hunks side-by-side
  const rows: SideBySideDiffRow[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let idx = 0;

  while (idx < ops.length) {
    const op = ops[idx];
    if (op.kind === "unchanged") {
      rows.push({
        beforeLineNumber: op.beforeLine,
        beforeText: op.text,
        beforeType: "unchanged",
        afterLineNumber: op.afterLine,
        afterText: op.text,
        afterType: "unchanged",
      });
      idx++;
      continue;
    }

    const removedHunk: Extract<RawOp, { kind: "removed" }>[] = [];
    const addedHunk: Extract<RawOp, { kind: "added" }>[] = [];
    while (idx < ops.length && ops[idx].kind !== "unchanged") {
      const cur = ops[idx];
      if (cur.kind === "removed") {
        removedHunk.push(cur);
        removedCount++;
      } else if (cur.kind === "added") {
        addedHunk.push(cur);
        addedCount++;
      }
      idx++;
    }

    const hunkLen = Math.max(removedHunk.length, addedHunk.length);
    for (let k = 0; k < hunkLen; k++) {
      const rem = removedHunk[k];
      const add = addedHunk[k];
      rows.push({
        beforeLineNumber: rem?.beforeLine,
        beforeText: rem?.text,
        beforeType: rem ? "removed" : "empty",
        afterLineNumber: add?.afterLine,
        afterText: add?.text,
        afterType: add ? "added" : "empty",
      });
    }
  }

  return {
    rows,
    addedCount,
    removedCount,
    hasChanges: addedCount > 0 || removedCount > 0,
  };
}

export interface SideBySideCardDiffProps {
  beforeJson: unknown;
  afterJson: unknown;
  beforeLabel?: string;
  afterLabel?: string;
  maxHeight?: number | string;
}

export const SideBySideCardDiff: React.FC<SideBySideCardDiffProps> = ({
  beforeJson,
  afterJson,
  beforeLabel = "Before (`CardDesc`)",
  afterLabel = "Proposed Recoded (`CardDesc`)",
  maxHeight = 220,
}) => {
  const diff = useMemo(
    () => computeJsonSideBySideDiff(beforeJson, afterJson),
    [beforeJson, afterJson]
  );

  return (
    <div
      data-testid="side-by-side-card-diff"
      style={{
        border: "1px solid #2b3052",
        borderRadius: 6,
        background: "#0f1120",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          background: "#171b30",
          borderBottom: "1px solid #2b3052",
          fontSize: 11,
          fontWeight: 600,
        }}
      >
        <div
          style={{
            padding: "5px 8px",
            borderRight: "1px solid #2b3052",
            display: "flex",
            justifyContent: "space-between",
            color: "#b9c2e6",
          }}
        >
          <span>{beforeLabel}</span>
          {diff.removedCount > 0 && (
            <span data-testid="diff-removed-count" style={{ color: "#ff9b85" }}>
              -{diff.removedCount}
            </span>
          )}
        </div>
        <div
          style={{
            padding: "5px 8px",
            display: "flex",
            justifyContent: "space-between",
            color: "#fab982",
          }}
        >
          <span>{afterLabel}</span>
          {diff.addedCount > 0 ? (
            <span data-testid="diff-added-count" style={{ color: "#8ce9b3" }}>
              +{diff.addedCount}
            </span>
          ) : !diff.hasChanges ? (
            <span style={{ color: "#8e96ba", fontWeight: 400 }}>No AST changes</span>
          ) : null}
        </div>
      </div>

      <div
        style={{
          maxHeight,
          overflow: "auto",
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
          fontSize: 11,
          lineHeight: 1.4,
        }}
      >
        {diff.rows.map((row, idx) => {
          const beforeBg =
            row.beforeType === "removed"
              ? "rgba(224, 122, 95, 0.22)"
              : row.beforeType === "empty"
              ? "rgba(15, 17, 32, 0.6)"
              : "transparent";
          const afterBg =
            row.afterType === "added"
              ? "rgba(72, 169, 123, 0.22)"
              : row.afterType === "empty"
              ? "rgba(15, 17, 32, 0.6)"
              : "transparent";

          const renderPane = (opts: {
            attrName: "data-diff-before" | "data-diff-after";
            attrValue: string;
            bg: string;
            fg: string;
            borderRight?: string;
            lineNumber?: number;
            marker: string;
            text?: string;
          }) => (
            <div
              {...{ [opts.attrName]: opts.attrValue }}
              style={{
                display: "flex",
                background: opts.bg,
                color: opts.fg,
                ...(opts.borderRight ? { borderRight: opts.borderRight } : {}),
                padding: "1px 6px",
                whiteSpace: "pre",
                overflowX: "auto",
              }}
            >
              <span
                style={{
                  width: 24,
                  flexShrink: 0,
                  color: "#b6c1da",
                  userSelect: "none",
                  textAlign: "right",
                  marginRight: 6,
                }}
              >
                {opts.lineNumber ?? ""}
              </span>
              <span style={{ width: 12, flexShrink: 0, userSelect: "none" }}>
                {opts.marker}
              </span>
              <span>{opts.text ?? ""}</span>
            </div>
          );

          return (
            <div
              key={idx}
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
              }}
            >
              {renderPane({
                attrName: "data-diff-before",
                attrValue: row.beforeType,
                bg: beforeBg,
                fg: row.beforeType === "removed" ? "#ffb4a2" : "#cbd2ef",
                borderRight: "1px solid #222642",
                lineNumber: row.beforeLineNumber,
                marker: row.beforeType === "removed" ? "-" : " ",
                text: row.beforeText,
              })}
              {renderPane({
                attrName: "data-diff-after",
                attrValue: row.afterType,
                bg: afterBg,
                fg: row.afterType === "added" ? "#a8f0c6" : "#cbd2ef",
                lineNumber: row.afterLineNumber,
                marker: row.afterType === "added" ? "+" : " ",
                text: row.afterText,
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default CodeMirrorEditor;
