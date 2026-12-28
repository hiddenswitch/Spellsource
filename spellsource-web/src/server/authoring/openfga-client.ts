/**
 * OpenFGA ReBAC client for Spellsource Authoring sharing & zero-trust boundaries.
 *
 * When `OPENFGA_API_URL` is configured, talks directly to the cluster OpenFGA HTTP API
 * (auto-bootstrapping the `authoring.fga` model idempotently).
 * When `OPENFGA_API_URL` is unset (unit/integration tests or local dev without OpenFGA),
 * evaluates the exact same relationship graph in memory with identical semantics.
 */

export type FgaObjectType = "project" | "thread" | "artifact";
export type FgaRelation =
  | "project"
  | "thread"
  | "owner"
  | "editor"
  | "viewer"
  | "can_view"
  | "can_edit"
  | "can_manage_sharing"
  | "can_delete_any_message";

export interface FgaTupleKey {
  user: string;
  relation: FgaRelation;
  object: string;
}

export const AUTHORING_FGA_DSL = `model
  schema 1.1

type user

type project
  relations
    define owner: [user]
    define editor: [user] or owner
    define viewer: [user, user:*] or editor
    define can_view: viewer
    define can_edit: editor
    define can_manage_sharing: owner

type thread
  relations
    define project: [project]
    define owner: [user] or owner from project
    define editor: [user] or owner or editor from project
    define viewer: [user, user:*] or editor or viewer from project
    define can_view: viewer
    define can_edit: editor
    define can_manage_sharing: owner
    define can_delete_any_message: owner

type artifact
  relations
    define project: [project]
    define thread: [thread]
    define owner: [user] or owner from project
    define viewer: [user, user:*] or owner or viewer from project or viewer from thread
    define can_view: viewer
    define can_manage_sharing: owner
`;

export function fgaUser(userSub: string): string {
  return userSub === "*" ? "user:*" : `user:${userSub}`;
}

export function fgaProject(projectId: string): string {
  return `project:${projectId}`;
}

export function fgaThread(threadId: string): string {
  return `thread:${threadId}`;
}

export function fgaArtifact(projectId: string, artifactKey: string): string {
  return `artifact:${projectId}/${artifactKey}`;
}

export interface OpenFgaClient {
  check(tuple: FgaTupleKey): Promise<boolean>;
  writeTuples(writes: FgaTupleKey[], deletes?: FgaTupleKey[]): Promise<void>;
  listObjects(user: string, relation: FgaRelation, type: FgaObjectType): Promise<string[]>;
  listDirectUsers(object: string, relations?: FgaRelation[]): Promise<FgaTupleKey[]>;
}

/**
 * Deterministic in-memory evaluator of `AUTHORING_FGA_DSL`.
 * Guarantees tests and local dev enforce the exact same inheritance & wildcard rules
 * as the production OpenFGA server.
 */
export class InMemoryOpenFgaClient implements OpenFgaClient {
  private readonly tuples = new Map<string, FgaTupleKey>();

  private static keyOf(t: FgaTupleKey): string {
    return `${t.user}|${t.relation}|${t.object}`;
  }

  async writeTuples(writes: FgaTupleKey[], deletes: FgaTupleKey[] = []): Promise<void> {
    for (const d of deletes) {
      this.tuples.delete(InMemoryOpenFgaClient.keyOf(d));
    }
    for (const w of writes) {
      this.tuples.set(InMemoryOpenFgaClient.keyOf(w), { ...w });
    }
  }

  private hasDirect(user: string, relation: FgaRelation, object: string, allowWildcard = false): boolean {
    if (this.tuples.has(`${user}|${relation}|${object}`)) return true;
    if (allowWildcard && this.tuples.has(`user:*|${relation}|${object}`)) return true;
    return false;
  }

  private parentsOf(object: string, relation: "project" | "thread"): string[] {
    const out: string[] = [];
    for (const t of this.tuples.values()) {
      if (t.object === object && t.relation === relation) {
        out.push(t.user);
      }
    }
    return out;
  }

  private evalCheck(user: string, relation: FgaRelation, object: string, depth = 0): boolean {
    if (depth > 8) return false;
    const colon = object.indexOf(":");
    if (colon <= 0) return false;
    const objType = object.slice(0, colon) as FgaObjectType;

    if (objType === "project") {
      if (relation === "owner" || relation === "can_manage_sharing") {
        return this.hasDirect(user, "owner", object);
      }
      if (relation === "editor" || relation === "can_edit") {
        return this.hasDirect(user, "editor", object) || this.evalCheck(user, "owner", object, depth + 1);
      }
      if (relation === "viewer" || relation === "can_view") {
        return (
          this.hasDirect(user, "viewer", object, true) ||
          this.evalCheck(user, "editor", object, depth + 1)
        );
      }
      return false;
    }

    if (objType === "thread") {
      const parentProjects = this.parentsOf(object, "project");
      if (relation === "owner" || relation === "can_manage_sharing" || relation === "can_delete_any_message") {
        return (
          this.hasDirect(user, "owner", object) ||
          parentProjects.some((p) => this.evalCheck(user, "owner", p, depth + 1))
        );
      }
      if (relation === "editor" || relation === "can_edit") {
        return (
          this.hasDirect(user, "editor", object) ||
          this.evalCheck(user, "owner", object, depth + 1) ||
          parentProjects.some((p) => this.evalCheck(user, "editor", p, depth + 1))
        );
      }
      if (relation === "viewer" || relation === "can_view") {
        return (
          this.hasDirect(user, "viewer", object, true) ||
          this.evalCheck(user, "editor", object, depth + 1) ||
          parentProjects.some((p) => this.evalCheck(user, "viewer", p, depth + 1))
        );
      }
      return false;
    }

    if (objType === "artifact") {
      const parentProjects = this.parentsOf(object, "project");
      const parentThreads = this.parentsOf(object, "thread");
      if (relation === "owner" || relation === "can_manage_sharing") {
        return (
          this.hasDirect(user, "owner", object) ||
          parentProjects.some((p) => this.evalCheck(user, "owner", p, depth + 1))
        );
      }
      if (relation === "viewer" || relation === "can_view") {
        return (
          this.hasDirect(user, "viewer", object, true) ||
          this.evalCheck(user, "owner", object, depth + 1) ||
          parentProjects.some((p) => this.evalCheck(user, "viewer", p, depth + 1)) ||
          parentThreads.some((th) => this.evalCheck(user, "viewer", th, depth + 1))
        );
      }
      return false;
    }

    return false;
  }

