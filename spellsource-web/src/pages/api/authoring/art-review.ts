import {recordFailure} from "../../../server/telemetry/tracing";
import { resolveProjectArt } from "../../../server/authoring/project-art";
import {
  readWorkshopArtifact,
  readWorkshopArtifactInputSchema,
} from "../../../server/authoring/workshop-artifact-tools";
import { uploadedFile } from "../../../lib/authoring-uploads";
import type { NextApiRequest, NextApiResponse } from "next";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { assignCardArt, contentAddressedArtHash } from "../../../lib/assigned-card-art";
import { escapeJsonPointerSegment } from "../../../server/authoring/core/rfc6902-patch";
import { VfxValidationError } from "../../../server/authoring/vfx-save";
import { artworkProposal, proposedEffect } from "../../../lib/authoring-artwork-proposal";
import { reviewItems, type ArtReview } from "../../../lib/authoring-art-review";
import redis from "../../../lib/redis-client";
import { prepareAssignedArt } from "../../../server/authoring/art-proposals";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { requireAuthoringApiAuth } from "../../../server/authoring/request-auth";

const request = z.object({
  projectId: z.string().uuid(),
  threadId: z.string().uuid(),
  revision: z.string().uuid(),
  action: z.enum(["read", "stage", "discard", "finalize", "apply"]),
  id: z.string().uuid().optional(),
  artifact: readWorkshopArtifactInputSchema.optional(),
  cardKey: z.string().min(1).max(256).optional(),
  proposal: z.string().min(1).max(200).optional(),
});
const lifetime = 3600;
export default async function artReview(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const auth = await requireAuthoringApiAuth(req, res, { allowedMethods: ["POST"] });
  if (!auth) return;
  const input = request.safeParse(req.body);
  if (!input.success || !req.headers["content-type"]?.startsWith("application/json"))
    return res.status(400).end();
  const { action, projectId, threadId, revision, id, proposal, artifact, cardKey } = input.data;
  const key = "workshop:art-review:" + JSON.stringify([auth.userSub, projectId, threadId]);
  const conflict = () =>
    res.status(409).json({ error: "The project or preview changed. Reload before reviewing artwork." });
  try {
    const raw = await redis.get(key);
    if (!raw && action === "read") return res.json({ review: null });
    const prior: ArtReview | null = raw && JSON.parse(raw);
    if (action !== "read" && prior?.id !== id)
      return artifact && prior
        ? res.status(409).json({ error: "Finalize or discard the current preview before starting another." })
        : conflict();
    const clear = () =>
      redis.eval(
        "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end return 0",
        1,
        key,
        raw!
      );
    if (action === "discard") {
      if (!prior || !(await clear())) return conflict();
      return res.json({ review: null });
    }
    const client = new AuthoringGraphQLDataClient(auth);
    const thread = await client.getChatThread(threadId);
    if (!thread || thread.projectId !== projectId || thread.isArchived || thread.createdBySub !== auth.userSub)
      return res.status(403).end();
    const commit = async (cardsMap: Parameters<typeof reviewItems>[1], items: ArtReview["items"]) => {
      const cards = { ...cardsMap };
      for (const { cardKey, hash } of items) cards[cardKey] = assignCardArt(cards[cardKey], hash);
      for (const { hash, url } of items) await prepareAssignedArt(auth, url, hash);
      const saved = await client.commitProjectPatch({
        projectId,
        expectedBaseRevisionId: revision,
        patches: [],
        proposedCardsMap: cards,
        source: "USER_EDIT",
        summary: "Assigned " + items.length + " reviewed illustrations",
      });
      if (!saved.ok) return conflict();
      return res.json({ review: null, revision: saved.revision });
    };
    const stage = async (items: ArtReview["items"], source: string) => {
      const review: ArtReview = {
        id: randomUUID(),
        revision,
        proposal: source,
        items,
        expires: Date.now() + lifetime * 1000,
      };
      const staged = await redis.eval(
        `if (redis.call('get',KEYS[1]) or '')~=ARGV[1] then return 0 end
        redis.call('set',KEYS[1],ARGV[2],'EX',ARGV[3]) return 1`,
        1,
        key,
        raw ?? "",
        JSON.stringify(review),
        lifetime
      );
      return staged ? res.json({ review }) : conflict();
    };
    if (action === "stage" && artifact && cardKey) {
      const selected = await readWorkshopArtifact(client, auth.userSub, artifact);
      const url = selected?.detail.url;
      if (
        selected?.artifact.projectId !== projectId ||
        selected.artifact.kind !== "Artwork" ||
        typeof url !== "string"
      )
        return res.status(404).end();
      const hash = contentAddressedArtHash(url) ?? uploadedFile(url)?.name.slice(0, 64);
      const project = await client.getSharedCardPreview({ projectId, cardKey });
      if (
        !hash ||
        !project?.canEditProject ||
        project.headRevisionId !== revision ||
        !Object.hasOwn(project.cardsMap, cardKey)
      )
        return conflict();
      return stage(
        [{ cardKey, name: project.cardsMap[cardKey].cardDesc.name || cardKey, hash, url }],
        "artifact/" + artifact.toolCallId
      );
    }
    if (action === "apply" && (prior || !proposal)) return conflict();
    if ((action === "stage" || action === "apply") && proposal) {
      const { allAuthoringChatMessages } = await client.executeGraphQL<{
        allAuthoringChatMessages: {
          nodes: Array<{
            status: string;
            role: string;
            authorSub: string;
            partsJson: Array<{ type: string; toolName?: string; toolCallId?: string; output?: unknown }>;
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
      if (row?.role !== "assistant" || row.status !== "COMPLETE" || row.authorSub !== auth.userSub)
        return conflict();
      const parts = row.partsJson.slice(row.partsJson.findLastIndex((p) => p.type === "data-followUp") + 1);
      const part = parts.find((p) => p.type === "tool-result" && p.toolCallId === proposal);
      const output = part?.output as {baseRevisionId?: string} | undefined;
      if ((action === "apply" || output?.baseRevisionId) && output?.baseRevisionId !== revision) return conflict();
      const change = artworkProposal(output, proposal)?.change;
      if (change?.operation !== "assign") return conflict();
      const project = await client.getSharedCardPreview({ projectId, cardKey: change.assignments[0].cardKey });
      if (!project?.canEditProject || project.headRevisionId !== revision) return conflict();
      // Like an illustration, apply exactly what this owner reviewed. Only the stored
      // tool result supplies the bytes and target. Never replay the agent or its workspace.
      const effect = proposedEffect(output, change);
      if (effect) {
        const {cardKey, hierarchy, source} = effect;
        if (action !== "apply" || part?.toolName !== "build_spell_vfx" ||
            !Object.hasOwn(project.cardsMap, cardKey) ||
            source !== "particle effect " + createHash("sha256").update(hierarchy).digest("hex").slice(0, 12)) {
          return conflict();
        }
        const entry = project.cardsMap[cardKey];
        const desc = entry.cardDesc;
        // commitProjectPatch runs validateVfxPatches, including Luau compilation, before writing.
        const saved = await client.commitProjectPatch({
          projectId, expectedBaseRevisionId: revision, source: "USER_EDIT",
          patches: [{
            op: "replace", path: "/cards_map/" + escapeJsonPointerSegment(cardKey),
            value: {...entry, cardDesc: {...desc, art: {...desc.art, particleHierarchyJson: hierarchy}}},
          }],
          summary: "Applied reviewed effect to " + cardKey,
        });
        if (!saved.ok) return conflict();
        return res.json({review: null, revision: saved.revision});
      }
      const items = reviewItems(
        change,
        project.cardsMap,
        thread.generationContextJson?.badges ?? {},
        auth.userSub
      );
      if (!items)
        return res
          .status(422)
          .json({ error: "Preview requires saved cards and one available illustration per card." });
      const unresolved = change.assignments.flatMap(({ source }) => contentAddressedArtHash(source) ?? []);
      const urls = await resolveProjectArt(
        client,
        auth.userSub,
        projectId,
        unresolved,
        threadId,
        auth.accessToken
      );
      for (const item of items) item.url = urls.get(item.hash) ?? item.url;
      // Compare-and-swap on the proposal revision also protects concurrent clicks.
      if (action === "apply") return await commit(project.cardsMap, items);
      return stage(items, proposal);
    }
    if (!prior) return conflict();
    const project = await client.getSharedCardPreview({ projectId, cardKey: prior.items[0].cardKey });
    if (!project?.canEditProject || project.headRevisionId !== prior.revision) {
      await clear();
      return action === "read" ? res.json({ review: null }) : conflict();
    }
    if (prior.revision !== revision) return conflict();
    if (action === "read") return res.json({ review: prior });
    if (action !== "finalize") return res.status(400).end();
    if (!(await clear())) return conflict();
    try {
      return await commit(project.cardsMap, prior.items);
    } catch (error) {
      const ttl = prior.expires - Date.now();
      if (ttl > 0) await redis.set(key, raw!, "PX", ttl, "NX");
      throw error;
    }
  } catch (err) {
    if (err instanceof VfxValidationError) {
      return res.status(422).json({error: "This effect no longer passes validation. Render a new preview before applying it."});
    }
    recordFailure(err);
    if (err instanceof Error && /Artwork unavailable/i.test(err.message)) {
      return res.status(422).json({ error: "Artwork unavailable." });
    }
    return res.status(503).json({ error: "Artwork review is unavailable. Try again." });
  }
}
