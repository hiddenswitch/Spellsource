import {actionFailure} from "../../lib/workshop-client-error";
import React, { useState } from "react";
import type { AuthoringCardEntry, AuthoringCardScriptLanguage } from "../../lib/authoring-types";
import CodeMirrorEditor from "./CodeMirrorEditor";

const initialSource = `export function onCast(api: SpellHost, player: i32, source: i32, target: i32, value: i32): void {
  api.drawCards(player, 1);
}`;

export default function CardScriptEditor({ projectId, cardKey, entry, revisionId, onSaved }: {
  projectId: string;
  cardKey: string;
  entry: AuthoringCardEntry;
  revisionId: string;
  onSaved: () => Promise<void>;
}) {
  const stored = entry.scriptModule;
  const [language, setLanguage] = useState<AuthoringCardScriptLanguage>(stored?.language ?? "assemblyscript");
  const [source, setSource] = useState(stored?.source ?? initialSource);
  const [handler, setHandler] = useState(stored?.exportedEntryPoints[0] ?? "onCast");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  async function submit(publish: boolean) {
    setPending(true);
    setFailed(false);
    setMessage("");
    try {
      const name = publish ? "manage_collection_decks_and_invites" : "compile_card_script";
      const args = publish
        ? { projectId, operation: "publish_project_cards", cardKeys: [cardKey], targetRevisionId: revisionId }
        : { projectId, cardKey, moduleId: stored?.moduleId ?? cardKey, source, language, entryPoint: handler };
      const res = await fetch("/api/mcp", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      const response = await res.json();
      const output = response.result?.structuredContent;
      const summary = response.result?.content?.[0]?.text;
      if (!res.ok || response.error || response.result?.isError || !output) {
        throw new Error(response.error?.message ?? summary ?? "The request failed.");
      }
      if (publish && output.contentVersion) {
        setMessage(`Published at collection version ${output.contentVersion}.`);
      } else {
        setMessage(output.diagnostics?.length ? output.diagnostics.join("\n") : summary);
      }
      if (output.status === "COMPILATION_ERROR" || output.status === "CONFLICT") setFailed(true);
      if (output.persisted) await onSaved();
    } catch (error) {
      setFailed(true);
      setMessage(actionFailure(error, "Could not save the card script."));
    } finally {
      setPending(false);
    }
  }
  return <section style={{ padding: 16, display: "grid", gap: 12 }}>
    <h3>{entry.cardDesc.name ?? cardKey}</h3>
    <div style={{ display: "flex", flexWrap: "wrap", gap: 16 }}>
      <label>Language <select value={language} onChange={e => setLanguage(e.target.value as AuthoringCardScriptLanguage)}>
        <option value="assemblyscript">AssemblyScript</option><option value="java">Java</option><option value="groovy">Groovy</option>
      </select></label>
      <label>Handler <input value={handler} onChange={e => setHandler(e.target.value)} /></label>
    </div>
    <CodeMirrorEditor language={language} value={source} onChange={setSource} height="340px" ariaLabel="Card script source" />
    <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
      <button disabled={pending || !source.trim() || !handler.trim()} onClick={() => void submit(false)}>Compile and save draft</button>
      <button disabled={pending || !stored || source !== stored.source || language !== stored.language ||
        !stored.exportedEntryPoints.includes(handler)} onClick={() => void submit(true)}>Publish card to collection</button>
    </div>
    {stored && <small>Saved {stored.artifactKind} ({stored.sha256.slice(0, 12)})</small>}
    <output role={failed ? "alert" : "status"} style={{ whiteSpace: "pre-wrap" }}>{pending ? "Working…" : message}</output>
  </section>;
}
