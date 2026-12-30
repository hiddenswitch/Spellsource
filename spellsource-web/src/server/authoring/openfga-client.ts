import {
  context as otelContext,
  propagation as otelPropagation,
  SpanKind,
  SpanStatusCode,
  trace as otelTrace,
} from "@opentelemetry/api";

/**
 * OpenFGA ReBAC client for Spellsource Authoring sharing, match invitations, & zero-trust boundaries.
 *
 * Enforces the single-issuer Keycloak + OpenFGA architecture:
 * - Principals are `user:<sub>` (full Keycloak accounts) or `guest:<sub>` (Keycloak `Guest_*` accounts).
 * - Share/play/opponent links are modeled natively as `invite:<uuid>` objects in OpenFGA.
 * - `guest:<sub>` is statically excluded by the OpenFGA type system from `owner`, `editor`,
 *   `can_edit`, `can_steer`, `can_manage_sharing`, `dual_controller`, and `can_control_seat0`.
 */

export type FgaObjectType = "invite" | "project" | "thread" | "artifact" | "match_session";
export type FgaRelation =
  | "creator"
  | "can_redeem_user"
  | "can_redeem_guest"
  | "redeemed_user"
  | "redeemed_viewer"
  | "project"
  | "thread"
  | "owner"
  | "editor"
  | "viewer"
  | "dual_controller"
  | "opponent"
  | "spectator"
  | "both_hands_viewer"
  | "can_view"
  | "can_edit"
  | "can_fork"
  | "can_steer"
  | "can_stop_any_run"
  | "can_download"
  | "can_manage_sharing"
  | "can_delete_any_message"
  | "can_control_seat0"
  | "can_control_seat1"
  | "can_spectate"
  | "can_view_both_hands"
  | "can_manage_match";

export interface FgaTupleCondition {
  name: "non_expired" | string;
  context?: Record<string, unknown>;
}

export interface FgaTupleKey {
  user: string;
  relation: FgaRelation;
  object: string;
  condition?: FgaTupleCondition;
}

export interface FgaCheckOptions {
  context?: Record<string, unknown>;
}

export const AUTHORING_FGA_DSL = `model
  schema 1.1

type user
type guest

type invite
  relations
    define creator: [user]
    define can_redeem_user: [user, user:*, user:* with non_expired]
    define can_redeem_guest: [guest, guest:*, guest:* with non_expired]
    define redeemed_user: [user]
    define redeemed_viewer: [user, guest]

type project
  relations
    define owner: [user]
    define editor: [user, invite#redeemed_user] or owner
    define viewer: [user, guest, invite#redeemed_viewer] or editor
    define can_view: viewer
    define can_edit: editor
    define can_fork: viewer
    define can_manage_sharing: owner

type thread
  relations
    define project: [project]
    define owner: [user] or owner from project
    define editor: [user, invite#redeemed_user] or owner or editor from project
    define viewer: [user, guest, invite#redeemed_viewer] or editor or viewer from project
    define can_view: viewer
    define can_edit: editor
    define can_steer: editor
    define can_stop_any_run: owner
    define can_manage_sharing: owner
    define can_delete_any_message: owner

type artifact
  relations
    define project: [project]
    define thread: [thread]
    define owner: [user] or owner from project
    define viewer: [user, guest, invite#redeemed_viewer] or owner or viewer from project or viewer from thread
    define can_view: viewer
    define can_download: viewer
    define can_manage_sharing: owner

type match_session
  relations
    define project: [project]
    define thread: [thread]
    define owner: [user] or owner from project
    define dual_controller: [user, invite#redeemed_user] or owner or editor from thread
    define opponent: [user, guest, invite#redeemed_viewer]
    define spectator: [user, guest, invite#redeemed_viewer] or viewer from thread or viewer from project
    define both_hands_viewer: [user, guest, user:*, guest:*] or owner
    define can_control_seat0: dual_controller
    define can_control_seat1: opponent
    define can_spectate: spectator or dual_controller or opponent
    define can_view_both_hands: both_hands_viewer
    define can_manage_match: owner

condition non_expired(current_time: timestamp, expires_at: timestamp) {
  current_time < expires_at
}
`;

