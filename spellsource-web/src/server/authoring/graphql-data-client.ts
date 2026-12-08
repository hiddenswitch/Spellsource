import { allocateArtVariationBadges } from "./stream-buffer";
import {pngDimensions} from "../../lib/png-dimensions";
import { randomUUID } from "crypto";
import { graphqlHost } from "../../lib/config";
import type {
  ArtVariationBadgeEntry,
  AuthoringGameSnapshot,
  AuthoringLiveSession,
  AuthoringProject,
  AuthoringRevision,
  AuthoringStreamEventRecord,
  BulkRecodeBatch,
  BulkRecodeRow,
  CardsMap,
  GenerationContextJson,
  LiveSessionMode,
  PlayableMatchSnapshot,
  ProjectScope,
  RevisionConflictPayload,
  RevisionSource,
  Rfc6902PatchOp,
  RogueEncounterSpec,
  SharedAuthoringCardPreview,
  SnapshotCompatibilityMode,
  TestsMap,
} from "../../lib/authoring-types";
import { threeWayMergeCardsMap } from "../../lib/card-consistency";
import type { UsageLedgerEvent } from "./quotas";

export interface AuthoringUserAuth {
  userSub: string;
  accessToken: string;
  email?: string;
}

export interface CommitProjectPatchInput {
  projectId: string;
  expectedBaseRevisionId: string;
  patches: Rfc6902PatchOp[];
  proposedCardsMap?: CardsMap;
  encounterSpec?: RogueEncounterSpec | null;
  testsMap?: TestsMap;
  source?: RevisionSource;
  summary: string;
}

export type CommitProjectPatchOutput =
  | { ok: true; revision: AuthoringRevision }
  | { ok: false; conflict: RevisionConflictPayload };

export interface AuthoringChatThreadRecord {
  id: string;
  projectId: string;
  createdBySub: string;
  title: string;
  activeRevisionId?: string | null;
  activeSessionId?: string | null;
  generationContextJson: GenerationContextJson;
  createdAt: string;
  updatedAt: string;
}

export interface AuthoringChatMessageRecord {
  id: string;
  threadId: string;
  projectId: string;
  authorSub: string;
  role: "user" | "assistant" | "system";
  partsJson: unknown[];
  producedRevisionId?: string | null;
  modelId?: string | null;
  promptTokens?: number;
  completionTokens?: number;
  status: "STREAMING" | "COMPLETE" | "ABORTED" | "ERROR";
  createdAt: string;
}

/**
 * Local dev/offline tenant-partitioned memory fallback used ONLY when `KUBERNETES_SERVICE_HOST`
 * is unset and the local GraphQL gateway (`localhost:5678`) is offline (`ECONNREFUSED`).
 * Partitioned strictly by `userSub` to mirror PostgreSQL RLS even in local dev.
 */
interface LocalTenantStore {
  projects: Map<string, AuthoringProject>;
  revisions: Map<string, AuthoringRevision>;
  batches: Map<string, BulkRecodeBatch>;
  threads: Map<string, AuthoringChatThreadRecord>;
  messagesByThread: Map<string, AuthoringChatMessageRecord[]>;
  streamEventsByThread: Map<string, AuthoringStreamEventRecord[]>;
  snapshots: Map<string, AuthoringGameSnapshot>;
  sessions: Map<string, AuthoringLiveSession>;
}

const localStoresByTenant = new Map<string, LocalTenantStore>();

function getLocalTenantStore(userSub: string): LocalTenantStore {
  let store = localStoresByTenant.get(userSub);
  if (!store) {
    store = {
      projects: new Map(),
      revisions: new Map(),
      batches: new Map(),
      threads: new Map(),
      messagesByThread: new Map(),
      streamEventsByThread: new Map(),
      snapshots: new Map(),
      sessions: new Map(),
    };
    localStoresByTenant.set(userSub, store);
  }
  return store;
}

export function sanitizePgJson<T>(value: T): T {
  const json = JSON.stringify(value);
  if (!json) return value;
  return JSON.parse(json.replace(/\\u0000/g, "")) as T;
}

export function createStarterCardsForScope(
  scope: ProjectScope,
  title: string
): { cardsMap: CardsMap; encounterSpec?: RogueEncounterSpec } {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || "ember_spark";

  if (scope === "HERO_CLASS_OR_SET") {
    const classKey = `class_${slug}`;
    const heroKey = `hero_${slug}`;
    const spellKey = `spell_${slug}_bolt`;
    const minionKey = `minion_${slug}_vanguard`;
    return {
      cardsMap: {
        [classKey]: {
          cardKey: classKey,
          cardDesc: {
            name: title,
            type: "CLASS",
            heroClass: "BLUE",
            hero: heroKey,
            rarity: "FREE",
            collectible: true,
            set: "CUSTOM",
            fileFormatVersion: 1,
            art: {
              primary: { r: 0.24, g: 0.42, b: 0.78, a: 1 },
              secondary: { r: 0.14, g: 0.22, b: 0.46, a: 1 },
              highlight: { r: 0.68, g: 0.84, b: 0.98, a: 1 },
              shadow: { r: 0.08, g: 0.11, b: 0.24, a: 1 },
            },
          },
        },
        [heroKey]: {
          cardKey: heroKey,
          cardDesc: {
            name: `${title} Champion`,
            type: "HERO",
            heroClass: "BLUE",
            rarity: "FREE",
            baseManaCost: 0,
            baseHp: 30,
            attributes: {
              MAX_HP: 30,
            },
            collectible: false,
            set: "CUSTOM",
            fileFormatVersion: 1,
          },
        },
        [minionKey]: {
          cardKey: minionKey,
          cardDesc: {
            name: `${title} Vanguard`,
            type: "MINION",
            heroClass: "BLUE",
            rarity: "COMMON",
            baseManaCost: 2,
            baseAttack: 2,
            baseHp: 3,
            description: "Guard. Opener: Gain 2 Armor.",
            battlecry: {
              targetSelection: "NONE",
              spell: {
                class: "BuffSpell",
                target: "FRIENDLY_HERO",
                armorBonus: 2,
              },
            },
            attributes: {
              TAUNT: true,
              BATTLECRY: true,
            },
            collectible: true,
            set: "CUSTOM",
            fileFormatVersion: 1,
          },
        },
        [spellKey]: {
          cardKey: spellKey,
          cardDesc: {
            name: `${title} Bolt`,
            type: "SPELL",
            heroClass: "BLUE",
            rarity: "COMMON",
            baseManaCost: 1,
            description: "Deal 3 damage.",
            targetSelection: "ANY",
            spell: {
              class: "DamageSpell",
              value: 3,
            },
            collectible: true,
            set: "CUSTOM",
            fileFormatVersion: 1,
          },
        },
      },
    };
  }

  if (scope === "ROGUE_ENCOUNTER") {
    const heroKey = `hero_boss_${slug}`;
    const powerKey = `hero_power_${slug}`;
    const scalingKey = `level_scaling_${slug}`;
    const treasureKey = `equipment_${slug}_relic`;
    return {
      cardsMap: {
        [heroKey]: {
          cardKey: heroKey,
          cardDesc: {
            name: `${title} Boss`,
            type: "HERO",
            heroClass: "RUST",
            rarity: "FREE",
            baseManaCost: 0,
            baseHp: 40,
            attributes: {
              MAX_HP: 40,
            },
            heroPower: powerKey,
            collectible: false,
            set: "CUSTOM",
            fileFormatVersion: 1,
          },
        },
        [powerKey]: {
          cardKey: powerKey,
          cardDesc: {
            name: "Molten Decree",
            type: "HERO_POWER",
            heroClass: "RUST",
            rarity: "FREE",
            baseManaCost: 2,
            description: "Deal 2 damage to all enemy minions.",
            targetSelection: "NONE",
            spell: {
              class: "DamageSpell",
              target: "ENEMY_MINIONS",
              value: 2,
            },
            collectible: false,
            set: "CUSTOM",
            fileFormatVersion: 1,
          },
        },
        [scalingKey]: {
          cardKey: scalingKey,
          cardDesc: {
            name: `${title} Scaling`,
            type: "ENCHANTMENT",
            heroClass: "ANY",
            rarity: "FREE",
            description: "Encounter scaling rule.",
            collectible: false,
            set: "CUSTOM",
            fileFormatVersion: 1,
          },
        },
        [treasureKey]: {
          cardKey: treasureKey,
          cardDesc: {
            name: `${title} Relic`,
            type: "ENCHANTMENT",
            heroClass: "ANY",
            rarity: "EPIC",
            description: "Passive: Your spells cost (1) less.",
            attributes: {
              EQUIPMENT: true,
            },
            collectible: false,
            set: "CUSTOM",
            fileFormatVersion: 1,
          },
        },
      },
      encounterSpec: {
        bossHeroCardKey: heroKey,
        bossHeroPowerCardKey: powerKey,
        scalingEnchantmentCardKey: scalingKey,
        encounterLevel: 3,
        bossDeckCardIds: [],
        rewardTreasureCardKeys: [treasureKey],
        rogueChoiceCardKeys: [],
        seed: 424242,
      },
    };
  }

  const cardKey = `minion_${slug}`;
  return {
    cardsMap: {
      [cardKey]: {
        cardKey,
        cardDesc: {
          name: title,
          type: "MINION",
          heroClass: "ANY",
          rarity: "RARE",
          baseManaCost: 3,
          baseAttack: 3,
          baseHp: 4,
          description: "Opener: Deal 2 damage.",
          battlecry: {
            targetSelection: "ANY",
            spell: {
              class: "DamageSpell",
              value: 2,
            },
          },
          attributes: {
            BATTLECRY: true,
          },
          collectible: true,
          set: "CUSTOM",
          fileFormatVersion: 1,
        },
      },
    },
  };
}

