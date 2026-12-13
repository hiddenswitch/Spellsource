import {useArtReview} from "./ArtReview";
import React from "react";
import {useAui, useAuiState} from "@assistant-ui/react";
import {approvalReply, artworkProposal, sameChange} from "../../lib/authoring-artwork-proposal";
import type {AuthoringMessageMetadata} from "../../lib/authoring-chat-stream";
import studio from "./Studio.module.css";

/** Give the designer an explicit alternative to answering a confirmation
 * question in prose. The server verifies the tool ID and the whole change. */
export function ArtworkApproval() {
  const session = useArtReview();
  const aui = useAui();
  const current = useAuiState(s => s.message.isLast && !s.thread.isRunning &&
    !(s.message.metadata?.custom as AuthoringMessageMetadata | undefined)?.outcome);
  const content = useAuiState(s => s.message.content);
  if (!current) return null;
  const parts = content.slice(content.findLastIndex(part => part.type === "data" && part.name === "followUp") + 1);
  const proposals = parts.flatMap(part => {
    if (part.type !== "tool-call" || part.isError) return [];
    const item = artworkProposal(part.result, part.toolCallId);
    return item ? [item] : [];
  });
  const proposal = proposals.at(-1);
  if (!proposal || !proposals.every(item => sameChange(item.change, proposal.change))) return null;
  const reply = approvalReply(proposal);
  if (!reply || session?.saved===proposal.toolCallId) return null;
  const change = proposal.change;
  const items = change.operation === "save" ? [{source:change.source, cardKey:change.filename}] : change.assignments;
  return <details className={studio.artworkApproval}>
    <summary>{change.operation === "save" ? "Review artwork save" :
      items.length === 1 ? "Review artwork assignment" : "Review " + items.length + " artwork assignments"}</summary>
    <ul>{items.map(({source,cardKey},i) => <li key={i}>{source} → {cardKey}</li>)}</ul>
    {session && change.operation==="assign" && !items.some(item=>item.source.startsWith("particle effect ")) && <>
      <button type="button" className={studio.artAction} disabled={session.busy || session.review?.proposal===proposal.toolCallId}
        onClick={()=>session.stage(proposal.toolCallId!)}>{session.review?.proposal===proposal.toolCallId ? "Preview staged" : "Preview in game"}</button>{" "}
      {!session.review && session.error && <p role="alert">{session.error}</p>}
    </>}
    {session?.review?.proposal!==proposal.toolCallId && <button type="button" className={studio.artAction} onClick={() => {
      if (!aui.thread().getState().isRunning && aui.message().getState().isLast) {
        aui.thread().append({role:"user",content:[{type:"text",text:reply}]});
      }
    }}>{change.operation === "save" ? "Save artwork" : items.length === 1 ? "Apply assignment" : "Apply all " + items.length}</button>}
  </details>;
}
