import Link from "next/link";
import { useRouter } from "next/router";
import React, { useEffect, useState } from "react";
import { gql } from "@apollo/client";
import { useApolloClient } from "@apollo/client/react";
import { signIn, useSession } from "next-auth/react";
import Seo from "../../components/seo";
import type { AuthoringProject, ProjectScope } from "../../lib/authoring-types";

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

const SCOPE_CARDS: {
  scope: ProjectScope;
  title: string;
  subtitle: string;
  badge: string;
}[] = [
  {
    scope: "SINGLE_CARD",
    title: "Single Card & Tokens",
    subtitle:
      "Design a collectible minion, spell, or weapon with companion tokens, flux3-pixel art variations, JUnit tests, and instant Unity WebGL playtesting.",
    badge: "Milestone 1 Vertical Slice",
  },
  {
    scope: "HERO_CLASS_OR_SET",
    title: "Hero Class or Expansion Set",
    subtitle:
      "Author a custom CLASS card palette, 15–60 card set in the Spreadsheet Bulk Editor, and locked 2x2 style-reference sheet batches.",
    badge: "Bulk Spreadsheet + Style Lock",
  },
  {
    scope: "ROGUE_ENCOUNTER",
    title: "Rogue Run Encounter & Treasures",
    subtitle:
      "Craft a Boss Hero, Boss Skill, level scaling enchantment, equipment_* passive treasures, and ROGUE_CHOICE reward pools.",
    badge: "PvE Boss & Treasure Forge",
  },
];