/**
 * Executes ALL authoring data operations over the stitched GraphQL gateway
 * (`${graphqlHost}/graphql`) forwarding the authenticated user's NextAuth Keycloak
 * `Bearer ${accessToken}` so PostgreSQL `FORCE ROW LEVEL SECURITY` (`auth.verify_jwt`)
 * is enforced on every transaction.
 */
export class AuthoringGraphQLDataClient {
  public readonly endpoint: string;
  private readonly auth: AuthoringUserAuth;
  private readonly fetchImpl: typeof fetch;

  constructor(
    auth: AuthoringUserAuth,
    options?: { endpoint?: string; fetchImpl?: typeof fetch; allowAnonymous?: boolean }
  ) {
    if (!auth.userSub && !options?.allowAnonymous) {
      throw new Error("AuthoringGraphQLDataClient requires an authenticated userSub.");
    }
    this.auth = auth;
    this.endpoint = options?.endpoint ?? `${graphqlHost.replace(/\/+$/, "")}/graphql`;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private canFallbackOffline(error: unknown): boolean {
    if (process.env.KUBERNETES_SERVICE_HOST) {
      return false;
    }
    if (process.env.AUTHORING_REQUIRE_GRAPHQL === "true") {
      return false;
    }
    const msg = error instanceof Error ? error.message : String(error);
    return /ECONNREFUSED|fetch failed|ENOTFOUND|GraphQL authoring schema not available/i.test(msg);
  }

  async executeGraphQL<TData>(
    query: string,
    variables?: Record<string, unknown>,
    allowAnonymous = false
  ): Promise<TData> {
    if (!allowAnonymous && !this.auth.accessToken && process.env.KUBERNETES_SERVICE_HOST) {
      throw new Error("Missing Keycloak Bearer accessToken for RLS-enforced GraphQL operation.");
    }

    const response = await this.fetchImpl(this.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.auth.accessToken ? { Authorization: `Bearer ${this.auth.accessToken}` } : {}),
      },
      body: JSON.stringify({
        query,
        variables: sanitizePgJson(variables ?? {}),
      }),
    });

    if (!response.ok) {
      throw new Error(`GraphQL HTTP ${response.status}: ${await response.text()}`);
    }

    const json = (await response.json()) as {
      data?: TData;
      errors?: { message: string; extensions?: Record<string, unknown> }[];
    };

    if (json.errors && json.errors.length > 0) {
      const combined = json.errors.map((e) => e.message).join("; ");
      if (/Cannot query field|Unknown type/i.test(combined)) {
        throw new Error(`GraphQL authoring schema not available: ${combined}`);
      }
      throw new Error(combined);
    }

    if (!json.data) {
      throw new Error("Empty GraphQL data payload");
    }

    return json.data;
  }

  async listProjects(): Promise<AuthoringProject[]> {
    try {
      const data = await this.executeGraphQL<{
        allAuthoringProjects?: { nodes: AuthoringProject[] };
      }>(
        `query ListAuthoringProjects {
          allAuthoringProjects(orderBy: UPDATED_AT_DESC) {
            nodes {
              id
              ownerSub
              slug
              title
              scope
              headRevisionId
              defaultStyleSheetArtHash
              defaultPaletteHexes
              isShared
              sharedCardKey
              forkedFromProjectId
              isArchived
              createdAt
              updatedAt
            }
          }
        }`
      );
      return data.allAuthoringProjects?.nodes ?? [];
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      return Array.from(store.projects.values()).sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt)
      );
    }
  }

  async createProject(input: {
    title: string;
    scope: ProjectScope;
    initialCardsMap?: CardsMap;
  }): Promise<AuthoringProject> {
    const starter = createStarterCardsForScope(input.scope, input.title);
    const cardsMap = input.initialCardsMap ?? starter.cardsMap;

    try {
      const data = await this.executeGraphQL<{
        initializeAuthoringProject: {
          authoringProject: AuthoringProject & {
            headRevision?: AuthoringRevision | null;
          };
        };
      }>(
        `mutation InitializeAuthoringProject($input: InitializeAuthoringProjectInput!) {
          initializeAuthoringProject(input: $input) {
            authoringProject {
              id
              ownerSub
              slug
              title
              scope
              headRevisionId
              defaultStyleSheetArtHash
              defaultPaletteHexes
              isShared
              sharedCardKey
              forkedFromProjectId
              isArchived
              createdAt
              updatedAt
              headRevision: authoringRevisionByHeadRevisionId {
                id
                projectId
                parentRevisionId
                mergeParentRevisionId
                revisionNumber
                authorSub
                source
                summary
                cardsMap
                encounterSpec
                testsMap
                validationStatus
                validationReport
                createdAt
              }
            }
          }
        }`,
        {
          input: {
            title: input.title,
            scope: input.scope,
            initialCardsMap: cardsMap,
            encounterSpec: starter.encounterSpec ?? null,
          },
        }
      );
      const proj = data.initializeAuthoringProject.authoringProject;
      return {
        ...proj,
        headRevision: proj.headRevision ?? undefined,
        revisions: proj.headRevision ? [proj.headRevision] : [],
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const now = new Date().toISOString();
      const slugPrefix =
        input.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "") || "project";
      const projectId = randomUUID();
      const revisionId = randomUUID();
      const headRevision: AuthoringRevision = {
        id: revisionId,
        projectId,
        parentRevisionId: null,
        revisionNumber: 1,
        authorSub: this.auth.userSub,
        source: "USER_EDIT",
        summary: `Initialized ${input.scope} project`,
        cardsMap,
        encounterSpec: starter.encounterSpec ?? null,
        testsMap: {},
        validationStatus: "PENDING",
        createdAt: now,
      };
      const project: AuthoringProject = {
        id: projectId,
        ownerSub: this.auth.userSub,
        slug: `${slugPrefix}-${projectId}`,
        title: input.title,
        scope: input.scope,
        headRevisionId: revisionId,
        headRevision,
        revisions: [headRevision],
        defaultPaletteHexes: [
          "#21215c",
          "#3b3272",
          "#5e73b8",
          "#9ec4f0",
          "#f4f1de",
          "#e07a5f",
          "#81b29a",
          "#f2cc8f",
        ],
        isArchived: false,
        createdAt: now,
        updatedAt: now,
      };
      store.revisions.set(revisionId, headRevision);
      store.projects.set(projectId, project);
      return project;
    }
  }

  async getProject(projectId: string): Promise<AuthoringProject | null> {
    try {
      const data = await this.executeGraphQL<{
        authoringProjectById?:
          | (AuthoringProject & {
              revisionsConn?: { nodes: AuthoringRevision[] };
              threads?: { nodes: NonNullable<AuthoringProject["chatThread"]>[] };
            })
          | null;
      }>(
        `query GetAuthoringProject($id: UUID!) {
          authoringProjectById(id: $id) {
            id
            ownerSub
            slug
            title
            scope
            headRevisionId
            defaultStyleSheetArtHash
            defaultPaletteHexes
            isArchived
            createdAt
            updatedAt
            threads: authoringChatThreadsByProjectId(condition: {isArchived: false}, orderBy: UPDATED_AT_DESC, first: 1) {
              nodes { id generationContextJson }
            }
            headRevision: authoringRevisionByHeadRevisionId {
              id
              projectId
              parentRevisionId
              mergeParentRevisionId
              revisionNumber
              authorSub
              source
              summary
              cardsMap
              encounterSpec
              testsMap
              validationStatus
              validationReport
              createdAt
            }
            revisionsConn: authoringRevisionsByProjectId(orderBy: REVISION_NUMBER_DESC) {
              nodes {
                id
                projectId
                parentRevisionId
                mergeParentRevisionId
                revisionNumber
                authorSub
                source
                summary
                cardsMap
                encounterSpec
                testsMap
                validationStatus
                validationReport
                createdAt
              }
            }
          }
        }`,
        { id: projectId }
      );
      if (!data.authoringProjectById) return null;
      const { revisionsConn, threads, ...rest } = data.authoringProjectById;
      return {
        ...rest,
        chatThread: threads?.nodes[0],
        revisions:
          revisionsConn?.nodes ??
          (rest.headRevision ? [rest.headRevision] : []),
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const project = store.projects.get(projectId);
      if (!project) return null;
      const headRevision = store.revisions.get(project.headRevisionId);
      const revisions = Array.from(store.revisions.values())
        .filter((r) => r.projectId === projectId)
        .sort((a, b) => b.revisionNumber - a.revisionNumber);
      return {
        ...project,
        chatThread: Array.from(store.threads.values()).find(t => t.projectId === projectId),
        headRevision,
        revisions,
      };
    }
  }

  async commitProjectPatch(input: CommitProjectPatchInput): Promise<CommitProjectPatchOutput> {
    try {
      const cardsPatch =
        input.patches && input.patches.length > 0
          ? input.patches
          : input.proposedCardsMap ?? [];
      const data = await this.executeGraphQL<{
        commitProjectPatch: {
          commitProjectPatchResult?: {
            applied: boolean;
            autoMerged: boolean;
            projectId: string;
            baseRevisionId: string;
            headRevisionId: string;
            newRevisionId?: string | null;
            revisionNumber: number;
            conflictsJson?: RevisionConflictPayload["conflicts"];
          } | null;
        };
      }>(
        `mutation CommitProjectPatch($input: CommitProjectPatchInput!) {
          commitProjectPatch(input: $input) {
            commitProjectPatchResult {
              applied
              autoMerged
              projectId
              baseRevisionId
              headRevisionId
              newRevisionId
              revisionNumber
              conflictsJson
            }
          }
        }`,
        {
          input: {
            projectId: input.projectId,
            expectedBaseRevisionId: input.expectedBaseRevisionId,
            cardsPatch,
            encounterPatch: input.encounterSpec ?? null,
            testsPatch: input.testsMap ?? null,
            summary: input.summary,
            source: input.source ?? "USER_EDIT",
          },
        }
      );
      const res = data.commitProjectPatch.commitProjectPatchResult;
      if (!res) {
        throw new Error("commitProjectPatch returned empty result");
      }
      if (!res.applied || !res.newRevisionId) {
        return {
          ok: false,
          conflict: {
            kind: "REVISION_CONFLICT",
            projectId: res.projectId,
            expectedBaseRevisionId: res.baseRevisionId,
            actualHeadRevisionId: res.headRevisionId,
            conflicts: Array.isArray(res.conflictsJson) ? res.conflictsJson : [],
          },
        };
      }
      const revData = await this.executeGraphQL<{
        authoringRevisionById?: AuthoringRevision | null;
      }>(
        `query GetCommittedRevision($id: UUID!) {
          authoringRevisionById(id: $id) {
            id
            projectId
            parentRevisionId
            mergeParentRevisionId
            revisionNumber
            authorSub
            source
            summary
            cardsMap
            encounterSpec
            testsMap
            validationStatus
            validationReport
            createdAt
          }
        }`,
        { id: res.newRevisionId }
      );
      if (!revData.authoringRevisionById) {
        throw new Error(`Committed revision ${res.newRevisionId} not found`);
      }
      return { ok: true, revision: revData.authoringRevisionById };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const project = store.projects.get(input.projectId);
      if (!project) {
        throw new Error(`Project ${input.projectId} not found for current user.`);
      }
      const headRev = store.revisions.get(project.headRevisionId)!;
      const baseRev =
        store.revisions.get(input.expectedBaseRevisionId) ?? headRev;

      const proposedCardsMap: CardsMap = input.proposedCardsMap
        ? JSON.parse(JSON.stringify(input.proposedCardsMap))
        : applyCardPatchesLocally(baseRev.cardsMap, input.patches);

      let finalCardsMap = proposedCardsMap;
      let mergeParentRevisionId: string | null = null;

      if (project.headRevisionId !== input.expectedBaseRevisionId) {
        const merged = threeWayMergeCardsMap({
          projectId: project.id,
          expectedBaseRevisionId: input.expectedBaseRevisionId,
          actualHeadRevisionId: project.headRevisionId,
          baseCardsMap: baseRev.cardsMap,
          headCardsMap: headRev.cardsMap,
          proposedCardsMap,
        });
        if (!merged.ok) {
          return { ok: false, conflict: merged.conflict };
        }
        finalCardsMap = merged.mergedCardsMap;
        mergeParentRevisionId = input.expectedBaseRevisionId;
      }

      const now = new Date().toISOString();
      const newRev: AuthoringRevision = {
        id: randomUUID(),
        projectId: project.id,
        parentRevisionId: headRev.id,
        mergeParentRevisionId,
        revisionNumber: headRev.revisionNumber + 1,
        authorSub: this.auth.userSub,
        source: input.source ?? "USER_EDIT",
        summary: input.summary,
        cardsMap: sanitizePgJson(finalCardsMap),
        encounterSpec:
          input.encounterSpec !== undefined ? input.encounterSpec : headRev.encounterSpec,
        testsMap: input.testsMap ?? headRev.testsMap,
        validationStatus: "PENDING",
        createdAt: now,
      };
      store.revisions.set(newRev.id, newRev);
      project.headRevisionId = newRev.id;
      project.headRevision = newRev;
      project.updatedAt = now;
      return { ok: true, revision: newRev };
    }
  }

  async getBulkRecodeBatch(id: string): Promise<BulkRecodeBatch | null> {
    try {
      const data = await this.executeGraphQL<{ authoringBulkBatchById: BulkRecodeBatch | null }>(
        `query GetBulkRecodeBatch($id: UUID!) {
          authoringBulkBatchById(id: $id) {
            id projectId baseRevisionId appliedRevisionId status rows: rowsJson createdAt createdBySub
          }
        }`, { id }
      );
      return data.authoringBulkBatchById;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      return getLocalTenantStore(this.auth.userSub).batches.get(id) ?? null;
    }
  }

  async createBulkRecodeBatch(params: {
    projectId: string;
    baseRevisionId: string;
    rows: BulkRecodeRow[];
  }): Promise<BulkRecodeBatch> {
    try {
      const data = await this.executeGraphQL<{
        createBulkRecodeBatch: {
          authoringBulkBatch: Omit<BulkRecodeBatch, "rows"> & { rowsJson: BulkRecodeRow[] };
        };
      }>(
        `mutation CreateBulkRecodeBatch($input: CreateBulkRecodeBatchInput!) {
          createBulkRecodeBatch(input: $input) {
            authoringBulkBatch {
              id
              projectId
              baseRevisionId
              status
              rowsJson
              appliedRevisionId
              createdBySub
              createdAt
            }
          }
        }`,
        {
          input: {
            projectId: params.projectId,
            baseRevisionId: params.baseRevisionId,
            rowsJson: params.rows,
          },
        }
      );
      const raw = data.createBulkRecodeBatch.authoringBulkBatch;
      return {
        ...raw,
        rows: Array.isArray(raw.rowsJson) ? raw.rowsJson : params.rows,
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const batch: BulkRecodeBatch = {
        id: randomUUID(),
        projectId: params.projectId,
        baseRevisionId: params.baseRevisionId,
        status: "RECODING",
        rows: sanitizePgJson(params.rows),
        createdBySub: this.auth.userSub,
        createdAt: new Date().toISOString(),
      };
      store.batches.set(batch.id, batch);
      return batch;
    }
  }

  async updateBulkRecodeBatch(params: {
    batchId: string;
    status: BulkRecodeBatch["status"];
    rows: BulkRecodeRow[];
    appliedRevisionId?: string | null;
  }): Promise<BulkRecodeBatch> {
    try {
      const data = await this.executeGraphQL<{
        updateBulkRecodeBatch: {
          authoringBulkBatch: Omit<BulkRecodeBatch, "rows"> & { rowsJson: BulkRecodeRow[] };
        };
      }>(
        `mutation UpdateBulkRecodeBatch($input: UpdateBulkRecodeBatchInput!) {
          updateBulkRecodeBatch(input: $input) {
            authoringBulkBatch {
              id
              projectId
              baseRevisionId
              status
              rowsJson
              appliedRevisionId
              createdBySub
              createdAt
            }
          }
        }`,
        {
          input: {
            batchId: params.batchId,
            status: params.status,
            rowsJson: params.rows,
            appliedRevisionId: params.appliedRevisionId ?? null,
          },
        }
      );
      const raw = data.updateBulkRecodeBatch.authoringBulkBatch;
      return {
        ...raw,
        rows: Array.isArray(raw.rowsJson) ? raw.rowsJson : params.rows,
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const existing = store.batches.get(params.batchId);
      const updated: BulkRecodeBatch = {
        id: params.batchId,
        projectId: existing?.projectId ?? "",
        baseRevisionId: existing?.baseRevisionId ?? "",
        status: params.status,
        rows: sanitizePgJson(params.rows),
        appliedRevisionId: params.appliedRevisionId ?? existing?.appliedRevisionId ?? null,
        createdBySub: this.auth.userSub,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      };
      store.batches.set(updated.id, updated);
      return updated;
    }
  }

  async ensureChatThread(
    projectId: string,
    threadId?: string,
    title = "Card Design Thread"
  ): Promise<AuthoringChatThreadRecord> {
    try {
      if (threadId) {
        const byId = await this.executeGraphQL<{
          authoringChatThreadById?: AuthoringChatThreadRecord | null;
        }>(
          `query GetAuthoringChatThread($id: UUID!) {
            authoringChatThreadById(id: $id) {
              id
              projectId
              createdBySub
              title
              activeRevisionId
              activeSessionId
              generationContextJson
              createdAt
              updatedAt
            }
          }`,
          { id: threadId }
        );
        if (byId.authoringChatThreadById) {
          if (byId.authoringChatThreadById.projectId !== projectId) throw new Error("Thread belongs to a different project");
          return byId.authoringChatThreadById;
        }
      } else {
        const existing = await this.executeGraphQL<{
          allAuthoringChatThreads?: { nodes: AuthoringChatThreadRecord[] };
        }>(
          `query FindProjectChatThread($projectId: UUID!) {
            allAuthoringChatThreads(
              condition: { projectId: $projectId }
              orderBy: UPDATED_AT_DESC
              first: 1
            ) {
              nodes {
                id
                projectId
                createdBySub
                title
                activeRevisionId
                activeSessionId
                generationContextJson
                createdAt
                updatedAt
              }
            }
          }`,
          { projectId }
        );
        if (existing.allAuthoringChatThreads?.nodes?.[0]) {
          return existing.allAuthoringChatThreads.nodes[0];
        }
      }

      const created = await this.executeGraphQL<{
        createAuthoringChatThread: { authoringChatThread: AuthoringChatThreadRecord };
      }>(
        `mutation CreateAuthoringChatThread($input: CreateAuthoringChatThreadInput!) {
          createAuthoringChatThread(input: $input) {
            authoringChatThread {
              id
              projectId
              createdBySub
              title
              activeRevisionId
              activeSessionId
              generationContextJson
              createdAt
              updatedAt
            }
          }
        }`,
        {
          input: {
            authoringChatThread: {
              ...(threadId ? { id: threadId } : {}),
              projectId,
              createdBySub: this.auth.userSub,
              title,
              generationContextJson: { nextSeriesIndex: 0, badges: {} },
            },
          },
        }
      );
      return created.createAuthoringChatThread.authoringChatThread;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      if (threadId && store.threads.has(threadId)) {
        const thread = store.threads.get(threadId)!;
        if (thread.projectId !== projectId) throw new Error("Thread belongs to a different project");
        return thread;
      }
      const now = new Date().toISOString();
      const record: AuthoringChatThreadRecord = {
        id: threadId ?? randomUUID(),
        projectId,
        createdBySub: this.auth.userSub,
        title,
        generationContextJson: { nextSeriesIndex: 0, badges: {} },
        createdAt: now,
        updatedAt: now,
      };
      store.threads.set(record.id, record);
      return record;
    }
  }

  async appendArtSeries(threadId: string, entries: Omit<ArtVariationBadgeEntry, "badge">[]) {
    const items = await Promise.all(entries.map(entry => this.measureArtAsset(entry)));
    type Allocation = ReturnType<typeof allocateArtVariationBadges>;
    try {
      const data = await this.executeGraphQL<{appendArtSeries: {json: Allocation}}>(
        `mutation AppendArtSeries($thread: UUID!, $items: JSON!) {
          appendArtSeries(input: {targetThread: $thread, items: $items}) { json }
        }`,
        {thread: threadId, items}
      );
      return data.appendArtSeries.json;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const thread = getLocalTenantStore(this.auth.userSub).threads.get(threadId);
      if (!thread) throw new Error("Gallery thread not found");
      const allocation = allocateArtVariationBadges(thread.generationContextJson, items);
      thread.generationContextJson = allocation.nextContext;
      thread.updatedAt = new Date().toISOString();
      return allocation;
    }
  }

  async upsertChatMessage(message: AuthoringChatMessageRecord): Promise<void> {
    const clean = sanitizePgJson(message);
    try {
      const existing = await this.executeGraphQL<{
        authoringChatMessageById?: { id: string } | null;
      }>(
        `query CheckAuthoringChatMessage($id: UUID!) {
          authoringChatMessageById(id: $id) { id }
        }`,
        { id: clean.id }
      );
      if (existing.authoringChatMessageById) {
        await this.executeGraphQL(
          `mutation FinalizeAuthoringChatMessage($input: FinalizeAuthoringChatMessageInput!) {
            finalizeAuthoringChatMessage(input: $input) {
              authoringChatMessage { id }
            }
          }`,
          {
            input: {
              messageId: clean.id,
              partsJson: clean.partsJson,
              status: clean.status,
              producedRevisionId: clean.producedRevisionId ?? null,
              promptTokens: clean.promptTokens ?? 0,
              completionTokens: clean.completionTokens ?? 0,
            },
          }
        );
      } else {
        await this.executeGraphQL(
          `mutation AppendAuthoringChatMessage($input: AppendAuthoringChatMessageInput!) {
            appendAuthoringChatMessage(input: $input) {
              authoringChatMessage { id }
            }
          }`,
          {
            input: {
              threadId: clean.threadId,
              role: clean.role,
              partsJson: clean.partsJson,
              status: clean.status,
              modelId: clean.modelId ?? null,
              messageId: clean.id,
            },
          }
        );
      }
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const list = store.messagesByThread.get(clean.threadId) ?? [];
      const idx = list.findIndex((m) => m.id === clean.id);
      if (idx >= 0) {
        list[idx] = clean;
      } else {
        list.push(clean);
      }
      store.messagesByThread.set(clean.threadId, list);
    }
  }

  async getThreadMessages(threadId: string): Promise<AuthoringChatMessageRecord[]> {
    try {
      const data = await this.executeGraphQL<{
        allAuthoringChatMessages?: { nodes: AuthoringChatMessageRecord[] };
      }>(
        `query GetAuthoringThreadMessages($threadId: UUID!) {
          allAuthoringChatMessages(
            condition: { threadId: $threadId }
            orderBy: CREATED_AT_ASC
          ) {
            nodes {
              id
              threadId
              projectId
              authorSub
              role
              partsJson
              producedRevisionId
              modelId
              promptTokens
              completionTokens
              status
              createdAt
            }
          }
        }`,
        { threadId }
      );
      return data.allAuthoringChatMessages?.nodes ?? [];
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      return store.messagesByThread.get(threadId) ?? [];
    }
  }

  async appendStreamEvents(events: AuthoringStreamEventRecord[]): Promise<void> {
    if (events.length === 0) return;
    const clean = sanitizePgJson(events);
    try {
      for (const ev of clean) {
        await this.executeGraphQL(
          `mutation CreateAuthoringStreamEvent($input: CreateAuthoringStreamEventInput!) {
            createAuthoringStreamEvent(input: $input) {
              authoringStreamEvent { id }
            }
          }`,
          {
            input: {
              authoringStreamEvent: {
                threadId: ev.threadId,
                projectId: ev.projectId,
                messageId: ev.messageId,
                seq: ev.seq,
                chunkJson: ev.chunkJson,
              },
            },
          }
        );
      }
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      for (const ev of clean) {
        const list = store.streamEventsByThread.get(ev.threadId) ?? [];
        list.push(ev);
        store.streamEventsByThread.set(ev.threadId, list);
      }
    }
  }

  async getStreamEvents(threadId: string, afterSeq = 0): Promise<AuthoringStreamEventRecord[] | null> {
    try {
      const data = await this.executeGraphQL<{
        authoringChatThreadById: { events: { nodes: AuthoringStreamEventRecord[] } } | null;
      }>(
        `query GetAuthoringStreamEvents($threadId: UUID!, $afterSeq: Int!) {
          authoringChatThreadById(id: $threadId) {
            events: authoringStreamEventsByThreadId(filter: { seq: { greaterThan: $afterSeq } }, orderBy: ID_ASC) {
              nodes { threadId projectId messageId seq chunkJson createdAt }
            }
          }
        }`,
        { threadId, afterSeq }
      );
      return data.authoringChatThreadById?.events.nodes ?? null;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      if (!store.threads.has(threadId)) return null;
      return (store.streamEventsByThread.get(threadId) ?? []).filter(ev => ev.seq > afterSeq);
    }
  }

  private async measureArtAsset(entry: Omit<ArtVariationBadgeEntry, "badge">) {
    let {width, height} = entry;
    if (!width || !height) {
      const {getS3Object} = await import("../../lib/s3-storage");
      const {body} = await getS3Object({key: `sha256/${entry.sha256}.png`});
      ({width, height} = pngDimensions(body));
    }
    return {...entry, width, height, scale: entry.scale ?? (entry.modelUri === "pixel-canvas-editor" ? 1 : 8)};
  }

  async registerArtAsset(params: {
    projectId: string;
    entry: ArtVariationBadgeEntry;
  }): Promise<void> {
    try {
      const entry = await this.measureArtAsset(params.entry);
      await this.executeGraphQL(
        `mutation RegisterProjectArtAsset($project: UUID!, $entry: JSON!) {
          registerProjectArtAsset(input: {targetProject: $project, entry: $entry}) {
            authoringArtAsset { sha256 }
          }
        }`,
        {
          project: params.projectId,
          entry,
        }
      );
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
    }
  }

  async startAuthoringMatch(params: {
    projectId: string;
    revisionId: string;
    mode: LiveSessionMode;
    scenario?: Record<string, unknown>;
    fromSnapshotId?: string;
    compatibilityMode?: SnapshotCompatibilityMode;
  }): Promise<AuthoringLiveSession> {
    try {
      const data = await this.executeGraphQL<{
        startAuthoringMatch: {
          sessionId: string;
          gameId: string;
          playerKey: string;
          playerSecret: string;
          activeRevisionId: string;
          appliedCompatibilityTier?: SnapshotCompatibilityMode;
          behavioralDiffSummary?: string;
        };
      }>(
        `mutation StartAuthoringMatch($input: StartAuthoringMatchInput!) {
          startAuthoringMatch(input: $input) {
            sessionId
            gameId
            playerKey
            playerSecret
            activeRevisionId
            appliedCompatibilityTier
            behavioralDiffSummary
          }
        }`,
        {
          input: {
            projectId: params.projectId,
            revisionId: params.revisionId,
            mode: params.mode,
            ...(params.scenario ? { scenario: params.scenario } : {}),
            ...(params.fromSnapshotId ? { fromSnapshotId: params.fromSnapshotId } : {}),
            ...(params.compatibilityMode ? { compatibilityMode: params.compatibilityMode } : {}),
          },
        }
      );
      const res = data.startAuthoringMatch;
      return {
        id: res.sessionId ?? randomUUID(),
        projectId: params.projectId,
        originSnapshotId: params.fromSnapshotId ?? null,
        activeRevisionId: res.activeRevisionId ?? params.revisionId,
        serverGameId: res.gameId,
        playerKey: res.playerKey,
        playerSecret: res.playerSecret,
        mode: params.mode,
        controlledPlayerMask: params.mode === "HOTSEAT_STEERED" ? 3 : 1,
        status: "ACTIVE",
        compatibilityMode: res.appliedCompatibilityTier ?? params.compatibilityMode,
        behavioralDiffSummary: res.behavioralDiffSummary,
        updatedAt: new Date().toISOString(),
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const session: AuthoringLiveSession = {
        id: randomUUID(),
        projectId: params.projectId,
        originSnapshotId: params.fromSnapshotId ?? null,
        activeRevisionId: params.revisionId,
        serverGameId: `local-game-${Date.now()}`,
        playerKey: `pk-${randomUUID()}`,
        playerSecret: `ps-${randomUUID()}`,
        mode: params.mode,
        controlledPlayerMask: params.mode === "HOTSEAT_STEERED" ? 3 : 1,
        status: "ACTIVE",
        compatibilityMode: params.compatibilityMode ?? "PINNED",
        behavioralDiffSummary:
          params.compatibilityMode === "FAST_FORWARD"
            ? "Fast-forwarded deterministic Trace onto HEAD revision with 0 traceErrors."
            : params.compatibilityMode === "TRANSPLANT"
            ? "Transplanted Board State onto HEAD revision rules."
            : undefined,
        updatedAt: new Date().toISOString(),
      };
      store.sessions.set(session.id, session);
      return session;
    }
  }

  async steerAuthoringMatch(params: {
    sessionId: string;
    action:
      | "DRAW_OR_INJECT_CARD"
      | "SET_PLAYER_RESOURCES"
      | "SET_OPPONENT_MODE"
      | "ADVANCE_BOT_STEP";
    payload: Record<string, unknown>;
  }): Promise<{ ok: boolean; summary: string; turnNumber?: number }> {
    try {
      const steerInput: Record<string, unknown> = {
        sessionId: params.sessionId,
        command: params.action,
        ...params.payload,
      };
      const data = await this.executeGraphQL<{
        steerAuthoringMatch: { applied: boolean; summary: string; turnNumber?: number };
      }>(
        `mutation SteerAuthoringMatch($input: SteerAuthoringMatchInput!) {
          steerAuthoringMatch(input: $input) {
            applied
            summary
            turnNumber
          }
        }`,
        { input: steerInput }
      );
      return {
        ok: data.steerAuthoringMatch.applied,
        summary: data.steerAuthoringMatch.summary,
        turnNumber: data.steerAuthoringMatch.turnNumber,
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      return {
        ok: true,
        summary: `Executed steering action ${params.action} (${JSON.stringify(params.payload)})`,
      };
    }
  }

  async saveAuthoringSnapshot(params: {
    projectId: string;
    pinnedRevisionId: string;
    sessionId?: string;
    label: string;
    cardsManifestJson: CardsMap;
    turnNumber?: number;
  }): Promise<AuthoringGameSnapshot> {
    try {
      if (params.sessionId) {
        const data = await this.executeGraphQL<{
          saveAuthoringSnapshot: {
            snapshotId: string;
            projectId: string;
            pinnedRevisionId: string;
            label: string;
            turnNumber: number;
            activePlayerId: number;
            traceJson: Record<string, unknown>;
            gameStateJson: Record<string, unknown>;
            cardsManifestJson: CardsMap;
          };
        }>(
          `mutation SaveAuthoringSnapshot($input: SaveAuthoringSnapshotInput!) {
            saveAuthoringSnapshot(input: $input) {
              snapshotId
              projectId
              pinnedRevisionId
              label
              turnNumber
              activePlayerId
              traceJson
              gameStateJson
              cardsManifestJson
            }
          }`,
          {
            input: {
              projectId: params.projectId,
              sessionId: params.sessionId,
              label: params.label,
            },
          }
        );
        const s = data.saveAuthoringSnapshot;
        return {
          id: s.snapshotId,
          projectId: s.projectId,
          pinnedRevisionId: s.pinnedRevisionId,
          label: s.label,
          cardsManifestJson: s.cardsManifestJson,
          traceJson: s.traceJson,
          gameStateJson: s.gameStateJson,
          turnNumber: s.turnNumber,
          activePlayerId: s.activePlayerId,
          createdBySub: this.auth.userSub,
          createdAt: new Date().toISOString(),
        };
      }

      const pgSnap = await this.executeGraphQL<{
        createAuthoringGameSnapshot: { authoringGameSnapshot: AuthoringGameSnapshot };
      }>(
        `mutation CreateStaticAuthoringGameSnapshot($input: CreateAuthoringGameSnapshotInput!) {
          createAuthoringGameSnapshot(input: $input) {
            authoringGameSnapshot {
              id
              projectId
              parentSnapshotId
              pinnedRevisionId
              label
              cardsManifestJson
              traceJson
              gameStateJson
              turnNumber
              activePlayerId
              createdBySub
              createdAt
            }
          }
        }`,
        {
          input: {
            authoringGameSnapshot: {
              projectId: params.projectId,
              pinnedRevisionId: params.pinnedRevisionId,
              label: params.label,
              cardsManifestJson: sanitizePgJson(params.cardsManifestJson),
              traceJson: { version: 5, seed: 424242, actions: [] },
              gameStateJson: { turnNumber: params.turnNumber ?? 1, activePlayerId: 0 },
              turnNumber: params.turnNumber ?? 1,
              activePlayerId: 0,
              createdBySub: this.auth.userSub,
            },
          },
        }
      );
      return pgSnap.createAuthoringGameSnapshot.authoringGameSnapshot;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const snapshot: AuthoringGameSnapshot = {
        id: randomUUID(),
        projectId: params.projectId,
        pinnedRevisionId: params.pinnedRevisionId,
        label: params.label,
        cardsManifestJson: sanitizePgJson(params.cardsManifestJson),
        traceJson: { version: 5, seed: 424242, actions: [0, 1, 0] },
        gameStateJson: { turnNumber: params.turnNumber ?? 3, activePlayerId: 0 },
        turnNumber: params.turnNumber ?? 3,
        activePlayerId: 0,
        createdBySub: this.auth.userSub,
        createdAt: new Date().toISOString(),
      };
      store.snapshots.set(snapshot.id, snapshot);
      return snapshot;
    }
  }

  async listSnapshots(projectId: string): Promise<AuthoringGameSnapshot[]> {
    try {
      const data = await this.executeGraphQL<{
        allAuthoringGameSnapshots?: { nodes: AuthoringGameSnapshot[] };
      }>(
        `query ListAuthoringSnapshots($projectId: UUID!) {
          allAuthoringGameSnapshots(
            condition: { projectId: $projectId }
            orderBy: CREATED_AT_DESC
          ) {
            nodes {
              id
              projectId
              parentSnapshotId
              pinnedRevisionId
              label
              cardsManifestJson
              traceJson
              gameStateJson
              turnNumber
              activePlayerId
              createdBySub
              createdAt
            }
          }
        }`,
        { projectId }
      );
      return data.allAuthoringGameSnapshots?.nodes ?? [];
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      return Array.from(store.snapshots.values()).filter((s) => s.projectId === projectId);
    }
  }

  async recordUsageLedger(event: UsageLedgerEvent & { idempotencyKey: string }): Promise<void> {
    try {
      await this.executeGraphQL(
        `mutation CreateAuthoringUsageLedger($input: CreateAuthoringUsageLedgerInput!) {
          createAuthoringUsageLedger(input: $input) {
            authoringUsageLedger { id }
          }
        }`,
        {
          input: {
            authoringUsageLedger: {
              userSub: event.userSub,
              projectId: event.projectId ?? null,
              kind: event.kind,
              modelOrQueue: event.modelOrQueue,
              promptTokens: event.promptTokens ?? 0,
              completionTokens: event.completionTokens ?? 0,
              cachedTokens: event.cachedTokens ?? 0,
              gpuImages: event.gpuImages ?? 0,
              sandboxMs: event.sandboxMs ?? 0,
              idempotencyKey: event.idempotencyKey,
            },
          },
        }
      );
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
    }
  }

  async submitRogueTreasure(revisionId: string, cardKey: string) {
    const data = await this.executeGraphQL<{
      submitRogueTreasure: { rogueTreasureSubmission: { id: string; reviewStatus: string } };
    }>(
      `mutation SubmitRogueTreasure($input: SubmitRogueTreasureInput!) {
        submitRogueTreasure(input: $input) { rogueTreasureSubmission { id reviewStatus } }
      }`,
      { input: { pRevisionId: revisionId, pCardKey: cardKey } }
    );
    return data.submitRogueTreasure.rogueTreasureSubmission;
  }

  async setProjectSharing(params: {
    projectId: string;
    isShared: boolean;
    sharedCardKey?: string | null;
  }): Promise<AuthoringProject> {
    try {
      const data = await this.executeGraphQL<{
        setAuthoringProjectSharing: {
          authoringProject: AuthoringProject;
        };
      }>(
        `mutation SetAuthoringProjectSharing($input: SetAuthoringProjectSharingInput!) {
          setAuthoringProjectSharing(input: $input) {
            authoringProject {
              id
              ownerSub
              slug
              title
              scope
              headRevisionId
              isShared
              sharedCardKey
              forkedFromProjectId
              isArchived
              createdAt
              updatedAt
            }
          }
        }`,
        {
          input: {
            pProjectId: params.projectId,
            pIsShared: params.isShared,
            pSharedCardKey: params.sharedCardKey ?? null,
          },
        }
      );
      return data.setAuthoringProjectSharing.authoringProject;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const proj = store.projects.get(params.projectId);
      if (!proj || proj.ownerSub !== this.auth.userSub) {
        throw new Error("Only the project owner can change sharing settings");
      }
      proj.isShared = params.isShared;
      if (params.sharedCardKey) proj.sharedCardKey = params.sharedCardKey;
      proj.updatedAt = new Date().toISOString();
      return proj;
    }
  }

  async setProjectStyleConfig(params: {
    projectId: string;
    defaultStyleSheetArtHash?: string | null;
    defaultPaletteHexes?: string[];
  }): Promise<AuthoringProject> {
    try {
      const data = await this.executeGraphQL<{
        updateAuthoringProjectById: {
          authoringProject: AuthoringProject;
        };
      }>(
        `mutation SetAuthoringProjectStyleConfig($input: UpdateAuthoringProjectByIdInput!) {
          updateAuthoringProjectById(input: $input) {
            authoringProject {
              id
              ownerSub
              slug
              title
              scope
              headRevisionId
              defaultStyleSheetArtHash
              defaultPaletteHexes
              isShared
              sharedCardKey
              forkedFromProjectId
              isArchived
              createdAt
              updatedAt
            }
          }
        }`,
        {
          input: {
            id: params.projectId,
            authoringProjectPatch: {
              defaultStyleSheetArtHash: params.defaultStyleSheetArtHash ?? null,
              ...(params.defaultPaletteHexes
                ? { defaultPaletteHexes: params.defaultPaletteHexes }
                : {}),
            },
          },
        }
      );
      return data.updateAuthoringProjectById.authoringProject;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const proj = store.projects.get(params.projectId);
      if (!proj) {
        throw new Error("Project not found");
      }
      proj.defaultStyleSheetArtHash = params.defaultStyleSheetArtHash ?? undefined;
      if (params.defaultPaletteHexes) {
        proj.defaultPaletteHexes = params.defaultPaletteHexes;
      }
      proj.updatedAt = new Date().toISOString();
      return proj;
    }
  }

  async getSharedCardPreview(params: {
    projectId: string;
    cardKey?: string | null;
  }): Promise<SharedAuthoringCardPreview | null> {
    try {
      const data = await this.executeGraphQL<{
        getSharedAuthoringCard?: SharedAuthoringCardPreview | null;
      }>(
        `query GetSharedAuthoringCard($projectId: UUID!, $cardKey: String) {
          getSharedAuthoringCard(pProjectId: $projectId, pCardKey: $cardKey) {
            projectId
            projectTitle
            scope
            headRevisionId
            revisionNumber
            cardKey
            cardDesc
            cardsMap
            isShared
            canEditProject
            viewerAuthenticated
          }
        }`,
        {
          projectId: params.projectId,
          cardKey: params.cardKey ?? null,
        },
        true
      );
      const preview = data.getSharedAuthoringCard;
      if (!preview || !preview.projectId) {
        return null;
      }
      return preview;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      for (const [, store] of localStoresByTenant.entries()) {
        const proj = store.projects.get(params.projectId);
        if (!proj || proj.isArchived) continue;
        const isOwner = Boolean(this.auth.userSub && proj.ownerSub === this.auth.userSub);
        if (!proj.isShared && !isOwner) return null;
        const rev = store.revisions.get(proj.headRevisionId);
        if (!rev) return null;
        const keys = Object.keys(rev.cardsMap);
        const resolvedKey =
          (params.cardKey && rev.cardsMap[params.cardKey] ? params.cardKey : undefined) ??
          (proj.sharedCardKey && rev.cardsMap[proj.sharedCardKey] ? proj.sharedCardKey : undefined) ??
          keys[0];
        if (!resolvedKey) return null;
        return {
          projectId: proj.id,
          projectTitle: proj.title,
          scope: proj.scope,
          headRevisionId: rev.id,
          revisionNumber: rev.revisionNumber,
          cardKey: resolvedKey,
          cardDesc: rev.cardsMap[resolvedKey].cardDesc,
          cardsMap: rev.cardsMap,
          isShared: Boolean(proj.isShared),
          canEditProject: isOwner,
          viewerAuthenticated: Boolean(this.auth.userSub),
        };
      }
      return null;
    }
  }

  async forkSharedProject(params: {
    sourceProjectId: string;
    cardKey?: string | null;
    newTitle?: string | null;
  }): Promise<AuthoringProject> {
    try {
      const data = await this.executeGraphQL<{
        forkSharedAuthoringProject: {
          authoringProject: AuthoringProject & {
            headRevision?: AuthoringRevision | null;
          };
        };
      }>(
        `mutation ForkSharedAuthoringProject($input: ForkSharedAuthoringProjectInput!) {
          forkSharedAuthoringProject(input: $input) {
            authoringProject {
              id
              ownerSub
              slug
              title
              scope
              headRevisionId
              isShared
              sharedCardKey
              forkedFromProjectId
              isArchived
              createdAt
              updatedAt
              headRevision: authoringRevisionByHeadRevisionId {
                id
                projectId
                revisionNumber
                authorSub
                source
                summary
                cardsMap
                testsMap
                validationStatus
                createdAt
              }
            }
          }
        }`,
        {
          input: {
            pSourceProjectId: params.sourceProjectId,
            pCardKey: params.cardKey ?? null,
            pNewTitle: params.newTitle ?? null,
          },
        }
      );
      const proj = data.forkSharedAuthoringProject.authoringProject;
      return {
        ...proj,
        headRevision: proj.headRevision ?? undefined,
        revisions: proj.headRevision ? [proj.headRevision] : [],
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const preview = await this.getSharedCardPreview({
        projectId: params.sourceProjectId,
        cardKey: params.cardKey,
      });
      if (!preview) {
        throw new Error("Shared authoring project not found or private");
      }
      const created = await this.createProject({
        title: params.newTitle || `${preview.cardDesc.name || preview.projectTitle} (Fork)`,
        scope: preview.scope,
        initialCardsMap: preview.cardsMap,
      });
      created.forkedFromProjectId = preview.projectId;
      return created;
    }
  }

  async startSharedAuthoringMatch(params: {
    projectId?: string | null;
    cardKey: string;
  }): Promise<PlayableMatchSnapshot> {
    const data = await this.executeGraphQL<{
      startSharedAuthoringMatch: PlayableMatchSnapshot;
    }>(
      `mutation StartSharedAuthoringMatch($projectId: String, $cardKey: String!) {
        startSharedAuthoringMatch(projectId: $projectId, cardKey: $cardKey) {
          sessionId
          gameId
          playerKey
          playerSecret
          activeRevisionId
          turnNumber
          activePlayerId
          gameOver {
            localPlayerWon
            winningPlayerId
          }
          gameState {
            isLocalPlayerTurn
            turnNumber
            turnState
            entities {
              id
              cardId
              name
              description
              cardType
              entityType
              owner
              manaCost
              baseManaCost
              attack
              baseAttack
              hp
              baseHp
              maxHp
              armor
              mana
              maxMana
              playable
              taunt
              location {
                zone
                player
                index
              }
              art {
                sprite {
                  named
                }
              }
            }
          }
          actions {
            all {
              action
              actionType
              sourceId
              description
              choices {
                action
                actionType
                sourceId
                description
                targetKeyToActions {
                  action
                  target
                  friendlyBattlefieldIndex
                }
              }
              targetKeyToActions {
                action
                target
                friendlyBattlefieldIndex
              }
            }
          }
        }
      }`,
      {
        projectId: params.projectId ?? null,
        cardKey: params.cardKey,
      },
      true
    );
    return data.startSharedAuthoringMatch;
  }

  async playAuthoringMatchAction(params: {
    sessionId: string;
    playerSecret: string;
    actionIndex: number;
  }): Promise<PlayableMatchSnapshot> {
    const data = await this.executeGraphQL<{
      playAuthoringMatchAction: PlayableMatchSnapshot;
    }>(
      `mutation PlayAuthoringMatchAction($sessionId: String!, $playerSecret: String!, $actionIndex: Int!) {
        playAuthoringMatchAction(
          sessionId: $sessionId
          playerSecret: $playerSecret
          actionIndex: $actionIndex
        ) {
          sessionId
          gameId
          turnNumber
          activePlayerId
          summary
          gameOver {
            localPlayerWon
            winningPlayerId
          }
          gameState {
            isLocalPlayerTurn
            turnNumber
            turnState
            entities {
              id
              cardId
              name
              description
              cardType
              entityType
              owner
              manaCost
              baseManaCost
              attack
              baseAttack
              hp
              baseHp
              maxHp
              armor
              mana
              maxMana
              playable
              taunt
              location {
                zone
                player
                index
              }
              art {
                sprite {
                  named
                }
              }
            }
          }
          actions {
            all {
              action
              actionType
              sourceId
              description
              choices {
                action
                actionType
                sourceId
                description
                targetKeyToActions {
                  action
                  target
                  friendlyBattlefieldIndex
                }
              }
              targetKeyToActions {
                action
                target
                friendlyBattlefieldIndex
              }
            }
          }
        }
      }`,
      {
        sessionId: params.sessionId,
        playerSecret: params.playerSecret,
        actionIndex: params.actionIndex,
      },
      true
    );
    return {
      ...data.playAuthoringMatchAction,
      playerSecret: params.playerSecret,
    };
  }
}

function unescapeJsonPointer(segment: string): string {
  return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

function applyCardPatchesLocally(baseCardsMap: CardsMap, patches: Rfc6902PatchOp[]): CardsMap {
  const next: CardsMap = JSON.parse(JSON.stringify(baseCardsMap));
  for (const patch of patches) {
    const parts = patch.path.replace(/^\//, "").split("/").map(unescapeJsonPointer);
    if (parts[0] !== "cards_map" || !parts[1]) continue;
    const cardKey = parts[1];
    if (parts.length > 4) {
      const value = patch.op === "remove" ? undefined : JSON.parse(JSON.stringify(patch.value ?? null));
      let parent: unknown = next;
      for (const segment of parts.slice(1, -1)) {
        if (parent === null || typeof parent !== "object" ||
            (Array.isArray(parent) && !/^(0|[1-9][0-9]*)$/.test(segment)) ||
            !Object.prototype.hasOwnProperty.call(parent, segment)) {
          throw new Error(`Missing parent in card patch: ${patch.path}`);
        }
        parent = (parent as Record<string, unknown>)[segment];
      }
      const key = parts[parts.length - 1];
      if (Array.isArray(parent)) {
        const append = key === "-" && patch.op === "add";
        const index = append ? parent.length : Number(key);
        if (!append && !/^(0|[1-9][0-9]*)$/.test(key)) {
          throw new Error(`Invalid array index in card patch: ${patch.path}`);
        }
        if (!Number.isSafeInteger(index) || index > parent.length ||
            (index === parent.length && patch.op !== "add")) {
          throw new Error(`Invalid array index in card patch: ${patch.path}`);
        }
        if (patch.op === "remove") parent.splice(index, 1);
        else if (patch.op === "add") parent.splice(index, 0, value);
        else parent[index] = value;
      } else {
        if (!parent || typeof parent !== "object" ||
            (patch.op !== "add" && !Object.prototype.hasOwnProperty.call(parent, key))) {
          throw new Error(`Missing target in card patch: ${patch.path}`);
        }
        if (patch.op === "remove") delete (parent as Record<string, unknown>)[key];
        else Object.defineProperty(parent, key, {
          value, enumerable: true, writable: true, configurable: true,
        });
      }
    } else if (parts.length === 2) {
      if (patch.op === "remove") {
        delete next[cardKey];
      } else if (patch.value && typeof patch.value === "object") {
        next[cardKey] = JSON.parse(JSON.stringify(patch.value));
      }
    } else if (parts.length === 3 && parts[2] === "cardDesc" && next[cardKey]) {
      next[cardKey] = {
        ...next[cardKey],
        cardDesc: JSON.parse(JSON.stringify(patch.value)),
      };
    } else if (parts.length === 4 && parts[2] === "cardDesc" && next[cardKey]) {
      const field = parts[3] as keyof typeof next[typeof cardKey]["cardDesc"];
      const desc = { ...next[cardKey].cardDesc };
      if (patch.op === "remove") {
        delete desc[field];
      } else {
        (desc as Record<string, unknown>)[field] = patch.value;
      }
      next[cardKey] = { ...next[cardKey], cardDesc: desc };
    }
  }
  return next;
}
