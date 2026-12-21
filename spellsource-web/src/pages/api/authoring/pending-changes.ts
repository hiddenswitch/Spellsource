import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import type {
  ArtVariationBadgeEntry,
  AuthoringCardDesc,
  AuthoringCardEntry,
  CardsMap,
} from "../../../lib/authoring-types";
import {
  storeContentAddressedArt,
  storeContentAddressedAseprite,
} from "../../../lib/s3-storage";
import { privateArtBytes } from "../../../server/authoring/art-proposals";
import {
  humanizeArtifactTitle,
  listBespritedArtifactVersions,
  readBespritedArtifactVersionBytes,
} from "../../../server/authoring/besprited-diff-webp";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { generatedArtBytes } from "../../../server/authoring/project-art";
import { queryText, requireAuthoringGqlContext } from "../../../server/authoring/request-auth";
import sharp from "sharp";
import { compositeFrameToRgba, readAsepriteDocument } from "../../../lib/aseprite-codec";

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

const postSchema = z.object({
  projectId: z.string().min(1),
  threadId: z.string().optional(),
  action: z.enum(["publish_one", "publish_all"]),
  itemId: z.string().optional(),
});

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

function spriteThumbnail(named: string | undefined): string | undefined {
  if (!named) return undefined;
  if (/^\/art\/[a-f0-9]{64}\.(?:png|webp)$/i.test(named) || named.startsWith("/api/authoring/uploads?")) {
    return named;
  }
  const ase = named.match(/^\/art\/([a-f0-9]{64})\.(?:aseprite|ase)$/i);
  if (ase) return `/art/${ase[1]}.webp`;
  return undefined;
}

