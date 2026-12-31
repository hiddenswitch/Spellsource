import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { assignCardArt, contentAddressedArtHash } from "../../lib/assigned-card-art";
import { reviewItems, type ArtReview } from "../../lib/authoring-art-review";
import { artworkProposal, proposedEffect } from "../../lib/authoring-artwork-proposal";
import type { AuthoringRevision } from "../../lib/authoring-types";
import { uploadedFile } from "../../lib/authoring-uploads";
import { getOptionalRedisClient } from "../../lib/redis-client";
import { recordFailure, runWithChildSpan } from "../telemetry/tracing";
import { prepareAssignedArt } from "./art-proposals";
import { escapeJsonPointerSegment } from "./core/rfc6902-patch";
import { AuthoringGraphQLDataClient } from "./graphql-data-client";
import { resolveProjectArt } from "./project-art";
import type { ResolvedAuthoringAuth } from "./request-auth";
import { VfxValidationError } from "./vfx-save";
import {
  readWorkshopArtifact,
  readWorkshopArtifactInputSchema,
} from "./workshop-artifact-tools";
import {
  broadcastProjectRefresh,
  getAuthoringRealtimeEventBus,
  normalizeRevision,
  type NormalizedAuthoringArtReviewState,
  type NormalizedAuthoringProject,
  type NormalizedAuthoringRevision,
} from "./workspace-events";

const REVIEW_LIFETIME_SECONDS = 3600;
const APPLIED_LIFETIME_SECONDS = 7 * 86_400;

const fallbackReviewStore = new Map<string, string>();
const fallbackAppliedStore = new Map<string, string[]>();

export function resetArtReviewMemoryStoresForTesting(): void {
  fallbackReviewStore.clear();
  fallbackAppliedStore.clear();
}

export const artReviewInputSchema = z.object({
  projectId: z.string().min(1),
  threadId: z.string().min(1),
  revision: z.string().min(1),
  action: z.enum(["read", "stage", "discard", "finalize", "apply"]),
  id: z.string().optional(),
  artifact: readWorkshopArtifactInputSchema.optional(),
  cardKey: z.string().min(1).max(256).optional(),
  proposal: z.string().min(1).max(200).optional(),
});

export type ArtReviewActionInput = z.infer<typeof artReviewInputSchema>;

function reviewStorageKey(projectId: string, threadId: string): string {
  return "workshop:art-review:" + JSON.stringify([projectId, threadId]);
}

function legacyUserReviewStorageKey(
  userSub: string,
  projectId: string,
  threadId: string
): string {
  return "workshop:art-review:" + JSON.stringify([userSub, projectId, threadId]);
}

function appliedStorageKey(projectId: string, threadId: string): string {
  return `workshop:art-review-applied:${projectId}:${threadId}`;
}

async function readRawReview(
  userSub: string,
  projectId: string,
  threadId: string
): Promise<{ key: string; raw: string | null }> {
  const sharedKey = reviewStorageKey(projectId, threadId);
  const legacyKey = legacyUserReviewStorageKey(userSub, projectId, threadId);
  const opt = getOptionalRedisClient("chat");
  if (opt) {
    try {
      const sharedRaw = await opt.get(sharedKey);
      if (sharedRaw) return { key: sharedKey, raw: sharedRaw };
      const legacyRaw = await opt.get(legacyKey);
      if (legacyRaw) return { key: legacyKey, raw: legacyRaw };
      return { key: sharedKey, raw: null };
    } catch {
      // fall through to in-memory fallback below
    }
  }
  const mem = fallbackReviewStore.get(sharedKey) ?? fallbackReviewStore.get(legacyKey) ?? null;
  return { key: sharedKey, raw: mem };
}

