import Link from "next/link";
import { useRouter } from "next/router";
import React, { useEffect, useState } from "react";
import { gql } from "@apollo/client";
import { useApolloClient } from "@apollo/client/react";
import { signIn, useSession } from "next-auth/react";
import studio from "../../components/authoring/Studio.module.css";
import Seo from "../../components/seo";
import type { AuthoringProject } from "../../lib/authoring-types";

const LIST_AUTHORING_PROJECTS_GQL = gql`
  query AuthoringHubProjects {
    allAuthoringProjects(orderBy: UPDATED_AT_DESC) {
      nodes {
        id
        ownerSub
        slug
        title
        scope
        headRevisionId
        isArchived
        createdAt
        updatedAt
      }
    }
  }
`;

const AuthoringHubPage: React.FC = () => {
  const router = useRouter();
  const apollo = useApolloClient();
  const { data: session, status } = useSession();

  const [projects, setProjects] = useState<AuthoringProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState("");
  const [sidebarOpen,setSidebarOpen] = useState(false);
  useEffect(() => {
    const preference = localStorage.getItem("spellsource-conversations-open");
    setSidebarOpen(preference === null ? window.innerWidth >= 900 : preference === "true");
  }, []);
  const toggleConversations = () => {
    localStorage.setItem("spellsource-conversations-open", String(!sidebarOpen));
    setSidebarOpen(!sidebarOpen);
  };
  const [creating, setCreating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        // Primary: direct stitched GraphQL query with user's Bearer JWT
        const gqlRes = await apollo.query<{
          allAuthoringProjects?: { nodes: AuthoringProject[] };
        }>({
          query: LIST_AUTHORING_PROJECTS_GQL,
          fetchPolicy: "network-only",
        });
        if (!cancelled && gqlRes.data?.allAuthoringProjects?.nodes) {
          setProjects(gqlRes.data.allAuthoringProjects.nodes);
          setLoading(false);
          return;
        }
      } catch {
        // Fallback to user-authenticated GraphQL API client route
      }
      try {
        const res = await fetch("/api/authoring/projects");
        if (res.ok && !cancelled) {
          const json = await res.json();
          setProjects(json.projects ?? []);
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apollo, session]);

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
      await router.push(`/authoring/${json.project.id}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  return <main className={studio.workspace}>
    <Seo title="Spellsource" />
    <div className={studio.layout} data-sidebar-open={sidebarOpen}>
      <button className={studio.toggle} aria-label="Toggle conversations" aria-expanded={sidebarOpen} onClick={toggleConversations}>☰</button>
      <nav className={studio.rail}><strong>Spellsource</strong><h2>Conversations</h2>
        {projects.filter(p=>!p.isArchived).map(p=><Link key={p.id} href={`/authoring/${p.id}`}>{p.title}</Link>)}
      </nav>
      <section className={studio.welcome}><h1>What would you like to make?</h1>
        <form className={studio.composer} onSubmit={handleCreateProject}>
          <textarea value={title} onChange={e=>setTitle(e.target.value)} placeholder="Message Spellsource" aria-label="Message Spellsource" />
          <div>{status==="unauthenticated" ? <button type="button" onClick={()=>signIn("keycloak")}>Sign in</button> : <button disabled={creating || !title.trim()}>Start chat ↑</button>}</div>
        </form>
        <div className={studio.examples}><small>Suggested</small>{["Make a two-mana spell that discovers a card.", "Play my card against an aggressive deck.", "Design a dusk palette for my set."].map(t=><button key={t} onClick={()=>setTitle(t)}>{t}</button>)}</div>
        {errorMsg && <p role="alert">{errorMsg}</p>}
      </section>
    </div></main>;
};
export default AuthoringHubPage;
