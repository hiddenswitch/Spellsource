export type ArtworkChange =
  | {operation: "save"; source: string; filename: string}
  | {operation: "assign"; assignments: Array<{source: string; cardKey: string}>};

export interface ArtworkProposal {
  toolCallId?: string;
  change: ArtworkChange;
  baseRevisionId?: string;
}

export function artworkProposal(output: unknown, toolCallId?: string): ArtworkProposal | undefined {
  if (!output || typeof output !== "object") return;
  const {kind, change, baseRevisionId} = output as {kind?: string; change?: ArtworkChange; baseRevisionId?: string};
  if (kind !== "data-artworkConfirmation" && kind !== "data-effectProposal") return;
  const named = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  if (change?.operation === "save" && named(change.source) && named(change.filename)) return {change, toolCallId};
  if (change?.operation === "assign" && Array.isArray(change.assignments) && change.assignments.length &&
      change.assignments.every(item => named(item?.source) && named(item?.cardKey))) return {change, toolCallId, baseRevisionId};
}

/** A single rendered spell carries the exact serialized hierarchy the tool proposed.
 * Preserve that string. The order of keys in the separate JSON object can change in storage. */
export function proposedEffect(output: unknown, change: ArtworkChange) {
  if (change.operation !== "assign" || change.assignments.length !== 1) return;
  const {cardKey, source} = change.assignments[0];
  const effect = output as {
    kind?: string; cardKey?: string; cardDesc?: {art?: {particleHierarchyJson?: unknown}};
  } | undefined;
  if (effect?.kind !== "data-effectProposal" || effect.cardKey !== cardKey || !/^particle effect [a-f0-9]{12}$/.test(source)) return;
  const hierarchy = effect.cardDesc?.art?.particleHierarchyJson;
  if (typeof hierarchy === "string" && hierarchy) return {cardKey, hierarchy, source};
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

type ProposalPart = {
  type: string; name?: string; isError?: boolean; result?: unknown; toolCallId?: string;
};

export function pendingArtworkProposal(content: readonly ProposalPart[]) {
  const parts = content.slice(content.findLastIndex(part => part.type === "data" && part.name === "followUp") + 1);
  const proposals = parts.flatMap(part => {
    if (part.type !== "tool-call" || part.isError) return [];
    const item = artworkProposal(part.result, part.toolCallId);
    return item ? [item] : [];
  });
  const proposal = proposals.at(-1);
  if (!proposal || !proposals.every(item => sameChange(item.change, proposal.change))) return;
  return proposal;
}

/** Only collapse an exact button reply to the immediately preceding proposal.
 * Approval records intent. Only the subsequent tool result can confirm a write. */
export function artworkApprovalLabel(text: string, content: readonly ProposalPart[]) {
  const proposal = pendingArtworkProposal(content);
  if (!proposal || approvalReply(proposal) !== text) return;
  if (proposal.change.operation === "save") return "Approved saving artwork";
  const count = proposal.change.assignments.length;
  return count === 1 ? "Approved 1 artwork assignment" : `Approved ${count} artwork assignments`;
}