async function compareAndSwapReview(
  key: string,
  expectedRaw: string | null,
  nextReview: ArtReview | null
): Promise<boolean> {
  const opt = getOptionalRedisClient("chat");
  if (opt) {
    try {
      if (nextReview === null) {
        if (!expectedRaw) return false;
        fallbackReviewStore.delete(key);
        const deleted = await opt.eval(
          "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end return 0",
          1,
          key,
          expectedRaw
        );
        return Number(deleted) === 1;
      }
      const serialized = JSON.stringify(nextReview);
      const staged = await opt.eval(
        `if (redis.call('get',KEYS[1]) or '')~=ARGV[1] then return 0 end
        redis.call('set',KEYS[1],ARGV[2],'EX',ARGV[3]) return 1`,
        1,
        key,
        expectedRaw ?? "",
        serialized,
        REVIEW_LIFETIME_SECONDS
      );
      return Number(staged) === 1;
    } catch {
      // fall through to in-memory CAS below
    }
  }
  const current = fallbackReviewStore.get(key) ?? null;
  if ((current ?? "") !== (expectedRaw ?? "")) return false;
  if (nextReview === null) {
    fallbackReviewStore.delete(key);
  } else {
    fallbackReviewStore.set(key, JSON.stringify(nextReview));
  }
  return true;
}

async function readAppliedProposals(projectId: string, threadId: string): Promise<string[]> {
  const key = appliedStorageKey(projectId, threadId);
  const opt = getOptionalRedisClient("chat");
  if (opt) {
    try {
      const raw = await opt.get(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter((x): x is string => typeof x === "string");
        }
      }
    } catch {
      // Fall back to in-memory
    }
  }
  return fallbackAppliedStore.get(key) ?? [];
}

async function recordAppliedProposal(
  projectId: string,
  threadId: string,
  proposal?: string
): Promise<string[]> {
  const existing = await readAppliedProposals(projectId, threadId);
  if (!proposal) return existing;
  const next = [proposal, ...existing.filter((p) => p !== proposal)].slice(0, 32);
  const key = appliedStorageKey(projectId, threadId);
  const opt = getOptionalRedisClient("chat");
  if (opt && typeof opt.set === "function") {
    try {
      await opt.set(key, JSON.stringify(next), "EX", APPLIED_LIFETIME_SECONDS);
      return next;
    } catch {
      // Fall back to in-memory store below
    }
  }
  fallbackAppliedStore.set(key, next);
  return next;
}

export function buildNormalizedArtReviewState(params: {
  projectId: string;
  threadId: string;
  revisionId: string;
  review: ArtReview | null;
  appliedProposalIds: string[];
}): NormalizedAuthoringArtReviewState {
  return {
    id: `${params.projectId}:${params.threadId}`,
    projectId: params.projectId,
    threadId: params.threadId,
    revisionId: params.revisionId,
    activeReviewJson: params.review ? JSON.stringify(params.review) : null,
    appliedProposalIds: params.appliedProposalIds,
  };
}

export class ArtReviewServiceError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 409) {
    super(message);
    this.name = "ArtReviewServiceError";
    this.statusCode = statusCode;
  }
}

