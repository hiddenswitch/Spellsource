import { validateVfxCards, validateVfxPatches } from "./vfx-save";
import { SpanKind, TraceFlags, trace as otelTrace } from "@opentelemetry/api";
import { recordWorkshopMatchSpan, workshopMatchTraceId } from "./workshop-match-trace";
import { allocateArtVariationBadges } from "./stream-buffer";
import { pngDimensions } from "../../lib/png-dimensions";
import { randomUUID } from "crypto";
import { getPublicCatalogue } from "../public-catalogue-card";
import { getServerConfig } from "../config";
import {
  injectActiveTraceHeaders,
  isNativeFetchInstrumented,
  runWithChildSpan,
} from "../telemetry/tracing";
import type {
  ArtVariationBadgeEntry,
  AuthoringCardDesc,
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
  PlayableMatchEntity,
  PlayableMatchSnapshot,
  PlayableSpellAction,
  ProjectScope,
  RevisionConflictPayload,
  RevisionSource,
  Rfc6902PatchOp,
  RogueEncounterSpec,
  SharedAuthoringCardPreview,
  SnapshotCompatibilityMode,
  TestsMap,
} from "../../lib/authoring-types";
import { mergeCardEdits } from "../../lib/card-consistency";
import { getBuiltInCatalogueCards } from "./core/catalogue-loader";
import { applyProjectStatePatches, cardEntryPatches } from "./core/rfc6902-patch";
import type { UsageLedgerEvent } from "./quotas";

export interface AuthoringUserAuth {
  userSub: string;
  accessToken: string;
  email?: string;
}

import {revisionCards} from "../../lib/revision-cards";

function normalizeLegacyTestEntries(revision: AuthoringRevision): AuthoringRevision {
  revision = {...revision, cardsMap: revisionCards(revision.cardsMap)};
  const stray = revision.cardsMap?.tests_map;
  if (!stray || stray.cardDesc || typeof stray !== "object") return revision;
  const tests = Object.entries(stray);
  if (!tests.every(([key, item]) => item && item.testKey === key && typeof item.source === "string")) return revision;
  const cardsMap = {...revision.cardsMap};
  delete cardsMap.tests_map;
  return {...revision, cardsMap, testsMap: {...Object.fromEntries(tests), ...revision.testsMap}};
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
  isArchived?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SavedCardRecord {
  cardId: string;
  editableCardId?: string;
  ownerSub: string;
  published: boolean;
  cardDesc: AuthoringCardDesc;
  updatedAt: string;
}

export interface HydratedDeckCardEntry {
  cardId: string;
  count: number;
  cardDesc: AuthoringCardDesc;
}

export interface HydratedConstructedDeck {
  id: string;
  name: string;
  heroClass: string;
  format: string;
  ownerSub: string;
  cardIds: string[];
  cards: HydratedDeckCardEntry[];
  manaCurve: Record<string, number>;
  validationReport: {
    valid: boolean;
    errors: string[];
  };
  trashed?: boolean;
  updatedAt: string;
}

interface DeckInventory {
  id: string;
  userId?: string | null;
  name: string;
  heroClass: string;
  format: string;
  validationReport?: HydratedConstructedDeck["validationReport"] | null;
  inventory: Array<{
    cardId?: string | null;
    count: number;
    entity?: {cardId: string; name: string; description?: string; cardType?: string; rarity?: string;
      baseManaCost?: number | null; manaCost?: number | null; baseAttack?: number | null; baseHp?: number | null; heroClasses?: string[]} | null;
  }>;
}

const DECK_INVENTORY_FIELDS = `id userId name heroClass format validationReport { valid errors }
  inventory { cardId count entity { cardId name description cardType rarity baseManaCost manaCost baseAttack baseHp heroClasses } }`;

function hydrateInventory(coll: DeckInventory, ownerSub: string, catalogue: Map<string, AuthoringCardDesc>): HydratedConstructedDeck {
  const grouped = new Map<string, HydratedDeckCardEntry>();
  for (const {cardId, count: copies, entity} of coll.inventory) {
    const count = copies === 0 ? 1 : copies; // Older game servers omitted the per-row proto count.
    const id = cardId || entity?.cardId;
    if (!id || count <= 0) continue;
    const existing = grouped.get(id);
    if (existing) { existing.count += count; continue; }
    const cardDesc = catalogue.get(id) ?? {id, name: entity?.name ?? id, description: entity?.description,
      type: entity?.cardType, rarity: entity?.rarity, baseManaCost: entity?.baseManaCost ?? entity?.manaCost ?? undefined,
      baseAttack: entity?.baseAttack ?? undefined, baseHp: entity?.baseHp ?? undefined, heroClasses: entity?.heroClasses};
    grouped.set(id, {cardId: id, count, cardDesc});
  }
  const cards = [...grouped.values()];
  const cardIds = cards.flatMap(card => Array<string>(card.count).fill(card.cardId));
  return {id: coll.id, name: coll.name, heroClass: coll.heroClass, format: coll.format || "Custom", ownerSub: coll.userId || ownerSub,
    cards, cardIds, manaCurve: computeManaCurveFromEntries(cards), updatedAt: new Date().toISOString(),
    validationReport: coll.validationReport ?? {valid: cardIds.length === 30, errors: []}};
}

async function deckCatalogue() {
  try { return await getPublicCatalogue(); } catch { return getBuiltInCatalogueCards(); }
}

export interface MatchInviteRecord {
  id: string;
  fromUserId: string;
  fromName?: string;
  toUserId: string;
  toName?: string;
  friendId?: string | null;
  deckId?: string | null;
  recipientDeckId?: string | null;
  message?: string | null;
  queueId?: string | null;
  status: "PENDING" | "ACCEPTED" | "CANCELLED" | "REJECTED" | "TIMEOUT";
  expiresAt: number;
  joinUrl: string;
}

export type MatchSteerActionKind =
  | "DRAW_OR_INJECT_CARD"
  | "SET_PLAYER_RESOURCES"
  | "REMOVE_OR_DAMAGE_ENTITY"
  | "SET_OPPONENT_MODE"
  | "ADVANCE_BOT_STEP"
  | "FORCE_ACTION_INDEX";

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
  editableCards: Map<string, SavedCardRecord>;
  publishedCards: Map<string, SavedCardRecord>;
  decks: Map<string, HydratedConstructedDeck>;
  liveMatches: Map<string, PlayableMatchSnapshot>;
}

// Next builds a separate module graph for each API route. All routes served by
// this development process must see the same tenant stores.
function createLocalAuthoringStore() {
  return {
    localStoresByTenant: new Map<string, LocalTenantStore>(),
    localPublishedCatalogue: new Map<string, AuthoringCardDesc>(),
    localInvitesById: new Map<string, MatchInviteRecord>(),
    localMatchesBySessionId: new Map<string, { ownerSub: string; snapshot: PlayableMatchSnapshot; discoverPool?: string[] }>(),
  };
}
const processState = globalThis as typeof globalThis & {
  spellsourceLocalAuthoring?: ReturnType<typeof createLocalAuthoringStore>;
};
const { localStoresByTenant, localPublishedCatalogue, localInvitesById, localMatchesBySessionId } =
  processState.spellsourceLocalAuthoring ??= createLocalAuthoringStore();

