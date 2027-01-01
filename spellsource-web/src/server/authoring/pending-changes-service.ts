import { createHash } from "node:crypto";
import sharp from "sharp";
import { compositeFrameToRgba, readAsepriteDocument } from "../../lib/aseprite-codec";
import { artworkProposal, proposedEffect } from "../../lib/authoring-artwork-proposal";
import type {
  ArtVariationBadgeEntry,
  AuthoringCardDesc,
  AuthoringCardEntry,
  CardsMap,
} from "../../lib/authoring-types";
import {
  storeContentAddressedArt,
  storeContentAddressedAseprite,
} from "../../lib/s3-storage";
import { recordFailure, runWithChildSpan } from "../telemetry/tracing";
import { privateArtBytes } from "./art-proposals";
import {
  humanizeArtifactTitle,
  listBespritedArtifactVersions,
  readBespritedArtifactVersionBytes,
} from "./besprited-diff-webp";
import { AuthoringGraphQLDataClient } from "./graphql-data-client";
import { generatedArtBytes, resolveProjectArt } from "./project-art";
import type { ResolvedAuthoringAuth } from "./request-auth";
import {
  broadcastProjectRefresh,
  type NormalizedAuthoringPendingChangeItem,
  type NormalizedAuthoringPendingChangesState,
  type NormalizedAuthoringProject,
} from "./workspace-events";

export interface PendingChangeItem {
  id: string;
  cardKey: string;
  title: string;
  category: "artwork" | "gameplay" | "effect" | "new_card";
  summary: string;
  thumbnailUrl?: string;
  cardDesc?: AuthoringCardDesc;
  proposalSource?: string;
  bespritedVersionId?: string;
  effectHierarchyJson?: string;
  messageId?: string;
  toolCallId?: string;
}