export function isGuestUsername(username?: string | null): boolean {
  return typeof username === "string" && /^guest_/i.test(username.trim());
}

export function fgaUser(userSub: string): string {
  return userSub === "*" ? "user:*" : `user:${userSub}`;
}

export function fgaGuest(guestSub: string): string {
  return guestSub === "*" ? "guest:*" : `guest:${guestSub}`;
}

export function fgaPrincipal(sub: string, isGuest = false): string {
  return isGuest ? fgaGuest(sub) : fgaUser(sub);
}

export function fgaInvite(inviteId: string): string {
  return `invite:${inviteId}`;
}

export function fgaInviteUserset(
  inviteId: string,
  relation: "redeemed_user" | "redeemed_viewer"
): string {
  return `invite:${inviteId}#${relation}`;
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

export function fgaMatchSession(sessionId: string): string {
  return `match_session:${sessionId}`;
}

export interface OpenFgaClient {
  check(tuple: FgaTupleKey, options?: FgaCheckOptions): Promise<boolean>;
  writeTuples(writes: FgaTupleKey[], deletes?: FgaTupleKey[]): Promise<void>;
  listObjects(user: string, relation: FgaRelation, type: FgaObjectType): Promise<string[]>;
  listDirectUsers(object: string, relations?: FgaRelation[]): Promise<FgaTupleKey[]>;
  readObjectTuples?(object: string): Promise<FgaTupleKey[]>;
}

/**
 * Deterministic in-memory evaluator of `AUTHORING_FGA_DSL`.
 * Guarantees tests and local dev enforce the exact same `user` vs `guest` type checks,
 * `invite#redeemed_*` userset indirection, and `non_expired` condition rules as OpenFGA.
 */
export class InMemoryOpenFgaClient implements OpenFgaClient {
  private readonly tuples = new Map<string, FgaTupleKey>();

  private static keyOf(t: FgaTupleKey): string {
    return `${t.user}|${t.relation}|${t.object}`;
  }

  private static principalType(principal: string): "user" | "guest" | "userset" | "other" {
    if (principal.includes("#")) return "userset";
    if (principal.startsWith("user:")) return "user";
    if (principal.startsWith("guest:")) return "guest";
    return "other";
  }

  async writeTuples(writes: FgaTupleKey[], deletes: FgaTupleKey[] = []): Promise<void> {
    for (const d of deletes) {
      this.tuples.delete(InMemoryOpenFgaClient.keyOf(d));
    }
    for (const w of writes) {
      const pType = InMemoryOpenFgaClient.principalType(w.user);
      if (
        pType === "guest" &&
        (w.relation === "owner" ||
          w.relation === "editor" ||
          w.relation === "creator" ||
          w.relation === "can_redeem_user" ||
          w.relation === "redeemed_user" ||
          w.relation === "dual_controller")
      ) {
        throw new Error(
          `OpenFGA type error: '${w.user}' is not an allowed direct user type for relation '${w.relation}' on '${w.object}'.`
        );
      }
      this.tuples.set(InMemoryOpenFgaClient.keyOf(w), { ...w });
    }
  }

  private matchesCondition(
    tuple: FgaTupleKey | undefined,
    context?: Record<string, unknown>
  ): boolean {
    if (!tuple) return false;
    if (!tuple.condition) return true;
    if (tuple.condition.name === "non_expired") {
      const expiresAtRaw = tuple.condition.context?.expires_at;
      if (typeof expiresAtRaw !== "string") return true;
      const nowMs =
        typeof context?.current_time === "string"
          ? Date.parse(context.current_time)
          : Date.now();
      const expMs = Date.parse(expiresAtRaw);
      if (Number.isNaN(expMs) || Number.isNaN(nowMs)) return false;
      return nowMs < expMs;
    }
    return true;
  }

  private hasDirect(
    user: string,
    relation: FgaRelation,
    object: string,
    allowWildcard = false,
    depth = 0,
    context?: Record<string, unknown>
  ): boolean {
    const exact = this.tuples.get(`${user}|${relation}|${object}`);
    if (this.matchesCondition(exact, context)) return true;

    const pType = InMemoryOpenFgaClient.principalType(user);
    if (allowWildcard && (pType === "user" || pType === "guest")) {
      const wildcard = this.tuples.get(`${pType}:*|${relation}|${object}`);
      if (this.matchesCondition(wildcard, context)) return true;
    }

    for (const t of this.tuples.values()) {
      if (t.object !== object || t.relation !== relation) continue;
      const hashIdx = t.user.indexOf("#");
      if (hashIdx <= 0 || !this.matchesCondition(t, context)) continue;
      const refObject = t.user.slice(0, hashIdx);
      const refRel = t.user.slice(hashIdx + 1) as FgaRelation;
      if (this.evalCheck(user, refRel, refObject, depth + 1, context)) {
        return true;
      }
    }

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

  private evalCheck(
    user: string,
    relation: FgaRelation,
    object: string,
    depth = 0,
    context?: Record<string, unknown>
  ): boolean {
    if (depth > 8) return false;
    const colon = object.indexOf(":");
    if (colon <= 0) return false;
    const objType = object.slice(0, colon) as FgaObjectType;
    const isUser = user.startsWith("user:");
    const isGuest = user.startsWith("guest:");

    if (objType === "invite") {
      if (relation === "creator") {
        return isUser && this.hasDirect(user, "creator", object, false, depth, context);
      }
      if (relation === "can_redeem_user") {
        return isUser && this.hasDirect(user, "can_redeem_user", object, true, depth, context);
      }
      if (relation === "can_redeem_guest") {
        return isGuest && this.hasDirect(user, "can_redeem_guest", object, true, depth, context);
      }
      if (relation === "redeemed_user") {
        return isUser && this.hasDirect(user, "redeemed_user", object, false, depth, context);
      }
      if (relation === "redeemed_viewer") {
        return (
          (isUser || isGuest) &&
          this.hasDirect(user, "redeemed_viewer", object, false, depth, context)
        );
      }
      return false;
    }

    if (objType === "project") {
      if (relation === "owner" || relation === "can_manage_sharing") {
        return isUser && this.hasDirect(user, "owner", object, false, depth, context);
      }
      if (relation === "editor" || relation === "can_edit") {
        return (
          isUser &&
          (this.hasDirect(user, "editor", object, false, depth, context) ||
            this.evalCheck(user, "owner", object, depth + 1, context))
        );
      }
      if (relation === "viewer" || relation === "can_view" || relation === "can_fork") {
        return (
          this.hasDirect(user, "viewer", object, false, depth, context) ||
          this.evalCheck(user, "editor", object, depth + 1, context)
        );
      }
      return false;
    }

    if (objType === "thread") {
      const parentProjects = this.parentsOf(object, "project");
      if (
        relation === "owner" ||
        relation === "can_manage_sharing" ||
        relation === "can_delete_any_message" ||
        relation === "can_stop_any_run"
      ) {
        return (
          isUser &&
          (this.hasDirect(user, "owner", object, false, depth, context) ||
            parentProjects.some((p) => this.evalCheck(user, "owner", p, depth + 1, context)))
        );
      }
      if (relation === "editor" || relation === "can_edit" || relation === "can_steer") {
        return (
          isUser &&
          (this.hasDirect(user, "editor", object, false, depth, context) ||
            this.evalCheck(user, "owner", object, depth + 1, context) ||
            parentProjects.some((p) => this.evalCheck(user, "editor", p, depth + 1, context)))
        );
      }
      if (relation === "viewer" || relation === "can_view") {
        return (
          this.hasDirect(user, "viewer", object, false, depth, context) ||
          this.evalCheck(user, "editor", object, depth + 1, context) ||
          parentProjects.some((p) => this.evalCheck(user, "viewer", p, depth + 1, context))
        );
      }
      return false;
    }

    if (objType === "artifact") {
      const parentProjects = this.parentsOf(object, "project");
      const parentThreads = this.parentsOf(object, "thread");
      if (relation === "owner" || relation === "can_manage_sharing") {
        return (
          isUser &&
          (this.hasDirect(user, "owner", object, false, depth, context) ||
            parentProjects.some((p) => this.evalCheck(user, "owner", p, depth + 1, context)))
        );
      }
      if (relation === "viewer" || relation === "can_view" || relation === "can_download") {
        return (
          this.hasDirect(user, "viewer", object, false, depth, context) ||
          this.evalCheck(user, "owner", object, depth + 1, context) ||
          parentProjects.some((p) => this.evalCheck(user, "viewer", p, depth + 1, context)) ||
          parentThreads.some((th) => this.evalCheck(user, "viewer", th, depth + 1, context))
        );
      }
      return false;
    }

    if (objType === "match_session") {
      const parentProjects = this.parentsOf(object, "project");
      const parentThreads = this.parentsOf(object, "thread");
      if (relation === "owner" || relation === "can_manage_match") {
        return (
          isUser &&
          (this.hasDirect(user, "owner", object, false, depth, context) ||
            parentProjects.some((p) => this.evalCheck(user, "owner", p, depth + 1, context)))
        );
      }
      if (relation === "dual_controller" || relation === "can_control_seat0") {
        return (
          isUser &&
          (this.hasDirect(user, "dual_controller", object, false, depth, context) ||
            this.evalCheck(user, "owner", object, depth + 1, context) ||
            parentThreads.some((th) => this.evalCheck(user, "editor", th, depth + 1, context)))
        );
      }
      if (relation === "opponent" || relation === "can_control_seat1") {
        return this.hasDirect(user, "opponent", object, false, depth, context);
      }
      if (relation === "both_hands_viewer" || relation === "can_view_both_hands") {
        return (
          this.hasDirect(user, "both_hands_viewer", object, true, depth, context) ||
          this.evalCheck(user, "owner", object, depth + 1, context)
        );
      }
      if (relation === "spectator") {
        return (
          this.hasDirect(user, "spectator", object, false, depth, context) ||
          parentThreads.some((th) => this.evalCheck(user, "viewer", th, depth + 1, context)) ||
          parentProjects.some((p) => this.evalCheck(user, "viewer", p, depth + 1, context))
        );
      }
      if (relation === "can_spectate") {
        return (
          this.evalCheck(user, "spectator", object, depth + 1, context) ||
          this.evalCheck(user, "dual_controller", object, depth + 1, context) ||
          this.evalCheck(user, "opponent", object, depth + 1, context)
        );
      }
      return false;
    }

    return false;
  }

  async check(tuple: FgaTupleKey, options?: FgaCheckOptions): Promise<boolean> {
    return this.evalCheck(tuple.user, tuple.relation, tuple.object, 0, options?.context);
  }

  async listObjects(
    user: string,
    relation: FgaRelation,
    type: FgaObjectType
  ): Promise<string[]> {
    const candidates = new Set<string>();
    const prefix = `${type}:`;
    for (const t of this.tuples.values()) {
      if (t.object.startsWith(prefix)) candidates.add(t.object);
      if (t.user.startsWith(prefix) && !t.user.includes("#")) candidates.add(t.user);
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
      if (
        (!t.user.startsWith("user:") && !t.user.startsWith("guest:")) ||
        t.user.endsWith(":*") ||
        t.user.includes("#")
      ) {
        continue;
      }
      out.push({ ...t });
    }
    return out;
  }

  async readObjectTuples(object: string): Promise<FgaTupleKey[]> {
    const out: FgaTupleKey[] = [];
    for (const t of this.tuples.values()) {
      if (t.object === object) out.push({ ...t });
    }
    return out;
  }

  clear(): void {
    this.tuples.clear();
  }
}

const fgaThis = () => ({ this: {} });
const fgaComputed = (relation: string) => ({ computedUserset: { relation } });
const fgaFromParent = (tupleset: string, relation: string) => ({
  tupleToUserset: { tupleset: { relation: tupleset }, computedUserset: { relation } },
});
const fgaUnion = (...child: Array<Record<string, unknown>>) => ({ union: { child } });
const fgaDirect = (...types: Array<Record<string, unknown>>) => ({
  directly_related_user_types: types,
});
const FGA_USER = { type: "user" };
const FGA_GUEST = { type: "guest" };
const FGA_USER_WILDCARD = { type: "user", wildcard: {} };
const FGA_GUEST_WILDCARD = { type: "guest", wildcard: {} };
const FGA_COND_USER_WILDCARD = { type: "user", wildcard: {}, condition: "non_expired" };
const FGA_COND_GUEST_WILDCARD = { type: "guest", wildcard: {}, condition: "non_expired" };
const FGA_INVITE_REDEEMED_USER = { type: "invite", relation: "redeemed_user" };
const FGA_INVITE_REDEEMED_VIEWER = { type: "invite", relation: "redeemed_viewer" };
const FGA_EDITOR_TYPES = fgaDirect(FGA_USER, FGA_INVITE_REDEEMED_USER);
const FGA_VIEWER_TYPES = fgaDirect(FGA_USER, FGA_GUEST, FGA_INVITE_REDEEMED_VIEWER);

/**
 * Compiled OpenFGA v1.1 JSON authorization model corresponding 1:1 to `AUTHORING_FGA_DSL`.
 */
export const AUTHORING_FGA_MODEL_JSON: Record<string, unknown> = {
  schema_version: "1.1",
  type_definitions: [
    FGA_USER,
    FGA_GUEST,
    {
      type: "invite",
      relations: {
        creator: fgaThis(),
        can_redeem_user: fgaThis(),
        can_redeem_guest: fgaThis(),
        redeemed_user: fgaThis(),
        redeemed_viewer: fgaThis(),
      },
      metadata: {
        relations: {
          creator: fgaDirect(FGA_USER),
          can_redeem_user: fgaDirect(FGA_USER, FGA_USER_WILDCARD, FGA_COND_USER_WILDCARD),
          can_redeem_guest: fgaDirect(FGA_GUEST, FGA_GUEST_WILDCARD, FGA_COND_GUEST_WILDCARD),
          redeemed_user: fgaDirect(FGA_USER),
          redeemed_viewer: fgaDirect(FGA_USER, FGA_GUEST),
        },
      },
    },
    {
      type: "project",
      relations: {
        owner: fgaThis(),
        editor: fgaUnion(fgaThis(), fgaComputed("owner")),
        viewer: fgaUnion(fgaThis(), fgaComputed("editor")),
        can_view: fgaComputed("viewer"),
        can_edit: fgaComputed("editor"),
        can_fork: fgaComputed("viewer"),
        can_manage_sharing: fgaComputed("owner"),
      },
      metadata: {
        relations: {
          owner: fgaDirect(FGA_USER),
          editor: FGA_EDITOR_TYPES,
          viewer: FGA_VIEWER_TYPES,
        },
      },
    },
    {
      type: "thread",
      relations: {
        project: fgaThis(),
        owner: fgaUnion(fgaThis(), fgaFromParent("project", "owner")),
        editor: fgaUnion(fgaThis(), fgaComputed("owner"), fgaFromParent("project", "editor")),
        viewer: fgaUnion(fgaThis(), fgaComputed("editor"), fgaFromParent("project", "viewer")),
        can_view: fgaComputed("viewer"),
        can_edit: fgaComputed("editor"),
        can_steer: fgaComputed("editor"),
        can_stop_any_run: fgaComputed("owner"),
        can_manage_sharing: fgaComputed("owner"),
        can_delete_any_message: fgaComputed("owner"),
      },
      metadata: {
        relations: {
          project: fgaDirect({ type: "project" }),
          owner: fgaDirect(FGA_USER),
          editor: FGA_EDITOR_TYPES,
          viewer: FGA_VIEWER_TYPES,
        },
      },
    },
    {
      type: "artifact",
      relations: {
        project: fgaThis(),
        thread: fgaThis(),
        owner: fgaUnion(fgaThis(), fgaFromParent("project", "owner")),
        viewer: fgaUnion(
          fgaThis(),
          fgaComputed("owner"),
          fgaFromParent("project", "viewer"),
          fgaFromParent("thread", "viewer")
        ),
        can_view: fgaComputed("viewer"),
        can_download: fgaComputed("viewer"),
        can_manage_sharing: fgaComputed("owner"),
      },
      metadata: {
        relations: {
          project: fgaDirect({ type: "project" }),
          thread: fgaDirect({ type: "thread" }),
          owner: fgaDirect(FGA_USER),
          viewer: FGA_VIEWER_TYPES,
        },
      },
    },
    {
      type: "match_session",
      relations: {
        project: fgaThis(),
        thread: fgaThis(),
        owner: fgaUnion(fgaThis(), fgaFromParent("project", "owner")),
        dual_controller: fgaUnion(
          fgaThis(),
          fgaComputed("owner"),
          fgaFromParent("thread", "editor")
        ),
        opponent: fgaThis(),
        spectator: fgaUnion(
          fgaThis(),
          fgaFromParent("thread", "viewer"),
          fgaFromParent("project", "viewer")
        ),
        both_hands_viewer: fgaUnion(fgaThis(), fgaComputed("owner")),
        can_control_seat0: fgaComputed("dual_controller"),
        can_control_seat1: fgaComputed("opponent"),
        can_spectate: fgaUnion(
          fgaComputed("spectator"),
          fgaComputed("dual_controller"),
          fgaComputed("opponent")
        ),
        can_view_both_hands: fgaComputed("both_hands_viewer"),
        can_manage_match: fgaComputed("owner"),
      },
      metadata: {
        relations: {
          project: fgaDirect({ type: "project" }),
          thread: fgaDirect({ type: "thread" }),
          owner: fgaDirect(FGA_USER),
          dual_controller: FGA_EDITOR_TYPES,
          opponent: FGA_VIEWER_TYPES,
          spectator: FGA_VIEWER_TYPES,
          both_hands_viewer: fgaDirect(
            FGA_USER,
            FGA_GUEST,
            FGA_USER_WILDCARD,
            FGA_GUEST_WILDCARD
          ),
        },
      },
    },
  ],
  conditions: {
    non_expired: {
      name: "non_expired",
      expression: "current_time < expires_at",
      parameters: {
        current_time: { type_name: "TYPE_NAME_TIMESTAMP" },
        expires_at: { type_name: "TYPE_NAME_TIMESTAMP" },
      },
    },
  },
};

function modelHasInviteAndGuestTypes(
  model?: { id?: string; type_definitions?: Array<{ type?: string }> } | null
): boolean {
  if (!model?.id) return false;
  if (!Array.isArray(model.type_definitions)) return true;
  const names = new Set(model.type_definitions.map((t) => t.type));
  return names.has("guest") && names.has("invite");
}

/**
 * Production HTTP client for OpenFGA (`OPENFGA_API_URL`, optional `OPENFGA_STORE_ID` / `OPENFGA_MODEL_ID`).
 * Automatically upgrades an existing OpenFGA store to the v2 `guest` + `invite` authorization model
 * when the latest stored model predates `type invite` / `type guest`.
 */
export class HttpOpenFgaClient implements OpenFgaClient {
  private readonly baseUrl: string;
  private readonly storeName: string;
  private storeId: string;
  private modelId: string | undefined;
  private initialized = false;
  private initPromise: Promise<string> | null = null;

  constructor(options: { apiUrl: string; storeId?: string; modelId?: string; storeName?: string }) {
    this.baseUrl = options.apiUrl.replace(/\/+$/, "");
    this.storeId = options.storeId?.trim() ?? "";
    this.modelId = options.modelId?.trim() || undefined;
    this.storeName = options.storeName?.trim() || "spellsource-authoring";
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>
  ): Promise<T> {
    const tracer = otelTrace.getTracer("spellsource.openfga");
    return tracer.startActiveSpan(
      `openfga ${method} ${path}`,
      {
        kind: SpanKind.CLIENT,
        attributes: {
          "rpc.system": "openfga",
          "http.request.method": method,
          "url.path": path,
        },
      },
      async (span) => {
        try {
          const headers: Record<string, string> = {};
          if (body !== undefined) headers["Content-Type"] = "application/json";
          otelPropagation.inject(otelContext.active(), headers);
          const res = await fetch(`${this.baseUrl}${path}`, {
            method,
            headers,
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          });
          span.setAttribute("http.response.status_code", res.status);
          if (!res.ok) {
            const txt = await res.text().catch(() => "");
            const err = new Error(`OpenFGA ${path} failed (${res.status}): ${txt.slice(0, 300)}`);
            span.recordException(err);
            span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
            throw err;
          }
          span.setStatus({ code: SpanStatusCode.OK });
          return (await res.json()) as T;
        } catch (err) {
          span.recordException(err as Error);
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: err instanceof Error ? err.message : String(err),
          });
          throw err;
        } finally {
          span.end();
        }
      }
    );
  }

  private post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    return this.request<T>("POST", path, body);
  }

  private async ensureStoreId(): Promise<string> {
    if (this.initialized && this.storeId) return this.storeId;
    if (!this.initPromise) {
      this.initPromise = (async () => {
        let resolvedStoreId = this.storeId;
        if (!resolvedStoreId) {
          const listed = await this.request<{
            stores?: Array<{ id: string; name: string }>;
          }>("GET", "/stores");
          resolvedStoreId = listed.stores?.find((s) => s.name === this.storeName)?.id ?? "";
          if (!resolvedStoreId) {
            const created = await this.post<{ id: string }>("/stores", {
              name: this.storeName,
            });
            resolvedStoreId = created.id;
          }
        }
        if (!this.modelId) {
          const models = await this.request<{
            authorization_models?: Array<{
              id: string;
              type_definitions?: Array<{ type?: string }>;
            }>;
          }>("GET", `/stores/${resolvedStoreId}/authorization-models?page_size=1`);
          const latest = models.authorization_models?.[0];
          if (modelHasInviteAndGuestTypes(latest)) {
            this.modelId = latest!.id;
          } else {
            const written = await this.post<{ authorization_model_id: string }>(
              `/stores/${resolvedStoreId}/authorization-models`,
              AUTHORING_FGA_MODEL_JSON
            );
            this.modelId = written.authorization_model_id;
          }
        }
        this.storeId = resolvedStoreId;
        this.initialized = true;
        return resolvedStoreId;
      })().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  async check(tuple: FgaTupleKey, options?: FgaCheckOptions): Promise<boolean> {
    const storeId = await this.ensureStoreId();
    const res = await this.post<{ allowed?: boolean }>(`/stores/${storeId}/check`, {
      tuple_key: tuple,
      ...(options?.context ? { context: options.context } : {}),
      ...(this.modelId ? { authorization_model_id: this.modelId } : {}),
    });
    return Boolean(res.allowed);
  }

  async writeTuples(writes: FgaTupleKey[], deletes: FgaTupleKey[] = []): Promise<void> {
    if (writes.length === 0 && deletes.length === 0) return;
    const storeId = await this.ensureStoreId();
    const stripCond = (d: FgaTupleKey): FgaTupleKey => ({
      user: d.user,
      relation: d.relation,
      object: d.object,
    });
    const cleanDeletes = deletes.map(stripCond);
    try {
      await this.post(`/stores/${storeId}/write`, {
        ...(writes.length > 0 ? { writes: { tuple_keys: writes } } : {}),
        ...(cleanDeletes.length > 0 ? { deletes: { tuple_keys: cleanDeletes } } : {}),
        ...(this.modelId ? { authorization_model_id: this.modelId } : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/failed \(400\)/i.test(msg)) throw err;
      const distinctObjects = [...new Set([...writes, ...cleanDeletes].map((t) => t.object))];
      const existingSet = new Set<string>();
      const tupleSig = (t: FgaTupleKey) => `${t.user}|${t.relation}|${t.object}`;
      for (const obj of distinctObjects) {
        const readRes = await this.post<{ tuples?: Array<{ key: FgaTupleKey }> }>(
          `/stores/${storeId}/read`,
          { tuple_key: { object: obj } }
        );
        for (const item of readRes.tuples ?? []) {
          existingSet.add(tupleSig(item.key));
        }
      }
      const filteredWrites = writes.filter((w) => !existingSet.has(tupleSig(w)));
      const filteredDeletes = cleanDeletes.filter((d) => existingSet.has(tupleSig(d)));
      if (filteredWrites.length === 0 && filteredDeletes.length === 0) return;
      await this.post(`/stores/${storeId}/write`, {
        ...(filteredWrites.length > 0 ? { writes: { tuple_keys: filteredWrites } } : {}),
        ...(filteredDeletes.length > 0 ? { deletes: { tuple_keys: filteredDeletes } } : {}),
        ...(this.modelId ? { authorization_model_id: this.modelId } : {}),
      });
    }
  }

  async listObjects(
    user: string,
    relation: FgaRelation,
    type: FgaObjectType
  ): Promise<string[]> {
    const storeId = await this.ensureStoreId();
    const res = await this.post<{ objects?: string[] }>(`/stores/${storeId}/list-objects`, {
      user,
      relation,
      type,
      ...(this.modelId ? { authorization_model_id: this.modelId } : {}),
    });
    return Array.isArray(res.objects) ? res.objects : [];
  }

  async listDirectUsers(object: string, relations?: FgaRelation[]): Promise<FgaTupleKey[]> {
    const tuples = await this.readObjectTuples(object);
    const relSet = relations ? new Set(relations) : null;
    return tuples.filter(
      (k) =>
        (k.user.startsWith("user:") || k.user.startsWith("guest:")) &&
        !k.user.endsWith(":*") &&
        !k.user.includes("#") &&
        (!relSet || relSet.has(k.relation))
    );
  }

  async readObjectTuples(object: string): Promise<FgaTupleKey[]> {
    const storeId = await this.ensureStoreId();
    const res = await this.post<{ tuples?: Array<{ key: FgaTupleKey }> }>(
      `/stores/${storeId}/read`,
      { tuple_key: { object } }
    );
    return (res.tuples ?? []).map((t) => t.key);
  }
}

const SHARED_FGA_SYMBOL = Symbol.for("spellsource.openfgaClient");

export function getAuthoringOpenFgaClient(): OpenFgaClient {
  const g = globalThis as Record<symbol, OpenFgaClient | undefined>;
  if (g[SHARED_FGA_SYMBOL]) return g[SHARED_FGA_SYMBOL]!;
  const apiUrl = process.env.OPENFGA_API_URL?.trim();
  const storeId = process.env.OPENFGA_STORE_ID?.trim() || undefined;
  const modelId = process.env.OPENFGA_MODEL_ID?.trim() || undefined;
  const client: OpenFgaClient = apiUrl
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
