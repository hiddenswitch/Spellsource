export type ArtworkChange =
  | {operation: "save"; source: string; filename: string}
  | {operation: "assign"; assignments: Array<{source: string; cardKey: string}>};

export interface ArtworkProposal {
  toolCallId?: string;
  change: ArtworkChange;
}

export function artworkProposal(output: unknown, toolCallId?: string): ArtworkProposal | undefined {
  if (!output || typeof output !== "object") return;
  const {kind, change} = output as {kind?: string; change?: ArtworkChange};
  if (kind !== "data-artworkConfirmation" && kind !== "data-effectProposal") return;
  const named = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  if (change?.operation === "save" && named(change.source) && named(change.filename)) return {change, toolCallId};
  if (change?.operation === "assign" && Array.isArray(change.assignments) && change.assignments.length &&
      change.assignments.every(item => named(item?.source) && named(item?.cardKey))) return {change, toolCallId};
}

/** Compare multisets, including repeated assignments and different assets on one card. */
export function sameChange(a: ArtworkChange, b: ArtworkChange) {
  if (a.operation === "save" && b.operation === "save") return a.source === b.source && a.filename === b.filename;
  if (a.operation !== "assign" || b.operation !== "assign" || a.assignments.length !== b.assignments.length) return false;
  const keys = (items: typeof a.assignments) => items.map(({source,cardKey}) => JSON.stringify([source, cardKey])).sort();
  const expected = keys(a.assignments);
  return keys(b.assignments).every((value, index) => value === expected[index]);
}

/** The action is specific to this tool invocation. A stale button cannot
 * confirm the next proposal, even if it contains the same number of cards. */
export function approvalReply({change, toolCallId}: ArtworkProposal) {
  if (!toolCallId || !/^[\w.-]{1,200}$/.test(toolCallId)) return;
  const count = change.operation === "assign" ? change.assignments.length : 0;
  const action = count ? (count === 1 ? "Apply the artwork assignment" : "Apply all " + count + " artwork assignments")
    : "Save the artwork";
  return action + " from proposal " + toolCallId + ".";
}
