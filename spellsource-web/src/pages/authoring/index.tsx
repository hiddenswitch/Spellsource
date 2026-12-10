import {FiArrowUp} from "@react-icons/all-files/fi/FiArrowUp";
import navigation from "../../components/authoring/AuthoringNavigation.module.css";
import { useRouter } from "next/router";
import React, { useEffect, useState } from "react";
import {useConversationHistory} from "../../components/authoring/ConversationWorkspace";
import { signIn, useSession } from "next-auth/react";
import studio from "../../components/authoring/Studio.module.css";
import Seo from "../../components/seo";
const AuthoringHubPage: React.FC = () => {
  const router = useRouter();
  const {status} = useSession();
  const history = useConversationHistory();
  const [title, setTitle] = useState("");
  const composer = React.useRef<HTMLTextAreaElement>(null);
  const [creating, setCreating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (history?.newChatRequest) { setTitle(""); composer.current?.focus(); }
  }, [history?.newChatRequest]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setCreating(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/authoring/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "create_project",
          title: title.trim().slice(0, 80),
          scope: "SINGLE_CARD",
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setErrorMsg(json.error || "Failed to create project");
        return;
      }
      sessionStorage.setItem("authoring-first-message:" + json.project.id, title.trim());
      await history?.refresh();
      await router.push(`/authoring/${json.project.id}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  return <main className={navigation.column}>
    <Seo title="Spellsource" />
      <section className={studio.welcome+" "+navigation.welcome}><h1 className={navigation.greeting}>What shall we make?</h1>
        <form className={studio.composer} onSubmit={handleCreateProject}>
          <textarea ref={composer} value={title} onChange={e=>setTitle(e.target.value)} placeholder="Message Spellsource" aria-label="Message Spellsource" />
          <div className={navigation.hubActions}>{status==="unauthenticated" ? <button type="button" className={navigation.signIn} onClick={()=>signIn("keycloak")}>Sign in</button> : <button disabled={creating || !title.trim()} className={navigation.send} aria-label="Start chat" title="Start chat"><FiArrowUp /></button>}</div>
        </form>
        <div className={studio.examples}><small>Suggested</small>{["Make a two-mana spell that discovers a card.", "Play my card against an aggressive deck.", "Design a dusk palette for my set."].map(t=><button key={t} onClick={()=>setTitle(t)}>{t}</button>)}</div>
        {errorMsg && <p role="alert">{errorMsg}</p>}
      </section>
    </main>;
};
export default AuthoringHubPage;