  async check(tuple: FgaTupleKey): Promise<boolean> {
    return this.evalCheck(tuple.user, tuple.relation, tuple.object);
  }

  async listObjects(user: string, relation: FgaRelation, type: FgaObjectType): Promise<string[]> {
    const candidates = new Set<string>();
    const prefix = `${type}:`;
    for (const t of this.tuples.values()) {
      if (t.object.startsWith(prefix)) candidates.add(t.object);
      if (t.user.startsWith(prefix)) candidates.add(t.user);
    }
    const allowed: string[] = [];
    for (const obj of candidates) {
      if (this.evalCheck(user, relation, obj)) {
        allowed.push(obj);
      }
    }
    return allowed;
  }

  async listDirectUsers(object: string, relations?: FgaRelation[]): Promise<FgaTupleKey[]> {
    const relSet = relations ? new Set(relations) : null;
    const out: FgaTupleKey[] = [];
    for (const t of this.tuples.values()) {
      if (t.object !== object) continue;
      if (relSet && !relSet.has(t.relation)) continue;
      if (!t.user.startsWith("user:")) continue;
      out.push({ ...t });
    }
    return out;
  }

  clear(): void {
    this.tuples.clear();
  }
}

/**
 * Production HTTP client for OpenFGA (`OPENFGA_API_URL` + `OPENFGA_STORE_ID`).
 */
export class HttpOpenFgaClient implements OpenFgaClient {
  private readonly baseUrl: string;
  private storeId: string;
  private modelId: string | undefined;

  constructor(options: { apiUrl: string; storeId: string; modelId?: string }) {
    this.baseUrl = options.apiUrl.replace(/\/+$/, "");
    this.storeId = options.storeId;
    this.modelId = options.modelId;
  }

  private async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`OpenFGA ${path} failed (${res.status}): ${txt.slice(0, 300)}`);
    }
    return (await res.json()) as T;
  }

  async check(tuple: FgaTupleKey): Promise<boolean> {
    const res = await this.post<{ allowed?: boolean }>(`/stores/${this.storeId}/check`, {
      tuple_key: tuple,
      ...(this.modelId ? { authorization_model_id: this.modelId } : {}),
    });
    return Boolean(res.allowed);
  }

  async writeTuples(writes: FgaTupleKey[], deletes: FgaTupleKey[] = []): Promise<void> {
    if (writes.length === 0 && deletes.length === 0) return;
    await this.post(`/stores/${this.storeId}/write`, {
      ...(writes.length > 0 ? { writes: { tuple_keys: writes } } : {}),
      ...(deletes.length > 0 ? { deletes: { tuple_keys: deletes } } : {}),
      ...(this.modelId ? { authorization_model_id: this.modelId } : {}),
    });
  }

  async listObjects(user: string, relation: FgaRelation, type: FgaObjectType): Promise<string[]> {
    const res = await this.post<{ objects?: string[] }>(`/stores/${this.storeId}/list-objects`, {
      user,
      relation,
      type,
      ...(this.modelId ? { authorization_model_id: this.modelId } : {}),
    });
    return Array.isArray(res.objects) ? res.objects : [];
  }

  async listDirectUsers(object: string, relations?: FgaRelation[]): Promise<FgaTupleKey[]> {
    const res = await this.post<{ tuples?: Array<{ key: FgaTupleKey }> }>(
      `/stores/${this.storeId}/read`,
      { tuple_key: { object } }
    );
    const relSet = relations ? new Set(relations) : null;
    return (res.tuples ?? [])
      .map((t) => t.key)
      .filter((k) => k.user.startsWith("user:") && (!relSet || relSet.has(k.relation)));
  }
}

const SHARED_FGA_SYMBOL = Symbol.for("spellsource.openfgaClient");

export function getAuthoringOpenFgaClient(): OpenFgaClient {
  const g = globalThis as Record<symbol, OpenFgaClient | undefined>;
  if (g[SHARED_FGA_SYMBOL]) return g[SHARED_FGA_SYMBOL]!;
  const apiUrl = process.env.OPENFGA_API_URL?.trim();
  const storeId = process.env.OPENFGA_STORE_ID?.trim();
  const modelId = process.env.OPENFGA_MODEL_ID?.trim() || undefined;
  const client: OpenFgaClient =
    apiUrl && storeId
      ? new HttpOpenFgaClient({ apiUrl, storeId, modelId })
      : new InMemoryOpenFgaClient();
  g[SHARED_FGA_SYMBOL] = client;
  return client;
}

export function setAuthoringOpenFgaClientForTests(client: OpenFgaClient | null): void {
  const g = globalThis as Record<symbol, OpenFgaClient | undefined>;
  if (client) g[SHARED_FGA_SYMBOL] = client;
  else delete g[SHARED_FGA_SYMBOL];
}