function escapeJsonPointer(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

function summarizeGameplayCard(desc: AuthoringCardDesc): string {
  const parts: string[] = [];
  if (typeof desc.baseManaCost === "number") parts.push(`${desc.baseManaCost} Mana`);
  if (
    desc.type?.toUpperCase() === "MINION" &&
    typeof desc.baseAttack === "number" &&
    typeof desc.baseHp === "number"
  ) {
    parts.push(`${desc.baseAttack}/${desc.baseHp}`);
  }
  if (desc.type) {
    const cleanType = desc.type.replace(/_/g, " ").toLowerCase();
    parts.push(cleanType.charAt(0).toUpperCase() + cleanType.slice(1));
  }
  return parts.join(" ") || "Card update";
}

function normalizeGameplayFields(desc: AuthoringCardDesc | undefined): string {
  if (!desc) return "";
  const copy: Record<string, unknown> = { ...desc };
  delete copy.id;
  delete copy.art;
  return JSON.stringify(copy);
}

function parseIsoTimestamp(iso: string | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function sha256Base64(b64: string | null | undefined): string | undefined {
  if (!b64) return undefined;
  try {
    return createHash("sha256").update(Buffer.from(b64, "base64")).digest("hex");
  } catch {
    return undefined;
  }
}

function extractArtHash(named: string | undefined): string | undefined {
  if (!named) return undefined;
  const m = named.match(/\/art\/([a-f0-9]{64})\.(?:png|webp|aseprite|ase)$/i);
  return m ? m[1].toLowerCase() : undefined;
}

function normalizeArtFields(desc: AuthoringCardDesc | undefined): string {
  const art = desc?.art;
  if (!art) return "";
  return JSON.stringify({
    sprite: art.sprite ?? null,
    cardSprite: art.cardSprite ?? null,
    battlefieldSprite: art.battlefieldSprite ?? null,
    battlefieldCardSprite: art.battlefieldCardSprite ?? null,
    spriteShadow: art.spriteShadow ?? null,
    cardLayoutJson: art.cardLayoutJson ?? null,
    statusIcon: art.statusIcon ?? null,
  });
}

function spriteThumbnail(named: string | undefined): string | undefined {
  if (!named) return undefined;
  if (/^\/art\/[a-f0-9]{64}\.(?:png|webp)$/i.test(named) || named.startsWith("/api/authoring/uploads?")) {
    return named;
  }
  const ase = named.match(/^\/art\/([a-f0-9]{64})\.(?:aseprite|ase)$/i);
  if (ase) return `/art/${ase[1]}.webp`;
  return undefined;
}

export function normalizePendingChangesState(params: {
  projectId: string;
  threadId?: string | null;
  revisionId?: string | null;
  items: PendingChangeItem[];
}): NormalizedAuthoringPendingChangesState {
  const normalizedItems: NormalizedAuthoringPendingChangeItem[] = params.items.map((item) => ({
    id: item.id,
    cardKey: item.cardKey,
    title: item.title,
    category: item.category,
    summary: item.summary,
    thumbnailUrl: item.thumbnailUrl ?? null,
    cardDescJson: item.cardDesc ? JSON.stringify(item.cardDesc) : null,
    proposalSource: item.proposalSource ?? null,
    bespritedVersionId: item.bespritedVersionId ?? null,
    effectHierarchyJson: item.effectHierarchyJson ?? null,
    messageId: item.messageId ?? null,
    toolCallId: item.toolCallId ?? null,
  }));
  return {
    id: `${params.projectId}:${params.threadId || "default"}`,
    projectId: params.projectId,
    threadId: params.threadId ?? null,
    revisionId: params.revisionId ?? null,
    count: normalizedItems.length,
    items: normalizedItems,
  };
}

export async function computePendingChanges(params: {
  gqlClient: AuthoringGraphQLDataClient;
  userSub: string;
  accessToken: string;
  projectId: string;
  threadId?: string;
}): Promise<{
  revisionId: string | null;
  items: PendingChangeItem[];
  badges: Record<string, ArtVariationBadgeEntry>;
}> {
  const { gqlClient, userSub, accessToken, projectId, threadId } = params;
  const [project, savedContent, threadRows] = await Promise.all([
    gqlClient.getProject(projectId),
    gqlClient.listSavedContent().catch(() => ({
      projects: [],
      editableCards: [],
      publishedCards: [],
      decks: [],
    })),
    threadId ? gqlClient.getThreadMessages(threadId).catch(() => []) : Promise.resolve([]),
  ]);

  if (!project?.headRevision) {
    return { revisionId: null, items: [], badges: {} };
  }

  const cardsMap = project.headRevision.cardsMap ?? {};
  const headCreatedAtMs = parseIsoTimestamp(project.headRevision.createdAt);
  const projectCardPrefix = `${project.ownerSub}_${projectId}_`;
  const publishedByKey = new Map<string, AuthoringCardDesc>();
  for (const pub of savedContent.publishedCards ?? []) {
    if (pub.cardId?.startsWith(projectCardPrefix)) {
      const strippedKey = pub.cardId.slice(projectCardPrefix.length);
      if (strippedKey && !publishedByKey.has(strippedKey)) {
        publishedByKey.set(strippedKey, pub.cardDesc);
      }
      continue;
    }
    if (pub.editableCardId && !publishedByKey.has(pub.editableCardId)) {
      publishedByKey.set(pub.editableCardId, pub.cardDesc);
    }
    if (pub.cardId && !publishedByKey.has(pub.cardId)) {
      publishedByKey.set(pub.cardId, pub.cardDesc);
    }
  }

  const badges: Record<string, ArtVariationBadgeEntry> = {};
  const allThreads = await gqlClient.listChatThreads(projectId).catch(() => []);
  for (const t of [...allThreads].reverse()) {
    for (const [k, v] of Object.entries(t.generationContextJson?.badges ?? {})) {
      if (v) badges[k.toUpperCase()] = v;
    }
  }
  if (threadId) {
    const thread = await gqlClient.getChatThread(threadId).catch(() => null);
    for (const [k, v] of Object.entries(thread?.generationContextJson?.badges ?? {})) {
      if (v) badges[k.toUpperCase()] = v;
    }
  }

  const pendingArtByCard = new Map<
    string,
    { source: string; messageId: string; toolCallId: string; thumb?: string }
  >();
  const pendingVfxByCard = new Map<
    string,
    { hierarchyJson: string; messageId: string; toolCallId: string }
  >();

  for (const row of threadRows) {
    if (row.role !== "assistant" || !Array.isArray(row.partsJson)) continue;
    const rowCreatedAtMs = parseIsoTimestamp(row.createdAt);
    const isOlderThanHead =
      headCreatedAtMs > 0 && rowCreatedAtMs > 0 && rowCreatedAtMs + 2000 < headCreatedAtMs;
    for (const rawPart of row.partsJson) {
      if (!rawPart || typeof rawPart !== "object") continue;
      const part = rawPart as Record<string, unknown>;
      if (part.type !== "tool-result") continue;
      const toolCallId = typeof part.toolCallId === "string" ? part.toolCallId : "";
      const out = (part.output ?? {}) as Record<string, unknown>;
      const data = { ...out, ...(out.structured as Record<string, unknown> | undefined) };

      if (data.kind === "data-artworkConfirmation") {
        const change = data.change as
          | { operation?: string; assignments?: Array<{ cardKey?: string; source?: string }> }
          | undefined;
        if (change?.operation === "assign" && Array.isArray(change.assignments)) {
          for (const a of change.assignments) {
            if (!a.cardKey || !a.source || !cardsMap[a.cardKey]) continue;
            const badgeEntry = badges[a.source.toUpperCase()];
            const currentEntry = cardsMap[a.cardKey];
            const sourceHash = badgeEntry?.sha256?.toLowerCase() ?? extractArtHash(a.source);
            const currentHash =
              currentEntry?.artHash?.toLowerCase() ??
              extractArtHash(currentEntry?.cardDesc?.art?.sprite?.named);
            if (sourceHash && currentHash === sourceHash) continue;
            if (isOlderThanHead && currentHash) continue;
            pendingArtByCard.set(a.cardKey, {
              source: a.source,
              messageId: row.id,
              toolCallId,
              thumb: badgeEntry?.artUrl || spriteThumbnail(a.source),
            });
          }
        }
      } else if (data.kind === "data-effectProposal" && typeof data.cardKey === "string") {
        const proposal = data.particleHierarchySpec ? undefined : artworkProposal(data);
        const effect = proposal && proposedEffect(data, proposal.change);
        if (
          effect &&
          (proposal.baseRevisionId !== project.headRevision.id ||
            part.toolName !== "build_spell_vfx" ||
            effect.source !==
              "particle effect " +
                createHash("sha256").update(effect.hierarchy).digest("hex").slice(0, 12))
        ) {
          continue;
        }
        const hierarchyJson =
          effect?.hierarchy ??
          (data.particleHierarchySpec && JSON.stringify(data.particleHierarchySpec));
        if (typeof hierarchyJson === "string" && cardsMap[data.cardKey]) {
          const currentVfx = cardsMap[data.cardKey].cardDesc?.art?.particleHierarchyJson;
          if (currentVfx !== hierarchyJson && !(isOlderThanHead && currentVfx)) {
            pendingVfxByCard.set(data.cardKey, {
              hierarchyJson,
              messageId: row.id,
              toolCallId,
            });
          }
        }
      }
    }
  }

  const items: PendingChangeItem[] = [];

  await Promise.all(
    Object.entries(cardsMap).map(async ([cardKey, entry]) => {
      const title = entry.cardDesc?.name || humanizeArtifactTitle(cardKey);
      const aseVersions = await listBespritedArtifactVersions({
        userSub,
        accessToken,
        projectId,
        artifactNameOrPath: `${cardKey}.aseprite`,
      });
      const latestAse = aseVersions[0];
      const currentAseSha = sha256Base64(entry.asepriteBase64);
      const latestAseMs = parseIsoTimestamp(latestAse?.createdAt);
      const aseAlreadyApplied =
        Boolean(latestAse) &&
        (entry.artHash === latestAse.sha256 ||
          (currentAseSha !== undefined && currentAseSha === latestAse.sha256));
      const aseOlderThanCurrentArt =
        headCreatedAtMs > 0 &&
        latestAseMs > 0 &&
        latestAseMs + 2000 < headCreatedAtMs &&
        Boolean(entry.artHash || entry.cardDesc?.art?.sprite?.named);
      if (latestAse && !aseAlreadyApplied && !aseOlderThanCurrentArt) {
        items.push({
          id: `besprited:${cardKey}`,
          cardKey,
          title,
          category: "artwork",
          summary:
            latestAse.frameCount > 1
              ? `Edited ${latestAse.frameCount}-frame sprite`
              : "Edited sprite in Besprited",
          thumbnailUrl: latestAse.thumbnailUrl,
          cardDesc: entry.cardDesc,
          bespritedVersionId: latestAse.versionId,
        });
      } else if (pendingArtByCard.has(cardKey)) {
        const prop = pendingArtByCard.get(cardKey)!;
        items.push({
          id: `art:${cardKey}`,
          cardKey,
          title,
          category: "artwork",
          summary: `Assign artwork ${prop.source}`,
          thumbnailUrl: prop.thumb || spriteThumbnail(entry.cardDesc?.art?.sprite?.named),
          cardDesc: entry.cardDesc,
          proposalSource: prop.source,
          messageId: prop.messageId,
          toolCallId: prop.toolCallId,
        });
      }

      if (pendingVfxByCard.has(cardKey)) {
        const vfx = pendingVfxByCard.get(cardKey)!;
        items.push({
          id: `effect:${cardKey}`,
          cardKey,
          title,
          category: "effect",
          summary: "Particle effect proposal",
          thumbnailUrl: spriteThumbnail(entry.cardDesc?.art?.sprite?.named),
          cardDesc: entry.cardDesc,
          effectHierarchyJson: vfx.hierarchyJson,
          messageId: vfx.messageId,
          toolCallId: vfx.toolCallId,
        });
      }

      const published = publishedByKey.get(cardKey);
      if (!published) {
        items.push({
          id: `card:${cardKey}`,
          cardKey,
          title,
          category: "new_card",
          summary: `Unpublished (${summarizeGameplayCard(entry.cardDesc)})`,
          thumbnailUrl: spriteThumbnail(entry.cardDesc?.art?.sprite?.named),
          cardDesc: entry.cardDesc,
        });
      } else {
        const gameplayChanged =
          normalizeGameplayFields(entry.cardDesc) !== normalizeGameplayFields(published);
        const artChanged =
          normalizeArtFields(entry.cardDesc) !== normalizeArtFields(published);
        const vfxChanged =
          (entry.cardDesc?.art?.particleHierarchyJson ?? "") !==
          (published.art?.particleHierarchyJson ?? "");
        if (gameplayChanged || artChanged || vfxChanged) {
          const category = gameplayChanged
            ? "gameplay"
            : vfxChanged
            ? "effect"
            : "artwork";
          const summary = gameplayChanged
            ? `Gameplay changed (${summarizeGameplayCard(entry.cardDesc)})`
            : vfxChanged
            ? "Updated particle effect"
            : "Updated card artwork";
          items.push({
            id: `card:${cardKey}`,
            cardKey,
            title,
            category,
            summary,
            thumbnailUrl: spriteThumbnail(entry.cardDesc?.art?.sprite?.named),
            cardDesc: entry.cardDesc,
          });
        }
      }
    })
  );

  items.sort((a, b) => a.title.localeCompare(b.title, "en") || a.id.localeCompare(b.id, "en"));
  return { revisionId: project.headRevisionId ?? null, items, badges };
}

export async function getAuthoringPendingChangesState(params: {
  auth: ResolvedAuthoringAuth;
  projectId: string;
  threadId?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<NormalizedAuthoringPendingChangesState> {
  return runWithChildSpan(
    "authoring.pending_changes.query",
    { attributes: { "spellsource.project_id": params.projectId } },
    async () => {
      if (!params.projectId) {
        return normalizePendingChangesState({
          projectId: "",
          threadId: params.threadId ?? null,
          revisionId: null,
          items: [],
        });
      }
      const gqlClient = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
      const { revisionId, items } = await computePendingChanges({
        gqlClient,
        userSub: params.auth.userSub,
        accessToken: params.auth.accessToken,
        projectId: params.projectId,
        threadId: params.threadId ?? undefined,
      });
      return normalizePendingChangesState({
        projectId: params.projectId,
        threadId: params.threadId ?? null,
        revisionId,
        items,
      });
    }
  );
}

export async function executePublishAuthoringPendingChanges(params: {
  auth: ResolvedAuthoringAuth;
  projectId: string;
  threadId?: string | null;
  action: "publish_one" | "publish_all";
  itemId?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<{
  state: NormalizedAuthoringPendingChangesState;
  project: NormalizedAuthoringProject | null;
  revisionId: string | null;
  publishedCardKeys: string[];
  errorsJson: string | null;
}> {
  return runWithChildSpan(
    `authoring.pending_changes.${params.action}`,
    { attributes: { "spellsource.project_id": params.projectId } },
    async () => {
      const { auth, projectId, threadId, action, itemId } = params;
      if (auth.isGuest) {
        throw new Error("FORBIDDEN: Sign in with a full Spellsource account to publish changes.");
      }
      const gqlClient = params.gqlClient ?? new AuthoringGraphQLDataClient(auth);

      try {
        const { revisionId: initialRevId, items, badges } = await computePendingChanges({
          gqlClient,
          userSub: auth.userSub,
          accessToken: auth.accessToken,
          projectId,
          threadId: threadId ?? undefined,
        });

        const selected =
          action === "publish_all"
            ? items
            : items.filter((item) => item.id === itemId);

        if (selected.length === 0) {
          const state = normalizePendingChangesState({
            projectId,
            threadId: threadId ?? null,
            revisionId: initialRevId,
            items,
          });
          return {
            state,
            project: null,
            revisionId: initialRevId,
            publishedCardKeys: [],
            errorsJson: null,
          };
        }

        const preparedPatches = new Map<
          string,
          {
            artHash?: string;
            asepriteBase64?: string;
            spriteNamed?: string;
            particleHierarchyJson?: string;
            previousHierarchyJson?: string;
          }
        >();
        const publishKeys = new Set<string>();

        for (const item of selected) {
          publishKeys.add(item.cardKey);
          const acc = preparedPatches.get(item.cardKey) ?? {};

          if (item.bespritedVersionId) {
            const versions = await listBespritedArtifactVersions({
              userSub: auth.userSub,
              accessToken: auth.accessToken,
              projectId,
              artifactNameOrPath: `${item.cardKey}.aseprite`,
            });
            const v = versions[0];
            if (v) {
              const aseBytes = await readBespritedArtifactVersionBytes({
                userSub: auth.userSub,
                accessToken: auth.accessToken,
                asepriteUploadName: v.asepriteUploadName,
              });
              if (aseBytes) {
                const doc = readAsepriteDocument(aseBytes);
                const pngBytes = await sharp(Buffer.from(compositeFrameToRgba(doc, 0)), {
                  raw: { width: doc.width, height: doc.height, channels: 4 },
                })
                  .png()
                  .toBuffer();
                const isAnimated = doc.frames.length > 1;
                const [pngStored, aseStored] = await Promise.all([
                  storeContentAddressedArt(pngBytes),
                  isAnimated ? storeContentAddressedAseprite(aseBytes) : Promise.resolve(undefined),
                ]);
                acc.spriteNamed = aseStored ? aseStored.artUrl : pngStored.artUrl;
                acc.artHash = aseStored ? aseStored.sha256 : pngStored.sha256;
                acc.asepriteBase64 = aseBytes.toString("base64");
                preparedPatches.set(item.cardKey, acc);
              }
            }
          } else if (item.proposalSource) {
            const proposal = badges[item.proposalSource.toUpperCase()];
            const sourceHash = proposal?.sha256 ?? extractArtHash(item.proposalSource);
            let rawBytes: Buffer | undefined = await privateArtBytes(
              { userSub: auth.userSub, accessToken: auth.accessToken },
              proposal?.artUrl ?? item.proposalSource
            ).catch(() => undefined);
            if (!rawBytes?.length && sourceHash) {
              const resolvedUrls = await resolveProjectArt(
                gqlClient,
                auth.userSub,
                projectId,
                [sourceHash],
                threadId ?? undefined,
                auth.accessToken
              ).catch(() => new Map<string, string>());
              const resolvedUrl = resolvedUrls.get(sourceHash.toLowerCase());
              if (resolvedUrl) {
                rawBytes = await privateArtBytes(
                  { userSub: auth.userSub, accessToken: auth.accessToken },
                  resolvedUrl
                ).catch(() => undefined);
              }
              if (!rawBytes?.length) {
                const b64 = await generatedArtBytes(sourceHash).catch(() => "");
                if (b64) rawBytes = Buffer.from(b64, "base64");
              }
            }
            if (rawBytes?.length) {
              const stored = await storeContentAddressedArt(rawBytes);
              acc.artHash = stored.sha256;
              acc.spriteNamed = stored.artUrl;
              preparedPatches.set(item.cardKey, acc);
            }
          } else if (item.effectHierarchyJson) {
            acc.particleHierarchyJson = item.effectHierarchyJson;
            acc.previousHierarchyJson = item.cardDesc?.art?.particleHierarchyJson;
            preparedPatches.set(item.cardKey, acc);
          }
        }

        let targetRevisionId: string | undefined;
        let validPublishKeys: string[] = [];
        for (let attempt = 0; attempt < 2; attempt++) {
          const latestProject = await gqlClient.getProject(projectId);
          if (!latestProject?.headRevision) {
            throw new Error("Project not found.");
          }
          const nextCardsMap: CardsMap = JSON.parse(
            JSON.stringify(latestProject.headRevision.cardsMap ?? {})
          );
          validPublishKeys = [...publishKeys].filter((k) => Boolean(nextCardsMap[k]));
          const patchedKeys: string[] = [];

          for (const [cardKey, patch] of preparedPatches.entries()) {
            const current: AuthoringCardEntry | undefined = nextCardsMap[cardKey];
            if (!current) continue;
            if (
              patch.particleHierarchyJson &&
              current.cardDesc.art?.particleHierarchyJson !== patch.previousHierarchyJson &&
              current.cardDesc.art?.particleHierarchyJson !== patch.particleHierarchyJson
            ) {
              throw new Error(
                "The card's effects changed. Review the latest version before publishing."
              );
            }
            nextCardsMap[cardKey] = {
              ...current,
              ...(patch.artHash ? { artHash: patch.artHash } : {}),
              ...(patch.asepriteBase64 ? { asepriteBase64: patch.asepriteBase64 } : {}),
              cardDesc: {
                ...current.cardDesc,
                art: {
                  ...current.cardDesc.art,
                  ...(patch.spriteNamed
                    ? {
                        sprite: {
                          ...current.cardDesc.art?.sprite,
                          named: patch.spriteNamed,
                        },
                      }
                    : {}),
                  ...(patch.particleHierarchyJson
                    ? { particleHierarchyJson: patch.particleHierarchyJson }
                    : {}),
                },
              },
            };
            patchedKeys.push(cardKey);
          }

          if (patchedKeys.length === 0) {
            targetRevisionId = latestProject.headRevisionId;
            break;
          }

          const committed = await gqlClient.commitProjectPatch({
            projectId,
            expectedBaseRevisionId: latestProject.headRevisionId,
            patches: patchedKeys.map((key) => ({
              op: "replace" as const,
              path: `/cards_map/${escapeJsonPointer(key)}`,
              value: nextCardsMap[key],
            })),
            proposedCardsMap: nextCardsMap,
            source: "CHAT_TOOL",
            summary:
              patchedKeys.length === 1
                ? `Applied pending changes to ${patchedKeys[0]}`
                : `Applied pending changes to ${patchedKeys.length} cards`,
          });
          if (committed.ok) {
            targetRevisionId = committed.revision.id;
            break;
          }
          if (attempt === 1) {
            throw new Error("Project changed concurrently; please retry.");
          }
        }

        if (validPublishKeys.length === 0) {
          const emptyState = normalizePendingChangesState({
            projectId,
            threadId: threadId ?? null,
            revisionId: targetRevisionId ?? null,
            items: [],
          });
          return {
            state: emptyState,
            project: null,
            revisionId: targetRevisionId ?? null,
            publishedCardKeys: [],
            errorsJson: null,
          };
        }

        const publishedRes = await gqlClient.publishProjectCards({
          projectId,
          cardKeys: validPublishKeys,
        });
        const errorEntries = Object.entries(publishedRes.errors ?? {});
        if (errorEntries.length > 0 && publishedRes.publishedCards.length === 0) {
          const firstMsg = errorEntries
            .map(([k, errs]) => `${k}: ${errs.join("; ")}`)
            .join(" | ");
          throw new Error(firstMsg || "Could not publish selected cards.");
        }

        const refreshed = await computePendingChanges({
          gqlClient,
          userSub: auth.userSub,
          accessToken: auth.accessToken,
          projectId,
          threadId: threadId ?? undefined,
        });
        const state = normalizePendingChangesState({
          projectId,
          threadId: threadId ?? null,
          revisionId: refreshed.revisionId ?? targetRevisionId ?? null,
          items: refreshed.items,
        });
        const project = await broadcastProjectRefresh({
          gqlClient,
          projectId,
          type: "PENDING_CHANGES_UPDATED",
          threadId: threadId ?? null,
          actorSub: auth.userSub,
          pendingChanges: state,
        });

        return {
          state,
          project,
          revisionId: targetRevisionId ?? null,
          publishedCardKeys: publishedRes.publishedCards.map(
            (c) => c.editableCardId || c.cardId
          ),
          errorsJson:
            errorEntries.length > 0 ? JSON.stringify(publishedRes.errors) : null,
        };
      } catch (err) {
        recordFailure(err);
        throw err instanceof Error ? err : new Error("Could not publish pending changes.");
      }
    }
  );
}