const AuthoringHubPage: React.FC = () => {
  const router = useRouter();
  const apollo = useApolloClient();
  const { data: session, status } = useSession();

  const [projects, setProjects] = useState<AuthoringProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState("Beetle Knight");
  const [selectedScope, setSelectedScope] = useState<ProjectScope>("SINGLE_CARD");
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
          title: title.trim(),
          scope: selectedScope,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setErrorMsg(json.error || "Failed to create project");
        return;
      }
      await router.push(`/authoring/${json.project.id}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <>
      <Seo />

      <div
        style={{
          minHeight: "100vh",
          background: "linear-gradient(180deg, #0e101c 0%, #17182d 100%)",
          color: "#e9ecf8",
          padding: "28px 24px",
          fontFamily: "system-ui, -apple-system, sans-serif",
        }}
      >
        <div style={{ maxWidth: 1120, margin: "0 auto" }}>
          {/* Top Navigation Header */}
          <header
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 12,
              marginBottom: 28,
            }}
          >
            <div>
              <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>
                Spellsource Authoring Studio
              </h1>
              <p style={{ margin: "4px 0 0", fontSize: 13, opacity: 0.78 }}>
                Conversational `CardDesc` architect, `flux3-pixel` sprite studio, `.aseprite` editor,
                isolated JDK 25 sandbox tests, and live Unity 6 WebGL playtesting.
              </p>
            </div>

            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <Link
                href="/card-editor"
                style={{
                  padding: "7px 14px",
                  borderRadius: 6,
                  border: "1px solid #3c4473",
                  background: "#1b1f38",
                  color: "#e9ecf8",
                  textDecoration: "none",
                  fontSize: 13,
                }}
              >
                Open Blockly Card Editor
              </Link>
              <Link
                href="/game"
                style={{
                  padding: "7px 14px",
                  borderRadius: 6,
                  border: "1px solid #3c4473",
                  background: "#1b1f38",
                  color: "#e9ecf8",
                  textDecoration: "none",
                  fontSize: 13,
                }}
              >
                Full-Screen Game
              </Link>
              {status !== "authenticated" && (
                <button
                  type="button"
                  onClick={() => signIn("keycloak")}
                  style={{
                    padding: "7px 14px",
                    borderRadius: 6,
                    background: "#fab982",
                    color: "#131524",
                    border: "none",
                    fontWeight: 700,
                    fontSize: 13,
                    cursor: "pointer",
                  }}
                >
                  Sign In
                </button>
              )}
            </div>
          </header>

          {/* Create New Project Form */}
          <section
            style={{
              background: "#15182b",
              border: "1px solid #2b3154",
              borderRadius: 10,
              padding: 20,
              marginBottom: 28,
            }}
          >
            <h2 style={{ margin: "0 0 14px", fontSize: 17 }}>Create New Authoring Project</h2>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                gap: 12,
                marginBottom: 16,
              }}
            >
              {SCOPE_CARDS.map((card) => {
                const active = selectedScope === card.scope;
                return (
                  <div
                    key={card.scope}
                    onClick={() => setSelectedScope(card.scope)}
                    style={{
                      padding: 14,
                      borderRadius: 8,
                      border: active ? "2px solid #fab982" : "1px solid #2e355c",
                      background: active ? "#211d38" : "#111425",
                      cursor: "pointer",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        marginBottom: 6,
                      }}
                    >
                      <strong style={{ fontSize: 14 }}>{card.title}</strong>
                      <span
                        style={{
                          fontSize: 10,
                          padding: "2px 7px",
                          borderRadius: 10,
                          background: "#2a3158",
                          color: "#fab982",
                        }}
                      >
                        {card.badge}
                      </span>
                    </div>
                    <div style={{ fontSize: 12, opacity: 0.8, lineHeight: 1.45 }}>
                      {card.subtitle}
                    </div>
                  </div>
                );
              })}
            </div>

            <form
              onSubmit={handleCreateProject}
              style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}
            >
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Project title (e.g. Beetle Knight, Frostweaver Class, Molten King)"
                style={{
                  flex: "1 1 280px",
                  padding: "9px 12px",
                  borderRadius: 6,
                  border: "1px solid #363e6b",
                  background: "#0e101d",
                  color: "#fff",
                  fontSize: 14,
                }}
              />
              <button
                type="submit"
                disabled={creating || !title.trim()}
                style={{
                  padding: "9px 20px",
                  borderRadius: 6,
                  background: "#fab982",
                  color: "#131524",
                  border: "none",
                  fontWeight: 700,
                  fontSize: 14,
                  cursor: "pointer",
                }}
              >
                {creating ? "Creating Workspace…" : `Create ${selectedScope} Workspace`}
              </button>
            </form>

            {errorMsg && (
              <div style={{ marginTop: 10, color: "#ff8a8a", fontSize: 13 }}>{errorMsg}</div>
            )}
          </section>

          {/* Existing Projects List */}
          <section>
            <h2 style={{ margin: "0 0 12px", fontSize: 17 }}>Your Projects (RLS-Isolated)</h2>
            {loading ? (
              <div style={{ fontSize: 13, opacity: 0.7 }}>Loading projects over GraphQL…</div>
            ) : projects.length === 0 ? (
              <div
                style={{
                  padding: 20,
                  background: "#15182b",
                  borderRadius: 8,
                  border: "1px solid #2b3154",
                  fontSize: 13,
                  opacity: 0.8,
                }}
              >
                No authoring projects yet. Create your first project above to open the split-pane
                studio.
              </div>
            ) : (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))",
                  gap: 12,
                }}
              >
                {projects.map((proj) => (
                  <Link
                    key={proj.id}
                    href={`/authoring/${proj.id}`}
                    style={{
                      display: "block",
                      padding: 16,
                      borderRadius: 8,
                      background: "#15182b",
                      border: "1px solid #2b3154",
                      color: "#e9ecf8",
                      textDecoration: "none",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        marginBottom: 6,
                      }}
                    >
                      <strong style={{ fontSize: 15 }}>{proj.title}</strong>
                      <span
                        style={{
                          fontSize: 10,
                          padding: "2px 7px",
                          borderRadius: 10,
                          background: "#262d52",
                          color: "#9ec4f0",
                        }}
                      >
                        {proj.scope}
                      </span>
                    </div>
                    <div style={{ fontSize: 11, opacity: 0.7 }}>
                      HEAD Rev: {proj.headRevisionId?.slice(0, 8)} · Updated{" "}
                      {new Date(proj.updatedAt).toLocaleString()}
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <footer
            style={{
              marginTop: 40,
              paddingTop: 18,
              borderTop: "1px solid #262b47",
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              gap: "8px 18px",
              fontSize: 12,
              opacity: 0.78,
            }}
          >
            <a href="https://hiddenswitch.com/" style={{ color: "#cfd5f0", textDecoration: "none" }}>
              © {new Date().getFullYear()} Hidden Switch, Inc.
            </a>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 16px" }}>
              <Link href="/privacy" style={{ color: "#cfd5f0", textDecoration: "none" }}>
                Privacy Policy
              </Link>
              <Link href="/dpa" style={{ color: "#cfd5f0", textDecoration: "none" }}>
                Data Protection Agreement
              </Link>
              <Link href="/contribute" style={{ color: "#cfd5f0", textDecoration: "none" }}>
                Contribute
              </Link>
              <a href="https://discord.gg/HmbESh2" style={{ color: "#cfd5f0", textDecoration: "none" }}>
                Discord
              </a>
            </div>
          </footer>
        </div>
      </div>
    </>
  );
};

export default AuthoringHubPage;
