import type {UIMessage} from "ai";
import type {AuthoringChatMessageRecord} from "./graphql-data-client";
import {approvalReply, artworkProposal, sameChange, type ArtworkChange} from "../../lib/authoring-artwork-proposal";
export type {ArtworkChange} from "../../lib/authoring-artwork-proposal";

/** Derived from the current project and its publication index, never from tool arguments. */
export type ArtworkDestination = {
  cardKey: string;
  publication: "unpublished" | "published" | "unknown";
};

function instructionText(text: string) {
  // Instructions inside an image brief, quotation, code sample or blockquote belong to the image.
  return text.replace(/\r\n/g, "\n").replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`|“[^”]*”|"[^"]*"|‘[^’]*’|(?:^|\s)'[^'\n]+'/g, quote =>
      verbs.save.test(quote) || verbs.assign.test(quote) ? " " : quote)
    .replace(/^\s*>.*$/gm, " ")
    .replace(/\b(?:prompt|brief|caption|example|reference text|it (?:says|reads))\s*:\s*[\s\S]*/i, " ")
    .trim();
}

const verbs = {
  save: /\b(?:save|store|archive|guardar|enregistrer|speichern)\b/i,
  assign: /\b(?:assign|attach|apply|asignar?|zuweisen)\b/i,
};
const affirmative = /^(?:yes|yeah|yep|sure|ok(?:ay)?|confirm(?:ed)?|please do|go ahead|do it|sí|oui|ja)(?:[,\s]+(?:please|go ahead|do it|thanks|thank you))*[.!\s]*$/i;

function priorTurn(row: AuthoringChatMessageRecord) {
  // One server response may span queued turns. Never carry an old proposal
  // across an intervening user message.
  const parts = row.partsJson as Array<{type?: string; text?: string; toolCallId?: string; output?: {kind?: string}}>;
  const current = parts.slice(parts.findLastIndex(part => part.type === "data-followUp") + 1);
  const pending = current.filter(part => part.type === "tool-result" &&
    (part.output?.kind === "data-artworkConfirmation" || part.output?.kind === "data-effectProposal"));
  const proposals = pending.map(part => artworkProposal(part.output, part.toolCallId));
  const text = current.slice(current.findLastIndex(part => part.type === "tool-result") + 1)
    .flatMap(part => part.type === "text" && typeof part.text === "string" ? [part.text] : []).at(-1);
  return {proposals, text: text?.trim().replace(/\*\*|__/g,"").trim() ?? ""};
}

const quoted = /^(?:“([^”]+)”|"([^"]+)"|‘([^’]+)’|'([^']+)')$/;
function unquote(text: string) {
  return quoted.exec(text)?.slice(1).find(Boolean)?.trim();
}
const batchApproval = /(?:^|\byes[,!]?\s+)(?:apply|assign|attach)\s+(?:them all|all(?:\s+(?:of )?(?:them|these|those|\d+))?|(?:the|these|those)\s+\d+|it|them)[.!\s]*$/i;
const ambiguous = /\b(?:no|nope|or|either|instead|unless|except|without|not|never|don['’]t|skip|exclude|only if)\b/i;
const previewOnly = /\b(?:(?:preview|concept|reference|rules|mechanics|text|stats)[ -]only|(?:only|just) (?:a )?(?:preview|concept|reference)|no (?:assignments?|auto[- ]?assign(?:ment)?))\b/i;
const waitForChoice = /\b(?:(?:let me|i(?:’ll|'ll| will| want to)) (?:choose|pick|decide)|wait for (?:my )?(?:approval|choice)|(?:options|alternatives|variants) (?:to choose from|for me to (?:choose|pick)))\b/i;
const preserveArt = /\b(?:leave|keep) (?:the |my |existing |current )*(?:art|artwork|sprite|illustration|effect)s? (?:intact|unchanged|alone|as is)\b/i;
const keepPrivate = (text: string) => previewOnly.test(text) || waitForChoice.test(text) || preserveArt.test(text);

export function artworkConsentForTurn(
  user: UIMessage | undefined,
  previousAssistant: () => Promise<AuthoringChatMessageRecord | undefined>,
) {
  const raw = user?.role === "user" ? user.parts.flatMap(p => p.type === "text" ? [p.text] : []).join("\n").trim() : "";
  let prior: ReturnType<typeof previousAssistant> | undefined;
  async function decide(change: ArtworkChange, destinations?: ArtworkDestination[]) {
    let request = instructionText(raw);
    // A refusal always wins over a tool proposal. Scope mixed requests per operation.
    const refusal = change.operation === "save"
      ? /\b(?:do(?:n['’]t| not)|never|without|avoid)\s+(?:(?:ever|please|automatically)\s+)*(?:sav(?:e|ing)|stor(?:e|ing)|keep(?:ing)?|archiv(?:e|ing)|publish(?:ing)?)\b/i
      : /\b(?:do(?:n['’]t| not)|never|without|avoid)\s+(?:(?:ever|please|automatically)\s+)*(?:auto[- ]?)?(?:assign(?:ing)?|attach(?:ing)?|apply(?:ing)?|us(?:e|ing)|set(?:ting)?|replac(?:e|ing)|commit(?:ting)?|(?:chang(?:e|ing)|updat(?:e|ing)|edit(?:ing)?) (?:the |my |existing |current )*(?:art|artwork|sprite|illustration|effect|card)s?)\b/i;
    if (refusal.test(request) || /^(?:no|nope|stop|cancel)\b/i.test(request)) return false;
    if (change.operation === "assign") {
      if (keepPrivate(request)) return false;
      // Applying art to drafts is part of editing a card. No extra turn,
      // proposal matching, or interpretation of the design brief is needed.
      const drafts = new Set(destinations?.filter(d => d.publication === "unpublished").map(d => d.cardKey));
      if (change.assignments.length && change.assignments.every(a => drafts.has(a.cardKey))) return true;
    }
    let previousQuestion: string | undefined;
    let pendingProposal: ArtworkChange | undefined;
    const echoed = unquote(raw);
    const button = /\bfrom proposal [\w.-]+\.$/.test(raw);
    const reply = button || echoed || affirmative.test(request);
    const previous = reply || batchApproval.test(request) ? await (prior ??= previousAssistant()) : undefined;
    const context = previous && priorTurn(previous);
    if (reply || context?.proposals.length) {
      if (!context) return false;
      const {proposals, text} = context;
      const proposal = proposals.at(-1);
      if (proposals.length) {
        if (!proposal || !proposals.every(item => item && sameChange(item.change, change))) return false;
        pendingProposal = proposal.change;
      }
      if (button) return Boolean(proposal && approvalReply(proposal) === raw);
      // A standalone quote counts only when it is the exact sentence the
      // previous assistant explicitly asked this designer to repeat.
      const prompt = /(?:^|\n)\s*(?:please\s+)?confirm(?:\s+once more)?\s*:\s*(.+)$/i.exec(text)?.[1];
      const directive = prompt && unquote(prompt);
      if (echoed) {
        if (!pendingProposal || !directive || directive !== echoed) return false;
        request = echoed;
      }
      if (!request || !text || (!text.endsWith("?") && !directive) || ambiguous.test(text) ||
          ambiguous.test(request) || (text.match(/\?/g)?.length ?? 0) > 1) return false;
      previousQuestion = instructionText(directive || text);
      if (!previousQuestion || !verbs[change.operation].test(previousQuestion)) return false;
      if (pendingProposal && change.operation === "assign") {
        for (const value of [request, previousQuestion]) {
          const count = /\b(?:all|apply|assign|these|those)\s+(\d+)\b/i.exec(value);
          if (count && Number(count[1]) !== change.assignments.length) return false;
        }
      }
    }
    const directive = previousQuestion || request;
    if (!directive || !verbs[change.operation].test(directive) || refusal.test(directive)) return false;
    if (change.operation === "assign" && keepPrivate(directive)) return false;
    if (pendingProposal) return Boolean(echoed || affirmative.test(request) ||
      (change.operation === "assign" && batchApproval.test(request)));

    // Without a saved proposal, require a direct instruction naming the target.
    // Generic requests such as “make a class” cannot authorize a protected edit.
    const command = request.replace(/^(?:(?:please|can you|could you|would you)\s+)+/i, "");
    if (ambiguous.test(request) || !verbs[change.operation].test(command.split(/\s+/)[0])) return false;
    const mentions = (value: string) => {
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?:^|[\\s,;("'])${escaped}(?:$|[\\s,;.!?)"'])`, "i").test(request);
    };
    if (change.operation === "save") return mentions(change.source) && mentions(change.filename);
    // A list of names alone cannot establish the pairings of a protected batch.
    if (change.assignments.length !== 1) return false;
    const [{cardKey, source}] = change.assignments;
    return mentions(cardKey) && mentions(source);
  }
  return (change: ArtworkChange, destinations?: ArtworkDestination[]) =>
    decide(change, destinations).catch(() => false);
}