export function getLocalPublishedCardsOverlay(): Record<string, AuthoringCardDesc> {
  return Object.fromEntries(localPublishedCatalogue.entries());
}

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
      editableCards: new Map(),
      publishedCards: new Map(),
      decks: new Map(),
      liveMatches: new Map(),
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
const PLAYABLE_MATCH_FIELDS = `sessionId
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
            }`;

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
    this.endpoint =
      options?.endpoint ?? `${getServerConfig().graphqlHost.replace(/\/+$/, "")}/graphql`;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private annotateActiveMatchSpan(
    sessionId: string | undefined,
    gameId?: string | number | null
  ): void {
    const span = otelTrace.getActiveSpan();
    if (!span || !sessionId) return;
    span.setAttribute("spellsource.session.id", sessionId);
    if (gameId !== undefined && gameId !== null && String(gameId) !== "") {
      span.setAttribute("spellsource.game_id", String(gameId));
    }
    try {
      const linkedTraceId = workshopMatchTraceId(sessionId);
      const spanWithAddLink = span as unknown as {
        addLink?: (link: {
          context: { traceId: string; spanId: string; traceFlags: number; isRemote: boolean };
        }) => void;
      };
      spanWithAddLink.addLink?.({
        context: {
          traceId: linkedTraceId,
          spanId: "0000000000000001",
          traceFlags: TraceFlags.SAMPLED,
          isRemote: true,
        },
      });
    } catch {
      // Non-UUID local fallback session IDs skip trace linking
    }
  }

  private canFallbackOffline(error: unknown): boolean {
    if (getServerConfig().auth.requireGraphql) {
      return false;
    }
    const msg = error instanceof Error ? error.message : String(error);
    return /ECONNREFUSED|fetch failed|ENOTFOUND|GraphQL authoring schema not available/i.test(msg);
  }

  async searchAuthoringCatalogue(catalogueKey: string, formatName: string, query: string | undefined, limit: number) {
    const {authoringCatalogueCards} = await this.executeGraphQL<{
      authoringCatalogueCards: Array<{cardId: string} & Record<string, unknown>>;
    }>(`query InspectAuthoringCatalogue($catalogueKey: String!, $formatName: String!, $query: String, $limit: Int!) {
      authoringCatalogueCards(catalogueKey: $catalogueKey, formatName: $formatName, query: $query, limit: $limit)
    }`, {catalogueKey, formatName, query, limit});
    return {catalogueKey, formatName, items: authoringCatalogueCards.map(({cardId, ...cardDesc}) => ({cardId, cardDesc, source: catalogueKey}))};
  }

  async executeGraphQL<TData>(
    query: string,
    variables?: Record<string, unknown>,
    allowAnonymous = false
  ): Promise<TData> {
    if (!allowAnonymous && !this.auth.accessToken && getServerConfig().inKubernetesCluster) {
      throw new Error("Missing Keycloak Bearer accessToken for RLS-enforced GraphQL operation.");
    }

    const opMatch = /(?:^|\s)(query|mutation|subscription)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
      query
    );
    const opKind = opMatch?.[1] ?? "query";
    const opName = opMatch?.[2] ?? "Anonymous";

    return runWithChildSpan(
      `GraphQL ${opName}`,
      {
        kind: SpanKind.CLIENT,
        attributes: {
          "graphql.operation.type": opKind,
          "graphql.operation.name": opName,
        },
      },
      async (span) => {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          ...(this.auth.accessToken ? { Authorization: `Bearer ${this.auth.accessToken}` } : {}),
        };
        if (!isNativeFetchInstrumented(this.fetchImpl)) {
          injectActiveTraceHeaders(headers);
        }

        const response = await this.fetchImpl(this.endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({
            query,
            variables: sanitizePgJson(variables ?? {}),
          }),
        });

        span.setAttribute("http.response.status_code", response.status);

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
    );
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
    const cardsMap = input.initialCardsMap ? await validateVfxCards(revisionCards(input.initialCardsMap)) : starter.cardsMap;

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
            threads: authoringChatThreadsByProjectId(condition: {isArchived: false}, orderBy: UPDATED_AT_DESC) {
              nodes {
                id
                projectId
                createdBySub
                title
                activeRevisionId
                activeSessionId
                generationContextJson
                isArchived
                createdAt
                updatedAt
              }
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
      const activeThreads = (threads?.nodes ?? []).filter((t) => !t.isArchived);
      return {
        ...rest,
        headRevision: rest.headRevision ? normalizeLegacyTestEntries(rest.headRevision) : rest.headRevision,
        threads: activeThreads,
        chatThread: activeThreads[0],
        revisions:
          (revisionsConn?.nodes ?? (rest.headRevision ? [rest.headRevision] : [])).map(normalizeLegacyTestEntries),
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
      const activeThreads = Array.from(store.threads.values())
        .filter((t) => t.projectId === projectId && !t.isArchived)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return {
        ...project,
        threads: activeThreads,
        chatThread: activeThreads[0],
        headRevision,
        revisions,
      };
    }
  }

  async restoreRevision(projectId: string, expectedBaseRevisionId: string, target: AuthoringRevision, summary: string) {
    if (target.projectId !== projectId) throw new Error("Revision belongs to another project");
    return this.commitProjectPatch({
      projectId, expectedBaseRevisionId, source: "REVERT", summary,
      patches: [
        {op: "replace", path: "/cards_map", value: target.cardsMap},
        {op: "replace", path: "/tests_map", value: target.testsMap ?? {}},
        {op: "replace", path: "/encounter_spec", value: target.encounterSpec ?? null},
      ],
    });
  }

  async commitProjectPatch(input: CommitProjectPatchInput): Promise<CommitProjectPatchOutput> {
    if (input.patches?.length) {
      const patches = await validateVfxPatches(cardEntryPatches(input.patches), async () => {
        const project = await this.getProject(input.projectId);
        const base = project?.headRevision?.id === input.expectedBaseRevisionId ? project.headRevision :
          project?.revisions?.find(revision => revision.id === input.expectedBaseRevisionId);
        if (!base) throw new Error("Expected base revision not found in project");
        return {cardsMap: base.cardsMap, encounterSpec: base.encounterSpec ?? null, testsMap: base.testsMap ?? {}};
      });
      input = { ...input, patches };
    } else if (input.proposedCardsMap) {
      input = { ...input, proposedCardsMap: await validateVfxCards(revisionCards(input.proposedCardsMap)) };
    }
    try {
      const cardsPatch = input.patches?.length ? input.patches : input.proposedCardsMap ?? [];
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
      return { ok: true, revision: normalizeLegacyTestEntries(revData.authoringRevisionById) };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const project = store.projects.get(input.projectId);
      if (!project) {
        throw new Error(`Project ${input.projectId} not found for current user.`);
      }
      const headRev = store.revisions.get(project.headRevisionId)!;
      const baseRev = store.revisions.get(input.expectedBaseRevisionId);
      if (!baseRev || baseRev.projectId !== project.id) {
        throw new Error("Expected base revision not found in project");
      }
      if (input.source === "REVERT" && baseRev.id !== headRev.id) {
        return {ok:false, conflict:{
          kind:"REVISION_CONFLICT", projectId:project.id, expectedBaseRevisionId:baseRev.id,
          actualHeadRevisionId:headRev.id, conflicts:[],
        }};
      }
      const patchedState = input.patches?.length
        ? applyProjectStatePatches(
            {
              cardsMap: headRev.cardsMap,
              encounterSpec: headRev.encounterSpec ?? null,
              testsMap: headRev.testsMap ?? {},
            },
            input.patches
          )
        : null;
      const finalCardsMap = patchedState?.cardsMap ?? (input.proposedCardsMap
        ? mergeCardEdits(baseRev.cardsMap, { ...baseRev.cardsMap, ...input.proposedCardsMap }, headRev.cardsMap)
        : headRev.cardsMap);
      const mergeParentRevisionId = headRev.id === baseRev.id ? null : baseRev.id;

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
          input.encounterSpec !== undefined
            ? input.encounterSpec
            : patchedState
            ? patchedState.encounterSpec
            : headRev.encounterSpec,
        testsMap:
          (input.testsMap ? {...headRev.testsMap, ...input.testsMap} : undefined) ??
          (patchedState ? patchedState.testsMap : headRev.testsMap),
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

  async listConversationHistory() {
    type Summary = Pick<AuthoringChatThreadRecord, "id" | "projectId" | "title" | "isArchived" | "updatedAt" | "createdAt">;
    type Row = Summary & { project: {title: string; isArchived: boolean} | null };
    type Page = {nodes: Row[]; pageInfo: {hasNextPage: boolean; endCursor: string}};
    const flatten = (rows: Row[]): Array<Summary & {projectTitle: string}> => rows.filter(row => row.project && !row.project.isArchived)
      .map(({project, ...thread}) => ({...thread, projectTitle: project!.title}));
    try {
      let cursor: string | null = null;
      const threads = new Map<string, Summary & {projectTitle: string}>();
      do {
        const data: {allAuthoringChatThreads: Page} = await this.executeGraphQL(
          `query AuthoringConversationHistory($owner: String!, $after: Cursor) {
            allAuthoringChatThreads(first: 100, after: $after, condition: {createdBySub: $owner}, orderBy: [UPDATED_AT_DESC, ID_ASC]) {
              nodes { id projectId title isArchived createdAt updatedAt project: authoringProjectByProjectId { title isArchived } }
              pageInfo { hasNextPage endCursor }
            }
          }`, {owner: this.auth.userSub, after: cursor});
        const page = data.allAuthoringChatThreads;
        for (const thread of flatten(page.nodes)) threads.set(thread.id, thread);
        cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
      } while (cursor);
      return Array.from(threads.values());
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      return flatten(Array.from(store.threads.values()).filter(t => t.createdBySub === this.auth.userSub)
        .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
        .map(({id, projectId, title, createdAt, updatedAt, isArchived}) => ({id, projectId, title, createdAt, updatedAt, isArchived,
          project: store.projects.get(projectId) ?? null})));
    }
  }

  async listChatThreads(
    projectId: string,
    includeArchived = false
  ): Promise<AuthoringChatThreadRecord[]> {
    try {
      const data = await this.executeGraphQL<{
        allAuthoringChatThreads?: { nodes: AuthoringChatThreadRecord[] };
      }>(
        `query ListAuthoringChatThreads($projectId: UUID!) {
          allAuthoringChatThreads(
            condition: { projectId: $projectId }
            orderBy: UPDATED_AT_DESC
          ) {
            nodes {
              id
              projectId
              createdBySub
              title
              activeRevisionId
              activeSessionId
              generationContextJson
              isArchived
              createdAt
              updatedAt
            }
          }
        }`,
        { projectId }
      );
      const nodes = data.allAuthoringChatThreads?.nodes ?? [];
      return includeArchived ? nodes : nodes.filter((t) => !t.isArchived);
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      return Array.from(store.threads.values())
        .filter((t) => t.projectId === projectId && (includeArchived || !t.isArchived))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
  }

  async createChatThread(params: {
    projectId: string;
    title?: string;
    activeRevisionId?: string | null;
  }): Promise<AuthoringChatThreadRecord> {
    const title = params.title?.trim() || "Card Design Thread";
    try {
      const created = await this.executeGraphQL<{
        createAuthoringChatThread: { authoringChatThread: AuthoringChatThreadRecord };
      }>(
        `mutation CreateAuthoringChatThreadExplicit($input: CreateAuthoringChatThreadInput!) {
          createAuthoringChatThread(input: $input) {
            authoringChatThread {
              id
              projectId
              createdBySub
              title
              activeRevisionId
              activeSessionId
              generationContextJson
              isArchived
              createdAt
              updatedAt
            }
          }
        }`,
        {
          input: {
            authoringChatThread: {
              projectId: params.projectId,
              createdBySub: this.auth.userSub,
              title,
              activeRevisionId: params.activeRevisionId ?? null,
              generationContextJson: { nextSeriesIndex: 0, badges: {} },
            },
          },
        }
      );
      return created.createAuthoringChatThread.authoringChatThread;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const proj = store.projects.get(params.projectId);
      if (!proj) {
        throw new Error(`Project ${params.projectId} not found`);
      }
      const now = new Date(Date.now() + store.threads.size).toISOString();
      const record: AuthoringChatThreadRecord = {
        id: randomUUID(),
        projectId: params.projectId,
        createdBySub: this.auth.userSub,
        title,
        activeRevisionId: params.activeRevisionId ?? proj.headRevisionId,
        activeSessionId: null,
        generationContextJson: { nextSeriesIndex: 0, badges: {} },
        isArchived: false,
        createdAt: now,
        updatedAt: now,
      };
      store.threads.set(record.id, record);
      return record;
    }
  }

  async updateChatThread(params: {
    threadId: string;
    title?: string;
    activeRevisionId?: string | null;
    activeSessionId?: string | null;
    generationContextJson?: GenerationContextJson;
    isArchived?: boolean;
    touchUpdatedAt?: boolean;
  }): Promise<AuthoringChatThreadRecord> {
    try {
      const patch: Record<string, unknown> = {
        updatedAt: new Date().toISOString(),
      };
      if (params.title !== undefined) patch.title = params.title.trim() || "Card Design Thread";
      if (params.activeRevisionId !== undefined) patch.activeRevisionId = params.activeRevisionId;
      if (params.activeSessionId !== undefined) patch.activeSessionId = params.activeSessionId;
      if (params.generationContextJson !== undefined) {
        patch.generationContextJson = params.generationContextJson;
      }
      if (params.isArchived !== undefined) patch.isArchived = params.isArchived;

      const data = await this.executeGraphQL<{
        updateAuthoringChatThreadById: { authoringChatThread: AuthoringChatThreadRecord };
      }>(
        `mutation UpdateAuthoringChatThread($input: UpdateAuthoringChatThreadByIdInput!) {
          updateAuthoringChatThreadById(input: $input) {
            authoringChatThread {
              id
              projectId
              createdBySub
              title
              activeRevisionId
              activeSessionId
              generationContextJson
              isArchived
              createdAt
              updatedAt
            }
          }
        }`,
        {
          input: {
            id: params.threadId,
            authoringChatThreadPatch: patch,
          },
        }
      );
      return data.updateAuthoringChatThreadById.authoringChatThread;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const thread = store.threads.get(params.threadId);
      if (!thread) {
        throw new Error(`Thread ${params.threadId} not found`);
      }
      if (params.title !== undefined) thread.title = params.title.trim() || "Card Design Thread";
      if (params.activeRevisionId !== undefined) thread.activeRevisionId = params.activeRevisionId;
      if (params.activeSessionId !== undefined) thread.activeSessionId = params.activeSessionId;
      if (params.generationContextJson !== undefined) {
        thread.generationContextJson = params.generationContextJson;
      }
      if (params.isArchived !== undefined) thread.isArchived = params.isArchived;
      if (params.touchUpdatedAt !== false) {
        const latestMs = Math.max(
          Date.now(),
          ...Array.from(store.threads.values()).map((t) => Date.parse(t.updatedAt) || 0)
        );
        thread.updatedAt = new Date(latestMs + 1).toISOString();
      }
      return { ...thread };
    }
  }

  async getChatThread(threadId: string): Promise<AuthoringChatThreadRecord | null> {
    try {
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
              isArchived
              createdAt
              updatedAt
            }
          }`,
          { id: threadId }
        );
      return byId.authoringChatThreadById ?? null;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      return getLocalTenantStore(this.auth.userSub).threads.get(threadId) ?? null;
    }
  }

  async ensureChatThread(
    projectId: string,
    threadId?: string,
    title = "Card Design Thread"
  ): Promise<AuthoringChatThreadRecord> {
    try {
      if (threadId) {
        const thread = await this.getChatThread(threadId);
        if (thread) {
          if (thread.projectId !== projectId) throw new Error("Thread belongs to a different project");
          return thread;
        }
      } else {
        const existing = await this.executeGraphQL<{
          allAuthoringChatThreads?: { nodes: AuthoringChatThreadRecord[] };
        }>(
          `query FindProjectChatThread($projectId: UUID!) {
            allAuthoringChatThreads(
              condition: { projectId: $projectId, isArchived: false }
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
                isArchived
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
              isArchived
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
      if (!threadId) {
        const existing = Array.from(store.threads.values())
          .filter((t) => t.projectId === projectId && !t.isArchived)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        if (existing) return existing;
      }
      const now = new Date().toISOString();
      const record: AuthoringChatThreadRecord = {
        id: threadId ?? randomUUID(),
        projectId,
        createdBySub: this.auth.userSub,
        title,
        isArchived: false,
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

  /** Row-level security decides. A missing conversation and a private one look the same. */
  async canReadThread(threadId: string): Promise<boolean> {
    try {
      const data = await this.executeGraphQL<{ authoringChatThreadById: { id: string } | null }>(
        `query CanReadAuthoringThread($threadId: UUID!) {
          authoringChatThreadById(id: $threadId) { id }
        }`,
        { threadId }
      );
      return data.authoringChatThreadById !== null;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      return getLocalTenantStore(this.auth.userSub).threads.has(threadId);
    }
  }

  async getStreamEvents(threadId: string, afterSeq: number, messageId: string): Promise<AuthoringStreamEventRecord[] | null> {
    try {
      const data = await this.executeGraphQL<{
        authoringChatThreadById: { events: { nodes: AuthoringStreamEventRecord[] } } | null;
      }>(
        `query GetAuthoringStreamEvents($threadId: UUID!, $afterSeq: Int!, $messageId: UUID!) {
          authoringChatThreadById(id: $threadId) {
            events: authoringStreamEventsByThreadId(filter: { seq: { greaterThan: $afterSeq }, messageId: { equalTo: $messageId } }, orderBy: ID_ASC) {
              nodes { threadId projectId messageId seq chunkJson createdAt }
            }
          }
        }`,
        { threadId, afterSeq, messageId }
      );
      return data.authoringChatThreadById?.events.nodes ?? null;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      if (!store.threads.has(threadId)) return null;
      return (store.streamEventsByThread.get(threadId) ?? []).filter(ev => ev.messageId === messageId && ev.seq > afterSeq);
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
    privateUploadName?: string;
  }): Promise<void> {
    try {
      const entry = {...await this.measureArtAsset(params.entry), privateUploadName: params.privateUploadName};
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
      const scenario = params.scenario ? { ...params.scenario } : undefined;
      if (scenario) {
        for (const seat of ["player0","player1"]) {
          const player = scenario[seat] as Record<string, unknown> | undefined;
          if (Array.isArray(player?.boardCardIds)) {
            const {boardCardIds, ...spec} = player;
            scenario[seat] = {...spec, boardMinions: spec.boardMinions ?? boardCardIds.map(cardId => ({cardId}))};
          }
        }
      }
      const callStarted = Date.now();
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
            ...(scenario ? { scenario } : {}),
            ...(params.fromSnapshotId ? { fromSnapshotId: params.fromSnapshotId } : {}),
            ...(params.compatibilityMode ? { compatibilityMode: params.compatibilityMode } : {}),
          },
        }
      );
      const res = data.startAuthoringMatch;
      this.annotateActiveMatchSpan(res.sessionId, res.gameId);
      void recordWorkshopMatchSpan(res.sessionId, "workshop.match.start", callStarted);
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
      const rev = store.revisions.get(params.revisionId);
      const originSnap = params.fromSnapshotId ? store.snapshots.get(params.fromSnapshotId) : undefined;
      const cardsMap =
        params.compatibilityMode === "PINNED" && originSnap
          ? originSnap.cardsManifestJson
          : rev?.cardsMap ?? originSnap?.cardsManifestJson ?? {};
      const session: AuthoringLiveSession = {
        id: randomUUID(),
        projectId: params.projectId,
        originSnapshotId: params.fromSnapshotId ?? null,
        activeRevisionId:
          params.compatibilityMode === "PINNED" && originSnap
            ? originSnap.pinnedRevisionId
            : params.revisionId,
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
            : "Pinned snapshot manifest active.",
        updatedAt: new Date().toISOString(),
      };
      store.sessions.set(session.id, session);
      const localSnap = buildLocalMatchSnapshot({
        sessionId: session.id,
        gameId: String(session.serverGameId),
        playerKey: session.playerKey!,
        playerSecret: session.playerSecret!,
        activeRevisionId: session.activeRevisionId,
        cardsMap,
        scenario: params.scenario,
        turnNumber: originSnap?.turnNumber ?? 1,
      });
      store.liveMatches.set(session.id, localSnap.snapshot);
      localMatchesBySessionId.set(session.id, {
        ownerSub: this.auth.userSub,
        snapshot: localSnap.snapshot,
        discoverPool: localSnap.discoverPool,
      });
      return session;
    }
  }

  async getAuthoringMatchState(params: {
    sessionId?: string;
    gameId?: string;
  }): Promise<PlayableMatchSnapshot | null> {
    try {
      const data = await this.executeGraphQL<{
        authoringMatchState?: PlayableMatchSnapshot | null;
      }>(
        `query GetAuthoringMatchState($sessionId: String, $gameId: String) {
          authoringMatchState(sessionId: $sessionId, gameId: $gameId) {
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
                }
              }
            }
          }
        }`,
        {
          sessionId: params.sessionId ?? null,
          gameId: params.gameId ?? null,
        }
      );
      return data.authoringMatchState ?? null;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      if (params.sessionId) {
        const found = localMatchesBySessionId.get(params.sessionId);
        if (found) return JSON.parse(JSON.stringify(found.snapshot));
      }
      const store = getLocalTenantStore(this.auth.userSub);
      for (const snap of store.liveMatches.values()) {
        if (!params.gameId || snap.gameId === params.gameId) {
          return JSON.parse(JSON.stringify(snap));
        }
      }
      return null;
    }
  }

  async steerAuthoringMatch(params: {
    sessionId?: string;
    gameId?: string;
    action: MatchSteerActionKind;
    payload: Record<string, unknown>;
  }): Promise<{ ok: boolean; summary: string; turnNumber?: number; state?: PlayableMatchSnapshot }> {
    try {
      const normalizedSessionId =
        params.sessionId && params.sessionId.trim() !== "" && params.sessionId.trim().toLowerCase() !== "active"
          ? params.sessionId.trim()
          : undefined;
      let resolvedGameId = params.gameId?.trim() || undefined;
      if (!normalizedSessionId && !resolvedGameId) {
        const matchCheck = await this.executeGraphQL<{ isInMatch?: string | null }>(`query { isInMatch }`);
        if (typeof matchCheck.isInMatch === "string" && matchCheck.isInMatch.length > 0) {
          resolvedGameId = matchCheck.isInMatch;
        }
      }

      const command =
        params.action === "FORCE_ACTION_INDEX" ? "SET_OPPONENT_MODE" : params.action;
      const steerInput: Record<string, unknown> = {
        ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {}),
        ...(resolvedGameId ? { gameId: resolvedGameId } : {}),
        command,
        ...(params.action === "FORCE_ACTION_INDEX"
          ? { opponentMode: "FORCE_ACTION_INDEX" }
          : {}),
        ...params.payload,
      };
      const callStarted = Date.now();
      const data = await this.executeGraphQL<{
        steerAuthoringMatch: PlayableMatchSnapshot & { applied: boolean; summary: string };
      }>(
        `mutation SteerAuthoringMatch($input: SteerAuthoringMatchInput!) {
          steerAuthoringMatch(input: $input) {
            sessionId
            gameId
            applied
            summary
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
                }
              }
            }
          }
        }`,
        { input: steerInput }
      );
      this.annotateActiveMatchSpan(
        data.steerAuthoringMatch.sessionId,
        data.steerAuthoringMatch.gameId
      );
      void recordWorkshopMatchSpan(data.steerAuthoringMatch.sessionId, "workshop.match.steer", callStarted);
      return {
        ok: data.steerAuthoringMatch.applied,
        summary: data.steerAuthoringMatch.summary,
        turnNumber: data.steerAuthoringMatch.turnNumber,
        state: data.steerAuthoringMatch,
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const entry =
        (params.sessionId ? localMatchesBySessionId.get(params.sessionId) : undefined) ??
        Array.from(localMatchesBySessionId.values()).find((m) => m.ownerSub === this.auth.userSub);
      if (entry) {
        applyLocalSteeringMutation(entry.snapshot, params.action, params.payload);
        store.liveMatches.set(entry.snapshot.sessionId, entry.snapshot);
        return {
          ok: true,
          summary: `Executed steering action ${params.action} (${JSON.stringify(params.payload)})`,
          turnNumber: entry.snapshot.turnNumber,
          state: JSON.parse(JSON.stringify(entry.snapshot)),
        };
      }
      return {
        ok: true,
        summary: `Executed steering action ${params.action} (${JSON.stringify(params.payload)})`,
      };
    }
  }

  async touchLiveMatchViaToken(params: {
    touchOperation:
      | "is_in_match"
      | "touch_entity"
      | "send_game_action"
      | "send_mulligan"
      | "send_emote"
      | "concede_game";
    entityId?: number;
    actionIndex?: number;
    repliesTo?: string;
    discardedCardIndices?: number[];
    emote?: string;
  }): Promise<{ ok: boolean; gameId?: string | null; summary: string }> {
    try {
      switch (params.touchOperation) {
        case "is_in_match": {
          const data = await this.executeGraphQL<{ isInMatch?: string | null }>(`query { isInMatch }`);
          return {
            ok: true,
            gameId: data.isInMatch ?? null,
            summary: data.isInMatch
              ? `Authenticated token is currently in live match ${data.isInMatch}`
              : "Authenticated token has no active match",
          };
        }
        case "touch_entity": {
          const entityId = params.entityId ?? 0;
          const data = await this.executeGraphQL<{ touchEntity: boolean }>(
            `mutation TouchEntity($entityId: Int!) { touchEntity(entityId: $entityId) }`,
            { entityId }
          );
          return {
            ok: Boolean(data.touchEntity),
            summary: `Touched entity #${entityId} via authenticated Bearer token`,
          };
        }
        case "send_game_action": {
          const actionIndex = params.actionIndex ?? 0;
          const repliesTo = params.repliesTo ?? "1";
          const data = await this.executeGraphQL<{ sendGameAction: boolean }>(
            `mutation SendGameAction($actionIndex: Int!, $repliesTo: String!) {
              sendGameAction(actionIndex: $actionIndex, repliesTo: $repliesTo)
            }`,
            { actionIndex, repliesTo }
          );
          return {
            ok: Boolean(data.sendGameAction),
            summary: `Sent game action #${actionIndex} (repliesTo=${repliesTo}) via authenticated Bearer token`,
          };
        }
        case "send_mulligan": {
          const discarded = params.discardedCardIndices ?? [];
          const repliesTo = params.repliesTo ?? "0";
          const data = await this.executeGraphQL<{ sendMulligan: boolean }>(
            `mutation SendMulligan($discarded: [Int!]!, $repliesTo: String!) {
              sendMulligan(discardedCardIndices: $discarded, repliesTo: $repliesTo)
            }`,
            { discarded, repliesTo }
          );
          return {
            ok: Boolean(data.sendMulligan),
            summary: `Sent mulligan (${discarded.length} discarded) via authenticated Bearer token`,
          };
        }
        case "send_emote": {
          const entityId = params.entityId ?? 0;
          const emote = params.emote ?? "GREETINGS";
          const data = await this.executeGraphQL<{ sendEmote: boolean }>(
            `mutation SendEmote($entityId: Int!, $message: EmoteType!) {
              sendEmote(entityId: $entityId, message: $message)
            }`,
            { entityId, message: emote }
          );
          return {
            ok: Boolean(data.sendEmote),
            summary: `Sent emote ${emote} on entity #${entityId} via authenticated Bearer token`,
          };
        }
        case "concede_game": {
          const data = await this.executeGraphQL<{ concedeGame: boolean }>(
            `mutation { concedeGame }`
          );
          return {
            ok: Boolean(data.concedeGame),
            summary: "Conceded active match via authenticated Bearer token",
          };
        }
      }
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const entry = Array.from(localMatchesBySessionId.values()).find(
        (m) => m.ownerSub === this.auth.userSub
      );
      if (params.touchOperation === "is_in_match") {
        return {
          ok: true,
          gameId: entry?.snapshot.gameId ?? null,
          summary: entry
            ? `Authenticated token is currently in live match ${entry.snapshot.gameId}`
            : "Authenticated token has no active match",
        };
      }
      if (params.touchOperation === "concede_game" && entry) {
        localMatchesBySessionId.delete(entry.snapshot.sessionId);
        getLocalTenantStore(this.auth.userSub).liveMatches.delete(entry.snapshot.sessionId);
      }
      return {
        ok: true,
        gameId: entry?.snapshot.gameId ?? null,
        summary: `Executed ${params.touchOperation} via authenticated Bearer token`,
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
    params = { ...params, cardsManifestJson: await validateVfxCards(revisionCards(params.cardsManifestJson)) };
    try {
      if (params.sessionId) {
        const callStarted = Date.now();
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
        this.annotateActiveMatchSpan(params.sessionId);
        void recordWorkshopMatchSpan(params.sessionId, "workshop.match.snapshot", callStarted);
        return {
          sourceSessionId: params.sessionId,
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
    try {
      const data = await this.executeGraphQL<{
        submitRogueTreasure: { rogueTreasureSubmission: { id: string; reviewStatus: string } };
      }>(
        `mutation SubmitRogueTreasure($input: SubmitRogueTreasureInput!) {
          submitRogueTreasure(input: $input) { rogueTreasureSubmission { id reviewStatus } }
        }`,
        { input: { pRevisionId: revisionId, pCardKey: cardKey } }
      );
      return data.submitRogueTreasure.rogueTreasureSubmission;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const rev = store.revisions.get(revisionId);
      const entry = rev?.cardsMap?.[cardKey];
      if (!rev || !entry) {
        throw new Error("Card unavailable for submission");
      }
      const isEquipment =
        (entry.cardDesc.type ?? "").toUpperCase() === "ENCHANTMENT" &&
        (entry.cardDesc.attributes?.EQUIPMENT === true || cardKey.startsWith("equipment_"));
      if (!isEquipment) {
        throw new Error(
          `Card '${cardKey}' must be a Rogue passive treasure (type: ENCHANTMENT, attributes.EQUIPMENT: true).`
        );
      }
      return {
        id: randomUUID(),
        reviewStatus: "PENDING_REVIEW",
      };
    }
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
    title?: string;
    isArchived?: boolean;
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
              ...(params.title !== undefined ? { title: params.title } : {}),
              ...(params.isArchived !== undefined ? { isArchived: params.isArchived } : {}),
              ...(params.defaultStyleSheetArtHash !== undefined
                ? { defaultStyleSheetArtHash: params.defaultStyleSheetArtHash }
                : {}),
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
      if (params.title !== undefined && params.title.trim()) {
        proj.title = params.title.trim();
      }
      if (params.isArchived !== undefined) {
        proj.isArchived = params.isArchived;
      }
      if (params.defaultStyleSheetArtHash !== undefined) {
        proj.defaultStyleSheetArtHash = params.defaultStyleSheetArtHash ?? undefined;
      }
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

  async startSharedSnapshotMatch(token: string): Promise<PlayableMatchSnapshot> {
    const data = await this.executeGraphQL<{ startSharedSnapshotMatch: PlayableMatchSnapshot }>(
      `mutation PlaySnapshot($token: String!) { startSharedSnapshotMatch(token: $token) { ${PLAYABLE_MATCH_FIELDS} } }`,
      { token }, true
    );
    return data.startSharedSnapshotMatch;
  }

  async startSharedAuthoringMatch(params: {
    projectId?: string | null;
    cardKey: string;
  }): Promise<PlayableMatchSnapshot> {
    try {
      const data = await this.executeGraphQL<{
        startSharedAuthoringMatch: PlayableMatchSnapshot;
      }>(
        `mutation StartSharedAuthoringMatch($projectId: String, $cardKey: String!) {
          startSharedAuthoringMatch(projectId: $projectId, cardKey: $cardKey) {
${PLAYABLE_MATCH_FIELDS}
          }
        }`,
        {
          projectId: params.projectId ?? null,
          cardKey: params.cardKey,
        },
        true
      );
      return data.startSharedAuthoringMatch;
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      if (params.projectId) {
        const preview = await this.getSharedCardPreview({
          projectId: params.projectId,
          cardKey: params.cardKey,
        });
        if (!preview) {
          throw new Error("Shared authoring project not found or private");
        }
        const sessionId = randomUUID();
        const playerSecret = randomUUID();
        const built = buildLocalMatchSnapshot({
          sessionId,
          gameId: `shared-game-${Date.now()}`,
          playerKey: `authoring-shared-${sessionId}`,
          playerSecret,
          activeRevisionId: preview.headRevisionId,
          cardsMap: preview.cardsMap,
          scenario: {
            player0: {
              mana: Math.max(1, preview.cardDesc.baseManaCost ?? 3),
              maxMana: Math.max(1, preview.cardDesc.baseManaCost ?? 3),
              handCardIds: [preview.cardKey],
            },
          },
        });
        localMatchesBySessionId.set(sessionId, {
          ownerSub: this.auth.userSub || "anonymous",
          snapshot: built.snapshot,
          discoverPool: built.discoverPool,
        });
        return JSON.parse(JSON.stringify(built.snapshot));
      }
      throw error;
    }
  }

  async playAuthoringMatchAction(params: {
    sessionId: string;
    playerSecret: string;
    actionIndex: number;
  }): Promise<PlayableMatchSnapshot> {
    try {
      const callStarted = Date.now();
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
      this.annotateActiveMatchSpan(
        data.playAuthoringMatchAction.sessionId,
        data.playAuthoringMatchAction.gameId
      );
      void recordWorkshopMatchSpan(data.playAuthoringMatchAction.sessionId, "workshop.match.action", callStarted);
      return {
        ...data.playAuthoringMatchAction,
        playerSecret: params.playerSecret,
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const entry = localMatchesBySessionId.get(params.sessionId);
      if (!entry) {
        throw new Error("Authoring match session not found");
      }
      if (params.playerSecret && entry.snapshot.playerSecret !== params.playerSecret) {
        throw new Error("Not authorized to act on authoring match session");
      }
      stepLocalMatchAction(entry, params.actionIndex);
      if (this.auth.userSub) {
        getLocalTenantStore(this.auth.userSub).liveMatches.set(params.sessionId, entry.snapshot);
      }
      return JSON.parse(JSON.stringify(entry.snapshot));
    }
  }

  // ─── Collection, Published Cards, Constructed Decks, Matchmaking & Invites ──

  async listSavedContent(): Promise<{
    projects: AuthoringProject[];
    editableCards: SavedCardRecord[];
    publishedCards: SavedCardRecord[];
    decks: HydratedConstructedDeck[];
  }> {
    const projects = await this.listProjects();
    try {
      const data = await this.executeGraphQL<{
        editableCards?: Array<{ id: string; ownerUserId: string; source: string }>;
        decks?: Array<{collection?: DeckInventory | null}>;
      }>(
        `query ListSavedPlayerContent {
          editableCards {
            id
            ownerUserId
            source
          }
          decks {
            inventoryIdsSize
            collection { ${DECK_INVENTORY_FIELDS} }
          }
        }`
      );
      const editableCards: SavedCardRecord[] = (data.editableCards ?? []).map((ec) => {
        let cardDesc: AuthoringCardDesc = { name: ec.id, type: "MINION" };
        try {
          cardDesc = JSON.parse(ec.source) as AuthoringCardDesc;
        } catch {
          // ignore non-json source
        }
        return {
          cardId: ec.id,
          editableCardId: ec.id,
          ownerSub: ec.ownerUserId,
          published: false,
          cardDesc,
          updatedAt: new Date().toISOString(),
        };
      });
      const catalogue = await deckCatalogue();
      const decks = (data.decks ?? []).flatMap(deck => deck.collection ? [hydrateInventory(deck.collection, this.auth.userSub, catalogue)] : []);
      const publishedCards: SavedCardRecord[] = [];
      try {
        const pubData = await this.executeGraphQL<{
          allCards?: {
            nodes: Array<{
              id: string;
              createdBy: string;
              cardScript: unknown;
              lastModified?: string | null;
              createdAt?: string | null;
            }>;
          };
        }>(
          `query ListPublishedAuthorCards($owner: String!) {
            allCards(
              first: 500
              condition: { createdBy: $owner, isPublished: true, isArchived: false }
              orderBy: [SUCCESSION_DESC]
            ) {
              nodes {
                id
                createdBy
                cardScript
                lastModified
                createdAt
              }
            }
          }`,
          { owner: this.auth.userSub }
        );
        const seenPublishedIds = new Set<string>();
        const projectPrefixes = projects.map((p) => `${p.ownerSub}_${p.id}_`);
        for (const node of pubData.allCards?.nodes ?? []) {
          if (!node.id || seenPublishedIds.has(node.id)) continue;
          seenPublishedIds.add(node.id);
          let cardDesc: AuthoringCardDesc = { name: node.id, type: "MINION" };
          if (node.cardScript && typeof node.cardScript === "object") {
            cardDesc = node.cardScript as AuthoringCardDesc;
          } else if (typeof node.cardScript === "string") {
            try {
              cardDesc = JSON.parse(node.cardScript) as AuthoringCardDesc;
            } catch {
              // ignore malformed cardScript
            }
          }
          let editableCardId = node.id;
          for (const prefix of projectPrefixes) {
            if (node.id.startsWith(prefix)) {
              editableCardId = node.id.slice(prefix.length);
              break;
            }
          }
          publishedCards.push({
            cardId: node.id,
            editableCardId,
            ownerSub: node.createdBy || this.auth.userSub,
            published: true,
            cardDesc,
            updatedAt: node.lastModified || node.createdAt || new Date().toISOString(),
          });
        }
      } catch {
        // Older GraphQL backends or test mocks may not expose allCards
      }
      return {
        projects,
        editableCards,
        publishedCards,
        decks,
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      return {
        projects,
        editableCards: Array.from(store.editableCards.values()),
        publishedCards: Array.from(store.publishedCards.values()),
        decks: Array.from(store.decks.values()).filter((d) => !d.trashed),
      };
    }
  }

  async publishProjectCards(params: {
    projectId: string;
    cardKeys?: string[];
    requestId?: string;
    revisionId?: string;
  }): Promise<{ publishedCards: SavedCardRecord[]; errors: Record<string, string[]>; contentVersion?: string }> {
    const project = await this.getProject(params.projectId);
    if (!project?.headRevision) throw new Error(`Project ${params.projectId} not found`);
    const revision = !params.revisionId || params.revisionId === project.headRevision.id
      ? project.headRevision : project.revisions?.find(rev => rev.id === params.revisionId);
    if (!revision) throw new Error("The selected project revision is unavailable. Reload the editor before publishing.");
    const cards = revision.cardsMap;
    const keys = [...new Set(params.cardKeys?.length ? params.cardKeys : Object.keys(cards))];
    const errors: Record<string, string[]> = {};
    for (const key of keys) {
      if (!Object.hasOwn(cards, key)) errors[key] = [`Card '${key}' does not exist in project.`];
    }
    if (!keys.length || Object.keys(errors).length) return { publishedCards: [], errors };

    let receipt: { contentVersion: string; cardIds: Record<string, string> } | undefined;
    try {
      const data = await this.executeGraphQL<{ publishAuthoringRevision: { json: NonNullable<typeof receipt> } }>(
        `mutation PublishAuthoringRevision($input: PublishAuthoringRevisionInput!) {
          publishAuthoringRevision(input: $input) { json }
        }`,
        { input: { projectId: project.id, revisionId: revision.id, cardKeys: keys,
          requestId: params.requestId ?? randomUUID() } }
      );
      receipt = data.publishAuthoringRevision.json;
      if (!receipt?.contentVersion || keys.some((key) => !receipt?.cardIds[key])) {
        throw new Error("Missing publication receipt");
      }
    } catch (error) {
      if (!this.canFallbackOffline(error) || !getLocalTenantStore(this.auth.userSub).projects.has(project.id)) {
        throw error;
      }
    }
    const now = new Date().toISOString();
    const publishedCards = (receipt ? Object.keys(receipt.cardIds) : keys).map((key) => {
      const cardId = receipt?.cardIds[key] ?? (cards[key].cardDesc.id || key);
      const record: SavedCardRecord = {
        cardId, editableCardId: key, ownerSub: project.ownerSub, published: true,
        cardDesc: { ...cards[key].cardDesc, id: cardId }, updatedAt: now,
      };
      if (!receipt) {
        const store = getLocalTenantStore(this.auth.userSub);
        store.editableCards.set(cardId, { ...record, published: false });
        store.publishedCards.set(cardId, record);
        localPublishedCatalogue.set(cardId, record.cardDesc);
      }
      return record;
    });
    return { publishedCards, errors, contentVersion: receipt?.contentVersion };
  }

  async createConstructedDeck(params: {
    name?: string;
    heroClass?: string;
    format?: string;
    cardIds?: string[];
    deckList?: string;
  }): Promise<HydratedConstructedDeck> {
    try {
      const data = await this.executeGraphQL<{
        createDeck: {
          deckId: string;
          collection?: DeckInventory | null;
        };
      }>(
        `mutation CreateAuthoringConstructedDeck($input: DecksPutInput!) {
          createDeck(input: $input) {
            deckId
            collection { ${DECK_INVENTORY_FIELDS} }
          }
        }`,
        {
          input: {
            name: params.name ?? "Custom Deck",
            heroClass: (params.heroClass ?? "BLUE").toUpperCase(),
            ...(params.format ? { format: params.format } : {}),
            ...(params.cardIds ? { cardIds: params.cardIds } : {}),
            ...(params.deckList ? { deckList: params.deckList } : {}),
          },
        }
      );
      const coll = data.createDeck.collection;
      if (!coll) throw Error("The deck inventory was unavailable.");
      return hydrateInventory(coll, this.auth.userSub, await deckCatalogue());
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const parsed = params.deckList
        ? parseCommunityDeckList(params.deckList, this.auth.userSub)
        : null;
      const name = (params.name ?? parsed?.name ?? "Custom Constructed Deck").trim();
      const heroClass = (params.heroClass ?? parsed?.heroClass ?? "BLUE").toUpperCase();
      const format = (params.format ?? parsed?.format ?? "Custom").trim() || "Custom";
      const cardIds = params.cardIds ? [...params.cardIds] : parsed?.cardIds ?? [];

      const deck = hydrateLocalConstructedDeck({
        id: randomUUID(),
        name,
        heroClass,
        format,
        ownerSub: this.auth.userSub,
        cardIds,
        extraErrors: parsed?.errors ?? [],
      });
      store.decks.set(deck.id, deck);
      return JSON.parse(JSON.stringify(deck));
    }
  }

  async updateConstructedDeck(params: {
    deckId: string;
    pushCardIds?: string[];
    pullAllCardIds?: string[];
    setName?: string;
    setHeroClass?: string;
  }): Promise<HydratedConstructedDeck> {
    try {
      const data = await this.executeGraphQL<{
        updateDeck: {
          inventoryIdsSize: number;
          collection?: DeckInventory | null;
        };
      }>(
        `mutation UpdateAuthoringConstructedDeck($input: DecksUpdateInput!) {
          updateDeck(input: $input) {
            inventoryIdsSize
            collection { ${DECK_INVENTORY_FIELDS} }
          }
        }`,
        {
          input: {
            deckId: params.deckId,
            ...(params.pushCardIds ? { pushCardIds: params.pushCardIds } : {}),
            ...(params.pullAllCardIds ? { pullAllCardIds: params.pullAllCardIds } : {}),
            ...(params.setName ? { setName: params.setName } : {}),
            ...(params.setHeroClass ? { setHeroClass: params.setHeroClass } : {}),
          },
        }
      );
      const coll = data.updateDeck.collection;
      if (!coll) throw Error("The deck inventory was unavailable.");
      return hydrateInventory(coll, this.auth.userSub, await deckCatalogue());
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const existing = store.decks.get(params.deckId);
      if (!existing || existing.trashed) {
        throw new Error(`Deck ${params.deckId} not found`);
      }
      const nextIds = [...existing.cardIds];
      for (const removeId of params.pullAllCardIds ?? []) {
        const idx = nextIds.indexOf(removeId);
        if (idx >= 0) nextIds.splice(idx, 1);
      }
      for (const addId of params.pushCardIds ?? []) {
        nextIds.push(addId);
      }
      const updated = hydrateLocalConstructedDeck({
        id: existing.id,
        name: params.setName?.trim() || existing.name,
        heroClass: (params.setHeroClass || existing.heroClass).toUpperCase(),
        format: existing.format,
        ownerSub: this.auth.userSub,
        cardIds: nextIds,
      });
      store.decks.set(updated.id, updated);
      return JSON.parse(JSON.stringify(updated));
    }
  }

  async duplicateConstructedDeck(deckId: string): Promise<HydratedConstructedDeck> {
    try {
      const data = await this.executeGraphQL<{
        duplicateDeck: {
          collection?: DeckInventory | null;
        };
      }>(
        `mutation DuplicateAuthoringDeck($deckId: String!) {
          duplicateDeck(deckId: $deckId) {
            collection { ${DECK_INVENTORY_FIELDS} }
          }
        }`,
        { deckId }
      );
      const coll = data.duplicateDeck.collection;
      if (!coll) throw Error("The deck inventory was unavailable.");
      return hydrateInventory(coll, this.auth.userSub, await deckCatalogue());
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const existing = store.decks.get(deckId);
      if (!existing || existing.trashed) {
        throw new Error(`Deck ${deckId} not found`);
      }
      const copy = hydrateLocalConstructedDeck({
        id: randomUUID(),
        name: `${existing.name} Copy`,
        heroClass: existing.heroClass,
        format: existing.format,
        ownerSub: this.auth.userSub,
        cardIds: [...existing.cardIds],
      });
      store.decks.set(copy.id, copy);
      return JSON.parse(JSON.stringify(copy));
    }
  }

  async deleteConstructedDeck(deckId: string): Promise<boolean> {
    try {
      const data = await this.executeGraphQL<{ deleteDeck: boolean }>(
        `mutation DeleteAuthoringDeck($deckId: String!) {
          deleteDeck(deckId: $deckId)
        }`,
        { deckId }
      );
      return Boolean(data.deleteDeck);
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const existing = store.decks.get(deckId);
      if (!existing) throw new Error(`Deck ${deckId} not found`);
      existing.trashed = true;
      return true;
    }
  }

  async listMatchmakingQueues(): Promise<
    Array<{ queueId: string; name: string; description: string; botDeckChoices: string[] }>
  > {
    try {
      const data = await this.executeGraphQL<{
        matchmakingQueues: Array<{
          queueId: string;
          name: string;
          description: string;
          requires?: { deckIdChoices?: string[] } | null;
        }>;
      }>(
        `query ListMatchmakingQueues {
          matchmakingQueues {
            queueId
            name
            description
            requires { deckIdChoices }
          }
        }`
      );
      return (data.matchmakingQueues ?? []).map((q) => ({
        queueId: q.queueId,
        name: q.name,
        description: q.description,
        botDeckChoices: q.requires?.deckIdChoices ?? [],
      }));
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      return [
        {
          queueId: "BOT_CONSTRUCTED",
          name: "Practice vs AI",
          description: "Play a constructed 30-card deck against GameStateValueBehaviour AI.",
          botDeckChoices: ["bot_classic_red", "bot_classic_blue"],
        },
        {
          queueId: "QUICK_PLAY",
          name: "Quick Play PvP",
          description: "Matchmake with live players using custom and standard cards.",
          botDeckChoices: [],
        },
      ];
    }
  }

  async startConstructedBotMatch(params: {
    deckId: string;
    queueId?: string;
    botDeckId?: string;
  }): Promise<{
    enqueued: boolean;
    queueId: string;
    deckId: string;
    botDeckId?: string;
    session?: AuthoringLiveSession;
  }> {
    const queues = await this.listMatchmakingQueues();
    const chosenQueue =
      params.queueId ??
      queues.find((q) => /bot|practice|ai/i.test(`${q.queueId} ${q.name}`))?.queueId ??
      queues[0]?.queueId ??
      "BOT_CONSTRUCTED";
    try {
      const data = await this.executeGraphQL<{ enqueueMatchmaking: boolean }>(
        `mutation EnqueueConstructedBotMatch($input: MatchmakingEnqueueInput!) {
          enqueueMatchmaking(input: $input)
        }`,
        {
          input: {
            deckId: params.deckId,
            queueId: chosenQueue,
            ...(params.botDeckId ? { botDeckId: params.botDeckId } : {}),
          },
        }
      );
      return {
        enqueued: Boolean(data.enqueueMatchmaking),
        queueId: chosenQueue,
        deckId: params.deckId,
        botDeckId: params.botDeckId,
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const deck = store.decks.get(params.deckId);
      if (!deck || deck.trashed) {
        throw new Error(`Constructed deck ${params.deckId} not found`);
      }
      if (!deck.validationReport.valid) {
        throw new Error(`Constructed deck is invalid: ${deck.validationReport.errors.join("; ")}`);
      }
      const session: AuthoringLiveSession = {
        id: randomUUID(),
        projectId: deck.id,
        activeRevisionId: "constructed",
        serverGameId: `bot-match-${Date.now()}`,
        playerKey: `pk-${randomUUID()}`,
        playerSecret: `ps-${randomUUID()}`,
        mode: "BOT",
        controlledPlayerMask: 1,
        status: "ACTIVE",
        updatedAt: new Date().toISOString(),
      };
      store.sessions.set(session.id, session);
      return {
        enqueued: true,
        queueId: chosenQueue,
        deckId: params.deckId,
        botDeckId: params.botDeckId ?? "bot_classic_red",
        session,
      };
    }
  }

  async sendMatchInvite(params: {
    deckId?: string;
    friend?: boolean;
    toUserId?: string;
    toUserNameWithToken?: string;
    message?: string;
    queueId?: string;
    baseOrigin?: string;
  }): Promise<MatchInviteRecord> {
    const origin = (params.baseOrigin ?? "https://spellsource.com").replace(/\/+$/, "");
    try {
      const data = await this.executeGraphQL<{
        sendInvite: {
          invite?: {
            id: string;
            fromUserId: string;
            fromName?: string;
            toUserId: string;
            toName?: string;
            friendId?: string | null;
            message?: string | null;
            queueId?: string | null;
            status: MatchInviteRecord["status"];
            expiresAt?: number | string | null;
          } | null;
        };
      }>(
        `mutation SendConstructedMatchInvite($input: InvitePostInput!) {
          sendInvite(input: $input) {
            invite {
              id
              fromUserId
              fromName
              toUserId
              toName
              friendId
              message
              queueId
              status
              expiresAt
            }
          }
        }`,
        {
          input: {
            ...(params.deckId ? { deckId: params.deckId } : {}),
            friend: Boolean(params.friend),
            ...(params.toUserId ? { toUserId: params.toUserId } : {}),
            ...(params.toUserNameWithToken ? { toUserNameWithToken: params.toUserNameWithToken } : {}),
            ...(params.message ? { message: params.message } : {}),
            ...(params.queueId ? { queueId: params.queueId } : {}),
          },
        }
      );
      const inv = data.sendInvite.invite;
      if (!inv) throw new Error("sendInvite returned no invitation");
      return {
        id: inv.id,
        fromUserId: inv.fromUserId,
        fromName: inv.fromName,
        toUserId: inv.toUserId ?? "",
        toName: inv.toName,
        friendId: inv.friendId ?? null,
        deckId: params.deckId ?? null,
        message: inv.message ?? null,
        queueId: inv.queueId ?? `invite-${inv.id}`,
        status: inv.status,
        expiresAt: Number(inv.expiresAt ?? Date.now() + 60 * 60_000),
        joinUrl: `${origin}/game?room=${inv.id}`,
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const store = getLocalTenantStore(this.auth.userSub);
      const isFriend = Boolean(params.friend);
      if (!isFriend) {
        if (!params.deckId) {
          throw new Error("A valid constructed deckId is required for a PvP match invitation.");
        }
        const deck = store.decks.get(params.deckId);
        if (!deck || deck.trashed) {
          throw new Error(`Constructed deck ${params.deckId} not found`);
        }
        if (!deck.validationReport.valid) {
          throw new Error(`Constructed deck is invalid: ${deck.validationReport.errors.join("; ")}`);
        }
      }
      if (params.toUserId && params.toUserId === this.auth.userSub) {
        throw new Error("Choose another player");
      }
      const id = randomUUID();
      const record: MatchInviteRecord = {
        id,
        fromUserId: this.auth.userSub,
        fromName: this.auth.email ?? this.auth.userSub,
        toUserId: params.toUserId ?? "",
        friendId: isFriend ? params.toUserId ?? null : null,
        deckId: isFriend ? null : params.deckId ?? null,
        message: params.message ?? null,
        queueId: isFriend ? null : `invite-${id}`,
        status: "PENDING",
        expiresAt: Date.now() + (isFriend ? 7 * 24 * 3600_000 : 60 * 60_000),
        joinUrl: `${origin}/game?room=${id}`,
      };
      localInvitesById.set(id, record);
      return { ...record };
    }
  }

  async inspectMatchInvite(inviteId: string): Promise<MatchInviteRecord | null> {
    try {
      const data = await this.executeGraphQL<{
        invite?: {
          invite?: {
            id: string;
            fromUserId: string;
            fromName?: string;
            toUserId: string;
            toName?: string;
            friendId?: string | null;
            message?: string | null;
            queueId?: string | null;
            status: MatchInviteRecord["status"];
            expiresAt?: number | string | null;
          } | null;
        } | null;
      }>(
        `query InspectMatchInvite($id: String!) {
          invite(id: $id) {
            invite {
              id
              fromUserId
              fromName
              toUserId
              toName
              friendId
              message
              queueId
              status
              expiresAt
            }
          }
        }`,
        { id: inviteId }
      );
      const inv = data.invite?.invite;
      if (!inv) return null;
      return {
        id: inv.id,
        fromUserId: inv.fromUserId,
        fromName: inv.fromName,
        toUserId: inv.toUserId ?? "",
        toName: inv.toName,
        friendId: inv.friendId ?? null,
        message: inv.message ?? null,
        queueId: inv.queueId ?? `invite-${inv.id}`,
        status: inv.status,
        expiresAt: Number(inv.expiresAt ?? Date.now() + 60 * 60_000),
        joinUrl: `https://spellsource.com/game?room=${inv.id}`,
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const found = localInvitesById.get(inviteId);
      if (!found) return null;
      if (found.status === "PENDING" && found.expiresAt <= Date.now()) {
        found.status = "TIMEOUT";
      }
      return { ...found };
    }
  }

  async acceptMatchInvite(params: {
    inviteId: string;
    deckId?: string;
    queueId?: string;
  }): Promise<MatchInviteRecord> {
    try {
      const data = await this.executeGraphQL<{
        acceptInvite: {
          invite?: {
            id: string;
            fromUserId: string;
            fromName?: string;
            toUserId: string;
            toName?: string;
            friendId?: string | null;
            message?: string | null;
            queueId?: string | null;
            status: MatchInviteRecord["status"];
            expiresAt?: number | string | null;
          } | null;
        };
      }>(
        `mutation AcceptConstructedMatchInvite($input: AcceptInviteInput!) {
          acceptInvite(input: $input) {
            invite {
              id
              fromUserId
              fromName
              toUserId
              toName
              friendId
              message
              queueId
              status
              expiresAt
            }
          }
        }`,
        {
          input: {
            inviteId: params.inviteId,
            ...(params.deckId ? { deckId: params.deckId } : {}),
            ...(params.queueId ? { queueId: params.queueId } : {}),
          },
        }
      );
      const inv = data.acceptInvite.invite;
      if (!inv) throw new Error("acceptInvite returned empty invite");
      return {
        id: inv.id,
        fromUserId: inv.fromUserId,
        fromName: inv.fromName,
        toUserId: inv.toUserId ?? this.auth.userSub,
        toName: inv.toName,
        friendId: inv.friendId ?? null,
        recipientDeckId: params.deckId ?? null,
        message: inv.message ?? null,
        queueId: inv.queueId ?? `invite-${inv.id}`,
        status: inv.status,
        expiresAt: Number(inv.expiresAt ?? Date.now() + 60 * 60_000),
        joinUrl: `https://spellsource.com/game?room=${inv.id}`,
      };
    } catch (error) {
      if (!this.canFallbackOffline(error)) throw error;
      const current = localInvitesById.get(params.inviteId);
      if (!current) {
        throw new Error("Invitation unavailable");
      }
      if (current.fromUserId === this.auth.userSub) {
        throw new Error("Invitation unavailable: sender cannot accept their own invite");
      }
      if (current.toUserId && current.toUserId !== this.auth.userSub) {
        throw new Error("Invitation unavailable");
      }
      if (current.status !== "PENDING" || current.expiresAt <= Date.now()) {
        throw new Error("Invitation is no longer pending");
      }
      if (!current.friendId) {
        if (!params.deckId) {
          throw new Error("Recipient must select a valid constructed deckId to accept invite");
        }
        const store = getLocalTenantStore(this.auth.userSub);
        const deck = store.decks.get(params.deckId);
        if (!deck || deck.trashed || !deck.validationReport.valid) {
          throw new Error("Recipient deck is unavailable or invalid");
        }
        current.recipientDeckId = params.deckId;
      }
      current.status = "ACCEPTED";
      current.toUserId = this.auth.userSub;
      current.toName = this.auth.email ?? this.auth.userSub;
      return { ...current };
    }
  }

  async deleteOrRewindMessages(
    threadId: string,
    messageId: string,
    rewind: boolean
  ): Promise<string[]> {
    const data = await this.executeGraphQL<{
      deleteOrRewindAuthoringMessages?: { uuids?: string[] | null } | null;
    }>(
      `mutation DeleteOrRewindAuthoringMessages($input: DeleteOrRewindAuthoringMessagesInput!) {
        deleteOrRewindAuthoringMessages(input: $input) {
          uuids
        }
      }`,
      {
        input: {
          pThreadId: threadId,
          pMessageId: messageId,
          pRewind: rewind,
        },
      }
    );
    return data.deleteOrRewindAuthoringMessages?.uuids ?? [];
  }

  async lookupCollaborator(query: string): Promise<{
    userSub: string;
    username: string;
    displayName: string;
  } | null> {
    const cleaned = query.trim();
    if (!cleaned) return null;
    const data = await this.executeGraphQL<{
      lookupAuthoringCollaborator?: {
        results?: Array<{
          userSub?: string | null;
          username?: string | null;
          displayName?: string | null;
        }> | null;
      } | null;
    }>(
      `mutation LookupAuthoringCollaborator($input: LookupAuthoringCollaboratorInput!) {
        lookupAuthoringCollaborator(input: $input) {
          results {
            userSub
            username
            displayName
          }
        }
      }`,
      { input: { pQuery: cleaned } }
    );
    const first = data.lookupAuthoringCollaborator?.results?.[0];
    if (!first?.userSub) return null;
    return {
      userSub: first.userSub,
      username: first.username || first.userSub,
      displayName: first.displayName || first.username || first.userSub,
    };
  }

  async getThreadSharingMeta(threadId: string): Promise<{
    threadId: string;
    projectId: string;
    ownerSub: string;
    title: string;
    participants: Array<{
      userSub: string;
      username: string;
      displayName: string;
      role: string;
    }>;
  } | null> {
    try {
      const data = await this.executeGraphQL<{
        getAuthoringThreadParticipants?: {
          threadId: string;
          projectId: string;
          ownerSub: string;
          title: string;
          participants?: Array<{
            userSub: string;
            username: string;
            displayName: string;
            role: string;
          }>;
        } | null;
      }>(
        `query GetAuthoringThreadParticipants($threadId: UUID!) {
          getAuthoringThreadParticipants(pThreadId: $threadId)
        }`,
        { threadId }
      );
      if (data.getAuthoringThreadParticipants?.threadId) {
        return {
          ...data.getAuthoringThreadParticipants,
          participants: data.getAuthoringThreadParticipants.participants ?? [],
        };
      }
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/GraphQL authoring schema not available|Cannot query field/i.test(msg)) {
        throw err;
      }
      const fallback = await this.executeGraphQL<{
        authoringChatThreadById?: {
          id: string;
          projectId: string;
          title: string;
          authoringProjectByProjectId?: { id: string; ownerSub: string } | null;
        } | null;
      }>(
        `query GetAuthoringThreadOwnerFallback($threadId: UUID!) {
          authoringChatThreadById(id: $threadId) {
            id
            projectId
            title
            authoringProjectByProjectId {
              id
              ownerSub
            }
          }
        }`,
        { threadId }
      );
      const t = fallback.authoringChatThreadById;
      if (!t?.authoringProjectByProjectId?.ownerSub) return null;
      const ownerSub = t.authoringProjectByProjectId.ownerSub;
      return {
        threadId: t.id,
        projectId: t.projectId,
        ownerSub,
        title: t.title,
        participants: [
          {
            userSub: ownerSub,
            username: ownerSub,
            displayName: `Designer ${ownerSub.slice(0, 6)}`,
            role: "OWNER",
          },
        ],
      };
    }
  }

  async listPgShareLinks(filter?: {
    threadId?: string | null;
    projectId?: string | null;
  }): Promise<
    Array<{
      id: string;
      token: string;
      scope: string;
      projectId: string;
      threadId?: string | null;
      artifactKey?: string | null;
      artifactKind?: string | null;
      title?: string | null;
      role: string;
      requiresAuth: boolean;
      createdBySub: string;
      createdAt: string;
      expiresAt?: string | null;
      revokedAt?: string | null;
    }>
  > {
    const condition: Record<string, unknown> = {};
    if (filter?.threadId) condition.threadId = filter.threadId;
    if (filter?.projectId) condition.projectId = filter.projectId;
    const runQuery = (includeTitle: boolean) =>
      this.executeGraphQL<{
        allAuthoringShareLinks?: {
          nodes: Array<{
            id: string;
            token: string;
            scope: string;
            projectId: string;
            threadId?: string | null;
            artifactKey?: string | null;
            artifactKind?: string | null;
            title?: string | null;
            role: string;
            requiresAuth: boolean;
            createdBySub: string;
            createdAt: string;
            expiresAt?: string | null;
            revokedAt?: string | null;
          }>;
        };
      }>(
        `query ListAuthoringShareLinks($condition: AuthoringShareLinkCondition) {
          allAuthoringShareLinks(condition: $condition, orderBy: CREATED_AT_DESC) {
            nodes {
              id
              token
              scope
              projectId
              threadId
              artifactKey
              artifactKind
              ${includeTitle ? "title" : ""}
              role
              requiresAuth
              createdBySub
              createdAt
              expiresAt
              revokedAt
            }
          }
        }`,
        { condition }
      );
    try {
      const data = await runQuery(true);
      return data.allAuthoringShareLinks?.nodes ?? [];
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/Cannot query field "title"|GraphQL authoring schema not available/i.test(msg)) {
        const data = await runQuery(false);
        return data.allAuthoringShareLinks?.nodes ?? [];
      }
      throw err;
    }
  }

  async createPgShareLink(input: {
    id: string;
    token: string;
    scope: string;
    projectId: string;
    threadId?: string | null;
    artifactKey?: string | null;
    artifactKind?: string | null;
    title: string;
    role: string;
    requiresAuth: boolean;
    createdBySub: string;
    expiresAt?: string | null;
  }): Promise<{ id: string; createdAt: string }> {
    const runCreate = (includeTitle: boolean) =>
      this.executeGraphQL<{
        createAuthoringShareLink?: {
          authoringShareLink?: { id: string; createdAt: string } | null;
        } | null;
      }>(
        `mutation CreateAuthoringShareLink($input: CreateAuthoringShareLinkInput!) {
          createAuthoringShareLink(input: $input) {
            authoringShareLink {
              id
              createdAt
            }
          }
        }`,
        {
          input: {
            authoringShareLink: {
              id: input.id,
              token: input.token,
              scope: input.scope,
              projectId: input.projectId,
              threadId: input.threadId ?? null,
              artifactKey: input.artifactKey ?? null,
              artifactKind: input.artifactKind ?? null,
              ...(includeTitle ? { title: input.title } : {}),
              role: input.role,
              requiresAuth: input.requiresAuth,
              createdBySub: input.createdBySub,
              expiresAt: input.expiresAt ?? null,
            },
          },
        }
      );
    try {
      const data = await runCreate(true);
      const row = data.createAuthoringShareLink?.authoringShareLink;
      return { id: row?.id ?? input.id, createdAt: row?.createdAt ?? new Date().toISOString() };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/Field "title" is not defined|Unknown field "title"/i.test(msg)) {
        const data = await runCreate(false);
        const row = data.createAuthoringShareLink?.authoringShareLink;
        return { id: row?.id ?? input.id, createdAt: row?.createdAt ?? new Date().toISOString() };
      }
      throw err;
    }
  }

  async updatePgShareLink(
    id: string,
    patch: {
      title?: string;
      role?: string;
      requiresAuth?: boolean;
      revokedAt?: string | null;
    }
  ): Promise<boolean> {
    const runUpdate = (includeTitle: boolean) => {
      const cleanPatch: Record<string, unknown> = {};
      if (patch.role !== undefined) cleanPatch.role = patch.role;
      if (patch.requiresAuth !== undefined) cleanPatch.requiresAuth = patch.requiresAuth;
      if (patch.revokedAt !== undefined) cleanPatch.revokedAt = patch.revokedAt;
      if (includeTitle && patch.title !== undefined) cleanPatch.title = patch.title;
      return this.executeGraphQL<{
        updateAuthoringShareLinkById?: { authoringShareLink?: { id: string } | null } | null;
      }>(
        `mutation UpdateAuthoringShareLinkById($input: UpdateAuthoringShareLinkByIdInput!) {
          updateAuthoringShareLinkById(input: $input) {
            authoringShareLink { id }
          }
        }`,
        { input: { id, authoringShareLinkPatch: cleanPatch } }
      );
    };
    try {
      const data = await runUpdate(true);
      return Boolean(data.updateAuthoringShareLinkById?.authoringShareLink?.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/Field "title" is not defined|Unknown field "title"/i.test(msg)) {
        const data = await runUpdate(false);
        return Boolean(data.updateAuthoringShareLinkById?.authoringShareLink?.id);
      }
      throw err;
    }
  }

  async upsertPgThreadMember(params: {
    threadId: string;
    projectId: string;
    userSub: string;
    projectOwnerSub: string;
    role: "EDITOR" | "VIEWER";
    invitedBySub: string;
  }): Promise<void> {
    try {
      await this.executeGraphQL(
        `mutation CreateAuthoringThreadMember($input: CreateAuthoringThreadMemberInput!) {
          createAuthoringThreadMember(input: $input) {
            authoringThreadMember { threadId userSub role }
          }
        }`,
        {
          input: {
            authoringThreadMember: {
              threadId: params.threadId,
              projectId: params.projectId,
              userSub: params.userSub,
              projectOwnerSub: params.projectOwnerSub,
              role: params.role,
              invitedBySub: params.invitedBySub,
            },
          },
        }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/duplicate key|unique|already exists/i.test(msg)) throw err;
      await this.executeGraphQL(
        `mutation UpdateAuthoringThreadMember($input: UpdateAuthoringThreadMemberByThreadIdAndUserSubInput!) {
          updateAuthoringThreadMemberByThreadIdAndUserSub(input: $input) {
            authoringThreadMember { threadId userSub role }
          }
        }`,
        {
          input: {
            threadId: params.threadId,
            userSub: params.userSub,
            authoringThreadMemberPatch: { role: params.role },
          },
        }
      );
    }
  }

  async deletePgThreadMember(threadId: string, userSub: string): Promise<void> {
    try {
      await this.executeGraphQL(
        `mutation DeleteAuthoringThreadMember($input: DeleteAuthoringThreadMemberByThreadIdAndUserSubInput!) {
          deleteAuthoringThreadMemberByThreadIdAndUserSub(input: $input) {
            deletedAuthoringThreadMemberId
          }
        }`,
        { input: { threadId, userSub } }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/No values were deleted|not found/i.test(msg)) return;
      throw err;
    }
  }

  async listPgSharedWithMeThreads(): Promise<
    Array<{
      threadId: string;
      projectId: string;
      role: "EDITOR" | "VIEWER";
      projectOwnerSub: string;
      title: string;
    }>
  > {
    if (!this.auth.userSub) return [];
    const data = await this.executeGraphQL<{
      allAuthoringThreadMembers?: {
        nodes: Array<{
          threadId: string;
          projectId: string;
          role: string;
          projectOwnerSub: string;
          authoringChatThreadByThreadId?: { id: string; title: string } | null;
        }>;
      };
    }>(
      `query ListMyAuthoringThreadMemberships($userSub: String!) {
        allAuthoringThreadMembers(condition: { userSub: $userSub }, orderBy: CREATED_AT_DESC) {
          nodes {
            threadId
            projectId
            role
            projectOwnerSub
            authoringChatThreadByThreadId {
              id
              title
            }
          }
        }
      }`,
      { userSub: this.auth.userSub }
    );
    return (data.allAuthoringThreadMembers?.nodes ?? []).map((n) => ({
      threadId: n.threadId,
      projectId: n.projectId,
      role: n.role === "EDITOR" ? "EDITOR" : "VIEWER",
      projectOwnerSub: n.projectOwnerSub,
      title: n.authoringChatThreadByThreadId?.title || "Shared Conversation",
    }));
  }

  async resolvePgSharedBundle(
    token: string,
    threadId?: string | null
  ): Promise<{
    link: {
      id: string;
      token: string;
      scope: string;
      projectId: string;
      threadId?: string | null;
      artifactKey?: string | null;
      artifactKind?: string | null;
      title: string;
      role: string;
      requiresAuth: boolean;
      createdBySub: string;
      createdAt: string;
      expiresAt?: string | null;
    };
    participants: Array<{
      userSub: string;
      username: string;
      displayName: string;
      role: string;
    }>;
    requiresSignIn: boolean;
    project?: Record<string, unknown> | null;
    thread?: Record<string, unknown> | null;
    messages?: AuthoringChatMessageRecord[];
  } | null> {
    const cleanToken = token.trim();
    if (!cleanToken) return null;
    try {
      const data = await this.executeGraphQL<{
        getSharedAuthoringBundle?: {
          link: {
            id: string;
            token: string;
            scope: string;
            projectId: string;
            threadId?: string | null;
            artifactKey?: string | null;
            artifactKind?: string | null;
            title: string;
            role: string;
            requiresAuth: boolean;
            createdBySub: string;
            createdAt: string;
            expiresAt?: string | null;
          };
          participants?: Array<{
            userSub: string;
            username: string;
            displayName: string;
            role: string;
          }>;
          requiresSignIn?: boolean;
          project?: Record<string, unknown> | null;
          thread?: Record<string, unknown> | null;
          messages?: AuthoringChatMessageRecord[];
        } | null;
      }>(
        `query GetSharedAuthoringBundle($token: String!, $threadId: UUID) {
          getSharedAuthoringBundle(pToken: $token, pThreadId: $threadId)
        }`,
        { token: cleanToken, threadId: threadId || null },
        true
      );
      if (!data.getSharedAuthoringBundle?.link) return null;
      return {
        link: data.getSharedAuthoringBundle.link,
        participants: data.getSharedAuthoringBundle.participants ?? [],
        requiresSignIn: Boolean(data.getSharedAuthoringBundle.requiresSignIn),
        project: data.getSharedAuthoringBundle.project ?? null,
        thread: data.getSharedAuthoringBundle.thread ?? null,
        messages: data.getSharedAuthoringBundle.messages ?? [],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/Cannot query field "getSharedAuthoringBundle"|GraphQL authoring schema not available/i.test(msg)) {
        throw err;
      }
      // Rolling-upgrade fallback to V54 resolve_authoring_share_link RPC
      const v54 = await this.executeGraphQL<{
        resolveAuthoringShareLink?: {
          results?: Array<{
            id: string;
            scope: string;
            projectId: string;
            threadId?: string | null;
            artifactKey?: string | null;
            artifactKind?: string | null;
            role: string;
            requiresAuth: boolean;
            createdBySub: string;
            expiresAt?: string | null;
          }> | null;
        } | null;
      }>(
        `mutation ResolveAuthoringShareLinkV54($input: ResolveAuthoringShareLinkInput!) {
          resolveAuthoringShareLink(input: $input) {
            results {
              id
              scope
              projectId
              threadId
              artifactKey
              artifactKind
              role
              requiresAuth
              createdBySub
              expiresAt
            }
          }
        }`,
        { input: { pToken: cleanToken } },
        true
      );
      const row = v54.resolveAuthoringShareLink?.results?.[0];
      if (!row) return null;
      return {
        link: {
          id: row.id,
          token: cleanToken,
          scope: row.scope,
          projectId: row.projectId,
          threadId: row.threadId ?? null,
          artifactKey: row.artifactKey ?? null,
          artifactKind: row.artifactKind ?? null,
          title: row.artifactKey || "Shared Conversation",
          role: row.role,
          requiresAuth: row.requiresAuth,
          createdBySub: row.createdBySub,
          createdAt: new Date().toISOString(),
          expiresAt: row.expiresAt ?? null,
        },
        participants: [
          {
            userSub: row.createdBySub,
            username: row.createdBySub,
            displayName: `Designer ${row.createdBySub.slice(0, 6)}`,
            role: "OWNER",
          },
        ],
        requiresSignIn: Boolean(row.requiresAuth && !this.auth.userSub),
        project: null,
        thread: null,
        messages: [],
      };
    }
  }

  async claimPgShareLinkMembership(token: string): Promise<{
    role: string;
    bundle?: Record<string, unknown> | null;
  } | null> {
    const data = await this.executeGraphQL<{
      claimAuthoringShareLinkMembership?: {
        json?: { role?: string; bundle?: Record<string, unknown> | null } | null;
      } | null;
    }>(
      `mutation ClaimAuthoringShareLinkMembership($input: ClaimAuthoringShareLinkMembershipInput!) {
        claimAuthoringShareLinkMembership(input: $input) {
          json
        }
      }`,
      { input: { pToken: token.trim() } }
    );
    const res = data.claimAuthoringShareLinkMembership?.json;
    if (!res?.role) return null;
    return { role: res.role, bundle: res.bundle ?? null };
  }
}

export function applyCardPatchesLocally(
  baseCardsMap: CardsMap,
  patches: Rfc6902PatchOp[]
): CardsMap {
  return applyProjectStatePatches(
    { cardsMap: baseCardsMap, encounterSpec: null, testsMap: {} },
    patches
  ).cardsMap;
}

const HERO_CLASS_ALIASES: Record<string, string> = {
  warlock: "VIOLET",
  warrior: "RED",
  priest: "WHITE",
  rogue: "BLACK",
  mage: "BLUE",
  paladin: "GOLD",
  shaman: "SILVER",
  druid: "BROWN",
  hunter: "GREEN",
};

function resolveCardDescById(cardId: string, ownerSub?: string): AuthoringCardDesc | undefined {
  if (ownerSub) {
    const store = localStoresByTenant.get(ownerSub);
    const pub = store?.publishedCards.get(cardId) ?? store?.editableCards.get(cardId);
    if (pub) return pub.cardDesc;
    for (const proj of store?.projects.values() ?? []) {
      const rev = store?.revisions.get(proj.headRevisionId);
      if (rev?.cardsMap?.[cardId]) return rev.cardsMap[cardId].cardDesc;
    }
  }
  if (localPublishedCatalogue.has(cardId)) {
    return localPublishedCatalogue.get(cardId);
  }
  return getBuiltInCatalogueCards().get(cardId);
}

function resolveCardIdByName(
  cardName: string,
  heroClass: string,
  ownerSub?: string
): { cardId: string; cardDesc: AuthoringCardDesc } | undefined {
  const target = cardName.trim();
  // First allow direct cardId if exact match
  const direct = resolveCardDescById(target, ownerSub);
  if (direct) return { cardId: target, cardDesc: direct };

  const candidates: Array<{ cardId: string; desc: AuthoringCardDesc; priority: number }> = [];
  if (ownerSub) {
    const store = localStoresByTenant.get(ownerSub);
    for (const [cid, rec] of store?.publishedCards.entries() ?? []) {
      if ((rec.cardDesc.name ?? "").trim() === target) {
        candidates.push({ cardId: cid, desc: rec.cardDesc, priority: 0 });
      }
    }
  }
  for (const [cid, desc] of localPublishedCatalogue.entries()) {
    if ((desc.name ?? "").trim() === target) {
      candidates.push({ cardId: cid, desc, priority: 1 });
    }
  }
  for (const [cid, desc] of getBuiltInCatalogueCards().entries()) {
    if ((desc.name ?? "").trim() === target) {
      const heroMatch =
        (desc.heroClass || "ANY").toUpperCase() === heroClass.toUpperCase() ||
        (desc.heroClass || "ANY").toUpperCase() === "ANY";
      const collectibleScore = desc.collectible !== false ? 0 : 10;
      candidates.push({
        cardId: cid,
        desc,
        priority: 2 + collectibleScore + (heroMatch ? 0 : 5),
      });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0]
    ? { cardId: candidates[0].cardId, cardDesc: candidates[0].desc }
    : undefined;
}

export function parseCommunityDeckList(
  deckList: string,
  ownerSub?: string
): {
  name: string;
  heroClass: string;
  format: string;
  cardIds: string[];
  errors: string[];
} {
  let name = "";
  let heroClass = "";
  let format = "Custom";
  const cardIds: string[] = [];
  const errors: string[] = [];

  for (const rawLine of deckList.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const nameMatch = line.match(/^(?:###+|#*\s*Name:)\s*(.+)$/i);
    if (nameMatch) {
      name = nameMatch[1].trim();
      continue;
    }
    const classMatch = line.match(/^#*\s*Class:\s*([\w-]+)$/i);
    if (classMatch) {
      const raw = classMatch[1].trim();
      heroClass = HERO_CLASS_ALIASES[raw.toLowerCase()] ?? raw.toUpperCase();
      continue;
    }
    const formatMatch = line.match(/^#*\s*Format:\s*([\w\s-]+)$/i);
    if (formatMatch) {
      format = formatMatch[1].trim();
      continue;
    }
    if (line.startsWith("#")) continue;

    const cardMatch = line.match(/^(\d+)x(?:\s*\(\d*\))?\s+(.+)$/);
    if (cardMatch) {
      const count = Number(cardMatch[1]);
      const cardName = cardMatch[2].trim();
      const found = resolveCardIdByName(cardName, heroClass || "ANY", ownerSub);
      if (!found) {
        errors.push(`Could not find card named '${cardName}' while reading deck list.`);
        continue;
      }
      for (let i = 0; i < count; i++) {
        cardIds.push(found.cardId);
      }
    }
  }

  if (!name) name = "Imported Deck";
  if (!heroClass) errors.push("You must specify a hero class.");
  if (cardIds.length === 0) errors.push("You must specify a deck with at least 1 card.");

  return {
    name,
    heroClass: heroClass || "BLUE",
    format,
    cardIds,
    errors,
  };
}

function computeManaCurveFromEntries(cards: HydratedDeckCardEntry[]): Record<string, number> {
  const curve: Record<string, number> = {
    "0": 0,
    "1": 0,
    "2": 0,
    "3": 0,
    "4": 0,
    "5": 0,
    "6": 0,
    "7+": 0,
  };
  for (const entry of cards) {
    if (entry.cardDesc.baseManaCost == null) continue;
    const cost = Math.max(0, Math.floor(entry.cardDesc.baseManaCost));
    const bucket = cost >= 7 ? "7+" : String(cost);
    curve[bucket] = (curve[bucket] ?? 0) + entry.count;
  }
  return curve;
}

function hydrateLocalConstructedDeck(params: {
  id: string;
  name: string;
  heroClass: string;
  format: string;
  ownerSub: string;
  cardIds: string[];
  extraErrors?: string[];
}): HydratedConstructedDeck {
  const counts = new Map<string, number>();
  for (const cid of params.cardIds) {
    counts.set(cid, (counts.get(cid) ?? 0) + 1);
  }
  const errors: string[] = [...(params.extraErrors ?? [])];
  const cards: HydratedDeckCardEntry[] = [];
  const deckHero = params.heroClass.toUpperCase();

  for (const [cid, count] of counts.entries()) {
    const desc = resolveCardDescById(cid, params.ownerSub);
    if (!desc) {
      errors.push(`Unknown card '${cid}' is not published or in the catalogue.`);
      cards.push({ cardId: cid, count, cardDesc: { id: cid, name: cid, type: "MINION", baseManaCost: 0 } });
      continue;
    }
    cards.push({ cardId: cid, count, cardDesc: desc });
    if (desc.collectible === false) {
      errors.push(`Card '${desc.name || cid}' is uncollectible and cannot be put in a constructed deck.`);
    }
    const cardHero = (desc.heroClass || "ANY").toUpperCase();
    if (cardHero !== "ANY" && cardHero !== deckHero) {
      errors.push(`Card '${desc.name || cid}' (${cardHero}) is incompatible with ${deckHero} deck.`);
    }
    const maxCopies = (desc.rarity || "COMMON").toUpperCase() === "LEGENDARY" ? 1 : 2;
    if (count > maxCopies) {
      errors.push(`Card '${desc.name || cid}' has ${count} copies (maximum allowed: ${maxCopies}).`);
    }
  }

  if (params.cardIds.length !== 30) {
    errors.push(`Constructed deck has ${params.cardIds.length} cards (expected 30).`);
  }

  return {
    id: params.id,
    name: params.name,
    heroClass: deckHero,
    format: params.format,
    ownerSub: params.ownerSub,
    cardIds: [...params.cardIds],
    cards,
    manaCurve: computeManaCurveFromEntries(cards),
    validationReport: {
      valid: errors.length === 0,
      errors,
    },
    updatedAt: new Date().toISOString(),
  };
}

function hasDiscoverMechanic(desc: AuthoringCardDesc): boolean {
  const raw = JSON.stringify(desc);
  return /DiscoverSpell|Discover/i.test(raw);
}

function buildLocalMatchSnapshot(params: {
  sessionId: string;
  gameId: string;
  playerKey: string;
  playerSecret: string;
  activeRevisionId: string;
  cardsMap: CardsMap;
  scenario?: Record<string, unknown>;
  turnNumber?: number;
}): { snapshot: PlayableMatchSnapshot; discoverPool: string[] } {
  let nextEntityId = 1;
  const entities: PlayableMatchEntity[] = [];
  const p0Spec = (params.scenario?.player0 ?? {}) as Record<string, unknown>;
  const p1Spec = (params.scenario?.player1 ?? {}) as Record<string, unknown>;

  const p0Mana = typeof p0Spec.mana === "number" ? p0Spec.mana : 5;
  const p0MaxMana = typeof p0Spec.maxMana === "number" ? p0Spec.maxMana : p0Mana;
  const p0Hp = typeof p0Spec.hp === "number" ? p0Spec.hp : 30;
  const p1Hp = typeof p1Spec.hp === "number" ? p1Spec.hp : 30;

  entities.push({
    id: nextEntityId++,
    cardId: String(p0Spec.heroCardId ?? "hero_player_0"),
    name: "Player 0 Hero",
    description: "",
    cardType: "HERO",
    entityType: "HERO",
    owner: 0,
    hp: p0Hp,
    maxHp: Math.max(30, p0Hp),
    armor: typeof p0Spec.armor === "number" ? p0Spec.armor : 0,
    mana: p0Mana,
    maxMana: p0MaxMana,
    location: { zone: "HERO", player: 0, index: 0 },
  });
  entities.push({
    id: nextEntityId++,
    cardId: String(p1Spec.heroCardId ?? "hero_player_1"),
    name: "Opponent Hero",
    description: "",
    cardType: "HERO",
    entityType: "HERO",
    owner: 1,
    hp: p1Hp,
    maxHp: Math.max(30, p1Hp),
    armor: typeof p1Spec.armor === "number" ? p1Spec.armor : 0,
    mana: typeof p1Spec.mana === "number" ? p1Spec.mana : 4,
    maxMana: typeof p1Spec.maxMana === "number" ? p1Spec.maxMana : 4,
    location: { zone: "HERO", player: 1, index: 0 },
  });

  const playableProjectKeys = Object.keys(params.cardsMap).filter((k) => {
    const t = (params.cardsMap[k]?.cardDesc?.type ?? "MINION").toUpperCase();
    return t === "MINION" || t === "SPELL" || t === "WEAPON";
  });

  const handIds = Array.isArray(p0Spec.handCardIds)
    ? (p0Spec.handCardIds as string[])
    : playableProjectKeys.slice(0, 3);
  const p0BoardIds = Array.isArray(p0Spec.boardCardIds) ? (p0Spec.boardCardIds as string[]) : [];
  const p1BoardIds = Array.isArray(p1Spec.boardCardIds) ? (p1Spec.boardCardIds as string[]) : [];

  const lookupDesc = (cid: string): AuthoringCardDesc =>
    params.cardsMap[cid]?.cardDesc ??
    resolveCardDescById(cid) ?? {
      id: cid,
      name: cid,
      type: "MINION",
      baseManaCost: 2,
      baseAttack: 2,
      baseHp: 3,
    };

  handIds.forEach((cid, idx) => {
    const d = lookupDesc(cid);
    const cost = d.baseManaCost ?? 1;
    entities.push({
      id: nextEntityId++,
      cardId: cid,
      name: d.name || cid,
      description: d.description || "",
      cardType: (d.type || "MINION").toUpperCase(),
      entityType: "CARD",
      owner: 0,
      manaCost: cost,
      baseManaCost: cost,
      attack: d.baseAttack ?? d.damage ?? 0,
      baseAttack: d.baseAttack ?? d.damage ?? 0,
      hp: d.baseHp ?? d.durability ?? 1,
      baseHp: d.baseHp ?? d.durability ?? 1,
      playable: cost <= p0Mana,
      taunt: Boolean(d.attributes?.TAUNT),
      location: { zone: "HAND", player: 0, index: idx },
    });
  });

  p0BoardIds.forEach((cid, idx) => {
    const d = lookupDesc(cid);
    entities.push({
      id: nextEntityId++,
      cardId: cid,
      name: d.name || cid,
      description: d.description || "",
      cardType: "MINION",
      entityType: "MINION",
      owner: 0,
      attack: d.baseAttack ?? 2,
      baseAttack: d.baseAttack ?? 2,
      hp: d.baseHp ?? 3,
      baseHp: d.baseHp ?? 3,
      maxHp: d.baseHp ?? 3,
      taunt: Boolean(d.attributes?.TAUNT),
      location: { zone: "BATTLEFIELD", player: 0, index: idx },
    });
  });

  p1BoardIds.forEach((cid, idx) => {
    const d = lookupDesc(cid);
    entities.push({
      id: nextEntityId++,
      cardId: cid,
      name: d.name || cid,
      description: d.description || "",
      cardType: "MINION",
      entityType: "MINION",
      owner: 1,
      attack: d.baseAttack ?? 2,
      baseAttack: d.baseAttack ?? 2,
      hp: d.baseHp ?? 3,
      baseHp: d.baseHp ?? 3,
      maxHp: d.baseHp ?? 3,
      taunt: Boolean(d.attributes?.TAUNT),
      location: { zone: "BATTLEFIELD", player: 1, index: idx },
    });
  });

  const discoverPool = playableProjectKeys.filter((k) => !hasDiscoverMechanic(params.cardsMap[k].cardDesc));
  if (discoverPool.length < 3) {
    for (const [cid, desc] of getBuiltInCatalogueCards().entries()) {
      if (desc.collectible !== false && (desc.type === "SPELL" || desc.type === "MINION")) {
        discoverPool.push(cid);
        if (discoverPool.length >= 4) break;
      }
    }
  }

  const actions = computeActionsForLocalEntities(entities, params.cardsMap, discoverPool);
  return {
    discoverPool,
    snapshot: {
      sessionId: params.sessionId,
      gameId: params.gameId,
      playerKey: params.playerKey,
      playerSecret: params.playerSecret,
      activeRevisionId: params.activeRevisionId,
      turnNumber: params.turnNumber ?? 1,
      activePlayerId: 0,
      summary: "Authoring match ready",
      gameState: {
        entities,
        isLocalPlayerTurn: true,
        turnNumber: params.turnNumber ?? 1,
        turnState: "IN_PROGRESS",
      },
      actions: { all: actions },
      gameOver: null,
    },
  };
}

function computeActionsForLocalEntities(
  entities: PlayableMatchEntity[],
  cardsMap: CardsMap,
  discoverPool: string[]
): PlayableSpellAction[] {
  const hero = entities.find((e) => e.owner === 0 && e.cardType === "HERO");
  const mana = hero?.mana ?? 5;
  const actions: PlayableSpellAction[] = [];
  let idx = 0;

  for (const ent of entities) {
    if (ent.owner === 0 && ent.location?.zone === "HAND" && (ent.manaCost ?? 0) <= mana) {
      const desc = cardsMap[ent.cardId]?.cardDesc ?? resolveCardDescById(ent.cardId) ?? {};
      const isDiscover = hasDiscoverMechanic(desc);
      const choices: PlayableSpellAction[] | undefined = isDiscover
        ? discoverPool
            .filter((cid) => cid !== ent.cardId)
            .slice(0, 3)
            .map((cid, cIdx) => ({
              action: cIdx,
              actionType: "DISCOVER",
              sourceId: ent.id,
              description: `Discover ${cardsMap[cid]?.cardDesc?.name || resolveCardDescById(cid)?.name || cid}`,
            }))
        : undefined;
      actions.push({
        action: idx++,
        actionType: ent.cardType === "SPELL" ? "SPELL" : "SUMMON",
        sourceId: ent.id,
        description: `Play ${ent.name}`,
        ...(choices && choices.length > 0 ? { choices } : {}),
      });
    }
  }

  actions.push({
    action: idx++,
    actionType: "END_TURN",
    sourceId: hero?.id ?? 1,
    description: "End Turn",
  });

  return actions;
}

function applyLocalSteeringMutation(
  snapshot: PlayableMatchSnapshot,
  action: MatchSteerActionKind,
  payload: Record<string, unknown>
): void {
  const entities = snapshot.gameState?.entities ?? [];
  const targetPlayer = typeof payload.playerIndex === "number" ? payload.playerIndex : 0;
  const hero = entities.find((e) => e.owner === targetPlayer && e.cardType === "HERO");

  if (action === "SET_PLAYER_RESOURCES" && hero) {
    if (typeof payload.mana === "number") hero.mana = payload.mana;
    if (typeof payload.maxMana === "number") hero.maxMana = payload.maxMana;
    if (typeof payload.hp === "number") hero.hp = payload.hp;
    if (typeof payload.armor === "number") hero.armor = payload.armor;
  } else if (action === "DRAW_OR_INJECT_CARD") {
    const cardId = String(payload.cardId ?? payload.cardKey ?? "minion_chillwind_yeti");
    const zone = String(payload.zone ?? "HAND").toUpperCase();
    const desc = resolveCardDescById(cardId) ?? { name: cardId, type: "MINION", baseManaCost: 2, baseAttack: 2, baseHp: 3 };
    const nextId = Math.max(10, ...entities.map((e) => e.id)) + 1;
    entities.push({
      id: nextId,
      cardId,
      name: desc.name || cardId,
      description: desc.description || "",
      cardType: (desc.type || "MINION").toUpperCase(),
      entityType: zone === "BATTLEFIELD" ? "MINION" : "CARD",
      owner: targetPlayer,
      manaCost: desc.baseManaCost ?? 1,
      baseManaCost: desc.baseManaCost ?? 1,
      attack: desc.baseAttack ?? 2,
      baseAttack: desc.baseAttack ?? 2,
      hp: desc.baseHp ?? 3,
      baseHp: desc.baseHp ?? 3,
      playable: true,
      location: {
        zone,
        player: targetPlayer,
        index: entities.filter((e) => e.owner === targetPlayer && e.location?.zone === zone).length,
      },
    });
  } else if (action === "REMOVE_OR_DAMAGE_ENTITY") {
    const entityId = Number(payload.entityId);
    const damage = typeof payload.damage === "number" ? payload.damage : undefined;
    const idx = entities.findIndex((e) => e.id === entityId);
    if (idx >= 0) {
      if (payload.remove === true || damage === undefined) {
        entities.splice(idx, 1);
      } else {
        const nextHp = (entities[idx].hp ?? 1) - damage;
        entities[idx].hp = nextHp;
        if (nextHp <= 0 && entities[idx].cardType !== "HERO") {
          entities.splice(idx, 1);
        }
      }
    }
  } else if (action === "ADVANCE_BOT_STEP") {
    snapshot.turnNumber += 1;
    if (snapshot.gameState) snapshot.gameState.turnNumber = snapshot.turnNumber;
  } else if (action === "FORCE_ACTION_INDEX" && typeof payload.actionIndex === "number") {
    snapshot.summary = `Forced action index #${payload.actionIndex}`;
  }

  snapshot.actions = {
    all: computeActionsForLocalEntities(entities, {}, ["minion_bloodfen_raptor", "minion_chillwind_yeti", "spell_fireball"]),
  };
}

function stepLocalMatchAction(
  entry: { ownerSub: string; snapshot: PlayableMatchSnapshot; discoverPool?: string[] },
  actionIndex: number
): void {
  const { snapshot } = entry;
  const entities = snapshot.gameState?.entities ?? [];
  const currentActions = snapshot.actions?.all ?? [];
  const chosen = currentActions.find((a) => a.action === actionIndex) ?? currentActions[0];
  if (!chosen) return;

  if (chosen.actionType === "DISCOVER") {
    const discoveredName = chosen.description.replace(/^Discover\s+/i, "").trim();
    const discoveredId =
      (entry.discoverPool ?? []).find((cid) => {
        const d = resolveCardDescById(cid);
        return cid === discoveredName || d?.name === discoveredName;
      }) ??
      entry.discoverPool?.[actionIndex] ??
      "spell_fireball";
    const desc = resolveCardDescById(discoveredId) ?? { name: discoveredName, type: "SPELL", baseManaCost: 2 };
    const nextId = Math.max(10, ...entities.map((e) => e.id)) + 1;
    entities.push({
      id: nextId,
      cardId: discoveredId,
      name: desc.name || discoveredName,
      description: desc.description || "",
      cardType: (desc.type || "SPELL").toUpperCase(),
      entityType: "CARD",
      owner: 0,
      manaCost: desc.baseManaCost ?? 2,
      baseManaCost: desc.baseManaCost ?? 2,
      playable: true,
      location: {
        zone: "HAND",
        player: 0,
        index: entities.filter((e) => e.owner === 0 && e.location?.zone === "HAND").length,
      },
    });
    snapshot.summary = `Discovered ${desc.name || discoveredId}`;
    snapshot.actions = {
      all: computeActionsForLocalEntities(entities, {}, entry.discoverPool ?? []),
    };
    return;
  }

  if (chosen.actionType === "END_TURN") {
    snapshot.turnNumber += 1;
    const hero = entities.find((e) => e.owner === 0 && e.cardType === "HERO");
    if (hero) {
      hero.maxMana = Math.min(10, (hero.maxMana ?? 1) + 1);
      hero.mana = hero.maxMana;
    }
    if (snapshot.gameState) snapshot.gameState.turnNumber = snapshot.turnNumber;
    snapshot.summary = `Advanced to Turn ${snapshot.turnNumber}`;
    snapshot.actions = {
      all: computeActionsForLocalEntities(entities, {}, entry.discoverPool ?? []),
    };
    return;
  }

  const srcIdx = entities.findIndex((e) => e.id === chosen.sourceId);
  if (srcIdx >= 0) {
    const cardEnt = entities[srcIdx];
    const hero = entities.find((e) => e.owner === 0 && e.cardType === "HERO");
    if (hero) {
      hero.mana = Math.max(0, (hero.mana ?? 0) - (cardEnt.manaCost ?? 0));
    }
    if (cardEnt.cardType === "MINION") {
      cardEnt.entityType = "MINION";
      cardEnt.location = {
        zone: "BATTLEFIELD",
        player: 0,
        index: entities.filter((e) => e.owner === 0 && e.location?.zone === "BATTLEFIELD").length,
      };
    } else {
      entities.splice(srcIdx, 1);
    }

    if (chosen.choices && chosen.choices.length > 0) {
      snapshot.summary = `Played ${cardEnt.name} — awaiting Discover choice`;
      snapshot.actions = { all: chosen.choices };
      return;
    }

    snapshot.summary = `Played ${cardEnt.name}`;
  }

  snapshot.actions = {
    all: computeActionsForLocalEntities(entities, {}, entry.discoverPool ?? []),
  };
}