async function computePendingChanges(params: {
  gqlClient: AuthoringGraphQLDataClient;
  userSub: string;
  accessToken: string;
  projectId: string;
  threadId?: string;
}): Promise<{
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
    return { items: [], badges: {} };
  }

  const cardsMap = project.headRevision.cardsMap ?? {};
  const publishedByKey = new Map<string, AuthoringCardDesc>();
  for (const pub of savedContent.publishedCards ?? []) {
    if (pub.editableCardId) {
      publishedByKey.set(pub.editableCardId, pub.cardDesc);
    }
    if (pub.cardId) {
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

  // 1. Collect latest unapplied artwork / effect proposals from thread messages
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
            if (badgeEntry && currentEntry?.artHash === badgeEntry.sha256) continue;
            pendingArtByCard.set(a.cardKey, {
              source: a.source,
              messageId: row.id,
              toolCallId,
              thumb: badgeEntry?.artUrl,
            });
          }
        }
      } else if (data.kind === "data-effectProposal" && typeof data.cardKey === "string") {
        const spec = data.particleHierarchySpec;
        if (spec && cardsMap[data.cardKey]) {
          const hierarchyJson = JSON.stringify(spec);
          if (cardsMap[data.cardKey].cardDesc?.art?.particleHierarchyJson !== hierarchyJson) {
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

  // 2. Check each project card for pending Besprited sprite edits, proposals, and unpublished gameplay/art diffs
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
      if (latestAse && entry.artHash !== latestAse.sha256) {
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
          (entry.cardDesc?.art?.sprite?.named ?? "") !== (published.art?.sprite?.named ?? "");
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
  return { items, badges };
}

export default async function pendingChangesHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const ctx = await requireAuthoringGqlContext(req, res);
  if (!ctx) return;
  const { auth, gqlClient } = ctx;

  if (req.method === "GET") {
    const targetProject = queryText(req, "projectId");
    const targetThread = queryText(req, "threadId") || undefined;
    if (!targetProject) {
      return res.status(200).json({ ok: true, items: [] });
    }
    try {
      const { items } = await computePendingChanges({
        gqlClient,
        userSub: auth.userSub,
        accessToken: auth.accessToken,
        projectId: targetProject,
        threadId: targetThread,
      });
      return res.status(200).json({ ok: true, items });
    } catch (err) {
      return res
        .status(500)
        .json({ error: err instanceof Error ? err.message : "Could not load pending changes." });
    }
  }

  const parsed = postSchema.safeParse(
    typeof req.body === "string" ? JSON.parse(req.body) : req.body
  );
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid pending changes request." });
  }

  const { projectId, threadId, action, itemId } = parsed.data;
  try {
    const project = await gqlClient.getProject(projectId);
    if (!project?.headRevision) {
      return res.status(404).json({ error: "Project not found." });
    }

    const { items, badges } = await computePendingChanges({
      gqlClient,
      userSub: auth.userSub,
      accessToken: auth.accessToken,
      projectId,
      threadId,
    });

    const selected =
      action === "publish_all"
        ? items
        : items.filter((item) => item.id === itemId);

    if (selected.length === 0) {
      return res.status(200).json({ ok: true, publishedCardKeys: [], items });
    }

    const nextCardsMap: CardsMap = JSON.parse(
      JSON.stringify(project.headRevision.cardsMap ?? {})
    );
    const patchedKeys = new Set<string>();
    const publishKeys = new Set<string>();

    for (const item of selected) {
      const existing: AuthoringCardEntry | undefined = nextCardsMap[item.cardKey];
      if (!existing) continue;
      publishKeys.add(item.cardKey);

      if (item.bespritedVersionId) {
        const versions = await listBespritedArtifactVersions({
          userSub: auth.userSub,
          accessToken: auth.accessToken,
          projectId,
          artifactNameOrPath: `${item.cardKey}.aseprite`,
        });
        const v = versions.find((entry) => entry.versionId === item.bespritedVersionId) ?? versions[0];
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
            const assignedUrl = aseStored ? aseStored.artUrl : pngStored.artUrl;
            const assignedHash = aseStored ? aseStored.sha256 : pngStored.sha256;
            nextCardsMap[item.cardKey] = {
              ...existing,
              artHash: assignedHash,
              asepriteBase64: aseBytes.toString("base64"),
              cardDesc: {
                ...existing.cardDesc,
                art: {
                  ...existing.cardDesc.art,
                  sprite: {
                    ...existing.cardDesc.art?.sprite,
                    named: assignedUrl,
                  },
                },
              },
            };
            patchedKeys.add(item.cardKey);
          }
        }
      } else if (item.proposalSource) {
        const proposal = badges[item.proposalSource.toUpperCase()];
        const rawBytes =
          (await privateArtBytes(
            { userSub: auth.userSub, accessToken: auth.accessToken },
            proposal?.artUrl ?? item.proposalSource
          )) ??
          (proposal
            ? Buffer.from(await generatedArtBytes(proposal.sha256), "base64")
            : undefined);
        if (rawBytes?.length) {
          const stored = await storeContentAddressedArt(rawBytes);
          nextCardsMap[item.cardKey] = {
            ...nextCardsMap[item.cardKey],
            artHash: stored.sha256,
            cardDesc: {
              ...nextCardsMap[item.cardKey].cardDesc,
              art: {
                ...nextCardsMap[item.cardKey].cardDesc.art,
                sprite: {
                  ...nextCardsMap[item.cardKey].cardDesc.art?.sprite,
                  named: stored.artUrl,
                },
              },
            },
          };
          patchedKeys.add(item.cardKey);
        }
      } else if (item.effectHierarchyJson) {
        nextCardsMap[item.cardKey] = {
          ...nextCardsMap[item.cardKey],
          cardDesc: {
            ...nextCardsMap[item.cardKey].cardDesc,
            art: {
              ...nextCardsMap[item.cardKey].cardDesc.art,
              particleHierarchyJson: item.effectHierarchyJson,
            },
          },
        };
        patchedKeys.add(item.cardKey);
      }
    }

    let targetRevisionId = project.headRevisionId;
    if (patchedKeys.size > 0) {
      const committed = await gqlClient.commitProjectPatch({
        projectId,
        expectedBaseRevisionId: project.headRevisionId,
        patches: [...patchedKeys].map((key) => ({
          op: "replace" as const,
          path: `/cards_map/${escapeJsonPointer(key)}`,
          value: nextCardsMap[key],
        })),
        proposedCardsMap: nextCardsMap,
        source: "CHAT_TOOL",
        summary:
          patchedKeys.size === 1
            ? `Applied pending changes to ${[...patchedKeys][0]}`
            : `Applied pending changes to ${patchedKeys.size} cards`,
      });
      if (!committed.ok) {
        return res.status(409).json({ error: "Project changed concurrently; please retry." });
      }
      targetRevisionId = committed.revision.id;
    }

    const publishedRes = await gqlClient.publishProjectCards({
      projectId,
      cardKeys: [...publishKeys],
      revisionId: targetRevisionId,
    });

    const refreshed = await computePendingChanges({
      gqlClient,
      userSub: auth.userSub,
      accessToken: auth.accessToken,
      projectId,
      threadId,
    });

    return res.status(200).json({
      ok: true,
      revisionId: targetRevisionId,
      publishedCardKeys: publishedRes.publishedCards.map((c) => c.editableCardId || c.cardId),
      errors: publishedRes.errors,
      items: refreshed.items,
    });
  } catch (err) {
    return res
      .status(500)
      .json({ error: err instanceof Error ? err.message : "Could not publish pending changes." });
  }
}