export async function executeAuthoringArtReview(params: {
  auth: ResolvedAuthoringAuth;
  input: ArtReviewActionInput;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<{
  state: NormalizedAuthoringArtReviewState;
  revision: NormalizedAuthoringRevision | null;
  rawRevision: AuthoringRevision | null;
  project: NormalizedAuthoringProject | null;
}> {
  return runWithChildSpan(
    `authoring.art_review.${params.input.action}`,
    {
      attributes: {
        "spellsource.project_id": params.input.projectId,
        "spellsource.thread_id": params.input.threadId,
      },
    },
    async () => {
      const { auth } = params;
      if (auth.isGuest && params.input.action !== "read") {
        throw new ArtReviewServiceError(
          "Sign in with a full Spellsource account to assign or preview artwork.",
          403
        );
      }
      const parsed = artReviewInputSchema.safeParse(params.input);
      if (!parsed.success) {
        throw new ArtReviewServiceError("Invalid artwork review input.", 400);
      }
      const { action, projectId, threadId, revision, id, proposal, artifact, cardKey } =
        parsed.data;
      const client = params.gqlClient ?? new AuthoringGraphQLDataClient(auth);

      function conflict(
        msg = "The project or preview changed. Reload before reviewing artwork."
      ): never {
        throw new ArtReviewServiceError(msg, 409);
      }

      try {
        const [{ key, raw }, appliedBefore] = await Promise.all([
          readRawReview(auth.userSub, projectId, threadId),
          readAppliedProposals(projectId, threadId),
        ]);

        // Idempotent cross-tab/cross-session apply: if another tab/session already applied
        // this exact proposal, return the synchronized latest state without raising a 409!
        if (action === "apply" && proposal && appliedBefore.includes(proposal)) {
          const latestProject = await client.getProject(projectId).catch(() => null);
          const headId = latestProject?.headRevisionId ?? revision;
          const state = buildNormalizedArtReviewState({
            projectId,
            threadId,
            revisionId: headId,
            review: null,
            appliedProposalIds: appliedBefore,
          });
          const project = await broadcastProjectRefresh({
            gqlClient: client,
            projectId,
            type: "ART_REVIEW_UPDATED",
            threadId,
            actorSub: auth.userSub,
            artReview: state,
          });
          return {
            state,
            revision: normalizeRevision(latestProject?.headRevision, projectId),
            rawRevision: latestProject?.headRevision ?? null,
            project,
          };
        }

        if (!raw && action === "read") {
          return {
            state: buildNormalizedArtReviewState({
              projectId,
              threadId,
              revisionId: revision,
              review: null,
              appliedProposalIds: appliedBefore,
            }),
            revision: null,
            rawRevision: null,
            project: null,
          };
        }

        const prior: ArtReview | null = raw ? (JSON.parse(raw) as ArtReview) : null;
        if (action !== "read" && prior?.id !== id) {
          if (artifact && prior) {
            conflict("Finalize or discard the current preview before starting another.");
          }
          conflict();
        }

        const publishArtReviewUpdate = (nextReview: ArtReview | null) => {
          const state = buildNormalizedArtReviewState({
            projectId,
            threadId,
            revisionId: revision,
            review: nextReview,
            appliedProposalIds: appliedBefore,
          });
          getAuthoringRealtimeEventBus().publishWorkspace({
            type: "ART_REVIEW_UPDATED",
            projectId,
            threadId,
            revisionId: revision,
            actorSub: auth.userSub,
            timestamp: new Date().toISOString(),
            artReview: state,
          });
          return { state, revision: null, rawRevision: null, project: null };
        };

        if (action === "discard") {
          if (!prior || !(await compareAndSwapReview(key, raw, null))) {
            conflict();
          }
          return publishArtReviewUpdate(null);
        }

        const thread = await client.getChatThread(threadId);
        if (
          !thread ||
          thread.projectId !== projectId ||
          thread.isArchived ||
          thread.createdBySub !== auth.userSub
        ) {
          throw new ArtReviewServiceError("Forbidden", 403);
        }

        const commitIllustrations = async (
          cardsMap: Parameters<typeof reviewItems>[1],
          items: ArtReview["items"],
          appliedProposal?: string
        ) => {
          const cards = { ...cardsMap };
          for (const item of items) {
            cards[item.cardKey] = assignCardArt(cards[item.cardKey], item.hash);
          }
          for (const item of items) {
            await prepareAssignedArt(auth, item.url, item.hash);
          }
          const saved = await client.commitProjectPatch({
            projectId,
            expectedBaseRevisionId: revision,
            patches: [],
            proposedCardsMap: cards,
            source: "USER_EDIT",
            summary: "Assigned " + items.length + " reviewed illustrations",
          });
          if (!saved.ok) conflict();
          const appliedNext = await recordAppliedProposal(
            projectId,
            threadId,
            appliedProposal
          );
          const state = buildNormalizedArtReviewState({
            projectId,
            threadId,
            revisionId: saved.revision.id,
            review: null,
            appliedProposalIds: appliedNext,
          });
          const project = await broadcastProjectRefresh({
            gqlClient: client,
            projectId,
            type: "ART_REVIEW_UPDATED",
            threadId,
            actorSub: auth.userSub,
            artReview: state,
          });
          return {
            state,
            revision: normalizeRevision(saved.revision, projectId),
            rawRevision: saved.revision,
            project,
          };
        };

        const stageItems = async (items: ArtReview["items"], source: string) => {
          const nextReview: ArtReview = {
            id: randomUUID(),
            revision,
            proposal: source,
            items,
            expires: Date.now() + REVIEW_LIFETIME_SECONDS * 1000,
          };
          const ok = await compareAndSwapReview(
            reviewStorageKey(projectId, threadId),
            key === reviewStorageKey(projectId, threadId) ? raw : null,
            nextReview
          );
          if (!ok) conflict();
          return publishArtReviewUpdate(nextReview);
        };

        if (action === "stage" && artifact && cardKey) {
          const selected = await readWorkshopArtifact(client, auth.userSub, artifact);
          const url = selected?.detail.url;
          if (
            selected?.artifact.projectId !== projectId ||
            selected.artifact.kind !== "Artwork" ||
            typeof url !== "string"
          ) {
            throw new ArtReviewServiceError("Artwork not found.", 404);
          }
          const hash = contentAddressedArtHash(url) ?? uploadedFile(url)?.name.slice(0, 64);
          const project = await client.getSharedCardPreview({ projectId, cardKey });
          if (
            !hash ||
            !project?.canEditProject ||
            project.headRevisionId !== revision ||
            !Object.hasOwn(project.cardsMap, cardKey)
          ) {
            conflict();
          }
          return stageItems(
            [
              {
                cardKey,
                name: project!.cardsMap[cardKey].cardDesc.name || cardKey,
                hash: hash!,
                url,
              },
            ],
            "artifact/" + artifact.toolCallId
          );
        }

        if (action === "apply" && (prior || !proposal)) conflict();

        if ((action === "stage" || action === "apply") && proposal) {
          const { allAuthoringChatMessages } = await client.executeGraphQL<{
            allAuthoringChatMessages: {
              nodes: Array<{
                status: string;
                role: string;
                authorSub: string;
                partsJson: Array<{
                  type: string;
                  toolName?: string;
                  toolCallId?: string;
                  output?: unknown;
                }>;
              }>;
            };
          }>(
            `query LatestArtworkProposal($threadId:UUID!){
              allAuthoringChatMessages(first:1,condition:{threadId:$threadId},orderBy:[CREATED_AT_DESC,ID_DESC]){
                nodes {status role authorSub partsJson}
              }
            }`,
            { threadId }
          );
          const row = allAuthoringChatMessages.nodes[0];
          if (
            row?.role !== "assistant" ||
            row.status !== "COMPLETE" ||
            row.authorSub !== auth.userSub
          ) {
            conflict();
          }
          const parts = row!.partsJson.slice(
            row!.partsJson.findLastIndex((p) => p.type === "data-followUp") + 1
          );
          const part = parts.find(
            (p) => p.type === "tool-result" && p.toolCallId === proposal
          );
          const output = part?.output as { baseRevisionId?: string } | undefined;
          if (
            (action === "apply" || output?.baseRevisionId) &&
            output?.baseRevisionId !== revision
          ) {
            conflict();
          }
          const change = artworkProposal(output, proposal)?.change;
          if (change?.operation !== "assign") conflict();
          const project = await client.getSharedCardPreview({
            projectId,
            cardKey: change!.assignments[0].cardKey,
          });
          if (!project?.canEditProject || project.headRevisionId !== revision) {
            conflict();
          }
          const effect = proposedEffect(output, change!);
          if (effect) {
            const { cardKey: effectCardKey, hierarchy, source } = effect;
            if (
              action !== "apply" ||
              part?.toolName !== "build_spell_vfx" ||
              !Object.hasOwn(project!.cardsMap, effectCardKey) ||
              source !==
                "particle effect " +
                  createHash("sha256").update(hierarchy).digest("hex").slice(0, 12)
            ) {
              conflict();
            }
            const entry = project!.cardsMap[effectCardKey];
            const desc = entry.cardDesc;
            const saved = await client.commitProjectPatch({
              projectId,
              expectedBaseRevisionId: revision,
              source: "USER_EDIT",
              patches: [
                {
                  op: "replace",
                  path: "/cards_map/" + escapeJsonPointerSegment(effectCardKey),
                  value: {
                    ...entry,
                    cardDesc: {
                      ...desc,
                      art: { ...desc.art, particleHierarchyJson: hierarchy },
                    },
                  },
                },
              ],
              summary: "Applied reviewed effect to " + effectCardKey,
            });
            if (!saved.ok) conflict();
            const appliedNext = await recordAppliedProposal(projectId, threadId, proposal);
            const state = buildNormalizedArtReviewState({
              projectId,
              threadId,
              revisionId: saved.revision.id,
              review: null,
              appliedProposalIds: appliedNext,
            });
            const refreshedProject = await broadcastProjectRefresh({
              gqlClient: client,
              projectId,
              type: "ART_REVIEW_UPDATED",
              threadId,
              actorSub: auth.userSub,
              artReview: state,
            });
            return {
              state,
              revision: normalizeRevision(saved.revision, projectId),
              rawRevision: saved.revision,
              project: refreshedProject,
            };
          }

          const items = reviewItems(
            change!,
            project!.cardsMap,
            thread.generationContextJson?.badges ?? {},
            auth.userSub
          );
          if (!items) {
            throw new ArtReviewServiceError(
              "Preview requires saved cards and one available illustration per card.",
              422
            );
          }
          const unresolved = change!.assignments.flatMap(
            ({ source }) => contentAddressedArtHash(source) ?? []
          );
          const urls = await resolveProjectArt(
            client,
            auth.userSub,
            projectId,
            unresolved,
            threadId,
            auth.accessToken
          );
          for (const item of items) item.url = urls.get(item.hash) ?? item.url;
          if (action === "apply") {
            return await commitIllustrations(project!.cardsMap, items, proposal);
          }
          return stageItems(items, proposal);
        }

        if (!prior) conflict();
        const project = await client.getSharedCardPreview({
          projectId,
          cardKey: prior!.items[0].cardKey,
        });
        if (!project?.canEditProject || project.headRevisionId !== prior!.revision) {
          await compareAndSwapReview(key, raw, null);
          if (action === "read") {
            return {
              state: buildNormalizedArtReviewState({
                projectId,
                threadId,
                revisionId: project?.headRevisionId ?? revision,
                review: null,
                appliedProposalIds: appliedBefore,
              }),
              revision: null,
              rawRevision: null,
              project: null,
            };
          }
          conflict();
        }
        if (prior!.revision !== revision) {
          if (action === "read") {
            return {
              state: buildNormalizedArtReviewState({
                projectId,
                threadId,
                revisionId: revision,
                review: null,
                appliedProposalIds: appliedBefore,
              }),
              revision: null,
              rawRevision: null,
              project: null,
            };
          }
          conflict();
        }
        if (action === "read") {
          return {
            state: buildNormalizedArtReviewState({
              projectId,
              threadId,
              revisionId: revision,
              review: prior,
              appliedProposalIds: appliedBefore,
            }),
            revision: null,
            rawRevision: null,
            project: null,
          };
        }
        if (action !== "finalize") {
          throw new ArtReviewServiceError("Invalid artwork review action.", 400);
        }
        if (!(await compareAndSwapReview(key, raw, null))) conflict();
        try {
          return await commitIllustrations(
            project!.cardsMap,
            prior!.items,
            prior!.proposal
          );
        } catch (error) {
          const ttl = prior!.expires - Date.now();
          if (ttl > 0 && raw) {
            const opt = getOptionalRedisClient("chat");
            if (opt && typeof opt.set === "function") {
              await Promise.resolve(opt.set(key, raw, "PX", ttl, "NX")).catch(() => undefined);
            } else {
              fallbackReviewStore.set(key, raw);
            }
          }
          throw error;
        }
      } catch (err) {
        if (err instanceof ArtReviewServiceError) {
          throw err;
        }
        if (err instanceof VfxValidationError) {
          throw new ArtReviewServiceError(
            "This effect no longer passes validation. Render a new preview before applying it.",
            422
          );
        }
        recordFailure(err);
        if (err instanceof Error && /Artwork unavailable/i.test(err.message)) {
          throw new ArtReviewServiceError("Artwork unavailable.", 422);
        }
        throw new ArtReviewServiceError("Artwork review is unavailable. Try again.", 503);
      }
    }
  );
}
