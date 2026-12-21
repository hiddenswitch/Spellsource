import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import type { AuthoringCardEntry, CardsMap } from "../../../lib/authoring-types";
import {
  humanizeArtifactTitle,
  listBespritedArtifactVersions,
  readBespritedArtifactVersionBytes,
  recordBespritedArtifactVersion,
} from "../../../server/authoring/besprited-diff-webp";
import { queryText, requireAuthoringGqlContext } from "../../../server/authoring/request-auth";
import { KubernetesAuthoringSandboxClient } from "../../../server/authoring/k8s-sandbox-client";
import {
  callSandboxBespritedMcp,
  toSandboxWorkspaceAsepritePath,
} from "../../../server/authoring/sandbox-besprited-client";
import { userUploadStore } from "../../../server/authoring/user-files";

export interface ArtifactVersionRecord {
  id: string;
  source: "besprited" | "revision";
  title: string;
  summary: string;
  createdAt: string;
  thumbnailUrl?: string;
  revisionNumber?: number;
  isCurrent: boolean;
}

const revertSchema = z.object({
  projectId: z.string().min(1),
  versionId: z.string().min(1),
  kind: z.string().optional(),
  cardKey: z.string().optional(),
  filePath: z.string().optional(),
});

function escapeJsonPointer(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

function cardFingerprint(entry: AuthoringCardEntry | undefined, kind?: string): string {
  if (!entry) return "";
  if (kind === "Effect") {
    return entry.cardDesc?.art?.particleHierarchyJson ?? "";
  }
  if (kind === "Script") {
    return JSON.stringify(entry.scriptModule ?? null);
  }
  return JSON.stringify({
    cardDesc: entry.cardDesc,
    artHash: entry.artHash,
    scriptModule: entry.scriptModule,
  });
}

function cardThumbnail(entry: AuthoringCardEntry | undefined): string | undefined {
  const named = entry?.cardDesc?.art?.sprite?.named;
  if (!named) return undefined;
  if (/^\/art\/[a-f0-9]{64}\.(?:png|webp)$/i.test(named) || named.startsWith("/api/authoring/uploads?")) {
    return named;
  }
  const ase = named.match(/^\/art\/([a-f0-9]{64})\.(?:aseprite|ase)$/i);
  if (ase) return `/art/${ase[1]}.webp`;
  return undefined;
}

export default async function artifactHistoryHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const ctx = await requireAuthoringGqlContext(req, res);
  if (!ctx) return;
  const { auth, gqlClient } = ctx;

  if (req.method === "GET") {
    const projectId = queryText(req, "projectId");
    const cardKey = queryText(req, "cardKey");
    const filePath = queryText(req, "filePath");
    const kind = queryText(req, "kind");

    if (!projectId) {
      return res.status(400).json({ error: "projectId is required." });
    }
    const project = await gqlClient.getProject(projectId);
    if (!project) {
      return res.status(404).json({ error: "Project not found." });
    }

    const versions: ArtifactVersionRecord[] = [];
    const targetSlug = filePath || (cardKey && (kind === "Artwork" || !kind) ? `${cardKey}.aseprite` : "");

    if (targetSlug) {
      const aseVersions = await listBespritedArtifactVersions({
        userSub: auth.userSub,
        accessToken: auth.accessToken,
        projectId,
        artifactNameOrPath: targetSlug,
      });
      for (const [idx, v] of aseVersions.entries()) {
        versions.push({
          id: v.versionId,
          source: "besprited",
          title: v.title,
          summary: v.summary,
          createdAt: v.createdAt,
          thumbnailUrl: v.thumbnailUrl,
          isCurrent: idx === 0,
        });
      }
    }

    if (cardKey && cardKey !== "active") {
      const revisions = [...(project.revisions ?? [])].sort(
        (a, b) => (a.revisionNumber ?? 0) - (b.revisionNumber ?? 0)
      );
      let prevFp = "";
      const cardRevs: ArtifactVersionRecord[] = [];
      for (const rev of revisions) {
        const entry = rev.cardsMap?.[cardKey];
        const fp = cardFingerprint(entry, kind);
        if (!entry || fp === prevFp) continue;
        prevFp = fp;
        cardRevs.push({
          id: `rev_${rev.id}`,
          source: "revision",
          title: entry.cardDesc?.name || humanizeArtifactTitle(cardKey),
          summary: rev.summary || `Revision ${rev.revisionNumber}`,
          createdAt: rev.createdAt,
          thumbnailUrl: cardThumbnail(entry),
          revisionNumber: rev.revisionNumber,
          isCurrent: rev.id === project.headRevisionId,
        });
      }
      cardRevs.reverse();
      if (cardRevs.length > 0 && !cardRevs.some((r) => r.isCurrent)) {
        cardRevs[0].isCurrent = true;
      }
      versions.push(...cardRevs);
    }

    return res.status(200).json({ ok: true, versions });
  }

  const parsed = revertSchema.safeParse(
    typeof req.body === "string" ? JSON.parse(req.body) : req.body
  );
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid artifact revert request." });
  }

  const { projectId, versionId, kind, cardKey, filePath } = parsed.data;
  const project = await gqlClient.getProject(projectId);
  if (!project?.headRevision) {
    return res.status(404).json({ error: "Project not found." });
  }

  if (versionId.startsWith("ase_")) {
    const slugSource = filePath || (cardKey ? `${cardKey}.aseprite` : "sprite.aseprite");
    const versions = await listBespritedArtifactVersions({
      userSub: auth.userSub,
      accessToken: auth.accessToken,
      projectId,
      artifactNameOrPath: slugSource,
    });
    const target = versions.find((v) => v.versionId === versionId);
    if (!target) {
      return res.status(404).json({ error: "Sprite version not found." });
    }
    const aseBytes = await readBespritedArtifactVersionBytes({
      userSub: auth.userSub,
      accessToken: auth.accessToken,
      asepriteUploadName: target.asepriteUploadName,
    });
    if (!aseBytes) {
      return res.status(404).json({ error: "Stored sprite bytes unavailable." });
    }

    const { artifactName, workspacePath } = toSandboxWorkspaceAsepritePath(slugSource);
    const store = userUploadStore(auth.userSub, auth.accessToken);
    try {
      await store.putNamedArtifact(artifactName, aseBytes, "application/octet-stream");
    } finally {
      store.close();
    }

    const sandboxClient = new KubernetesAuthoringSandboxClient({
      userSub: auth.userSub,
      projectId,
    });
    await callSandboxBespritedMcp({
      userSub: auth.userSub,
      projectId,
      sandboxClient,
      toolName: "besprited_open",
      toolArguments: { filePath: workspacePath },
      workspaceFilePath: workspacePath,
      seedAsepriteBytes: aseBytes,
      overwriteSeed: true,
    }).catch(() => undefined);

    const recorded = await recordBespritedArtifactVersion({
      userSub: auth.userSub,
      accessToken: auth.accessToken,
      projectId,
      artifactNameOrPath: workspacePath,
      title: target.title,
      summary: `Reverted to ${new Date(target.createdAt).toLocaleTimeString()}`,
      asepriteBytes: aseBytes,
    });

    return res.status(200).json({
      ok: true,
      revertedSource: "besprited",
      versionId: recorded?.versionId ?? target.versionId,
      thumbnailUrl: recorded?.thumbnailUrl ?? target.thumbnailUrl,
    });
  }

  if (versionId.startsWith("rev_")) {
    const revId = versionId.slice(4);
    const targetRev = (project.revisions ?? []).find((r) => r.id === revId);
    if (!targetRev) {
      return res.status(404).json({ error: "Project revision not found." });
    }
    if (!cardKey || !targetRev.cardsMap?.[cardKey]) {
      return res.status(400).json({ error: "Card not present in the selected revision." });
    }

    const nextCardsMap: CardsMap = JSON.parse(
      JSON.stringify(project.headRevision.cardsMap ?? {})
    );
    const currentEntry = nextCardsMap[cardKey];
    const historicalEntry = JSON.parse(
      JSON.stringify(targetRev.cardsMap[cardKey])
    ) as AuthoringCardEntry;

    if (kind === "Effect" && currentEntry) {
      nextCardsMap[cardKey] = {
        ...currentEntry,
        cardDesc: {
          ...currentEntry.cardDesc,
          art: {
            ...currentEntry.cardDesc.art,
            particleHierarchyJson: historicalEntry.cardDesc?.art?.particleHierarchyJson,
          },
        },
      };
    } else if (kind === "Script" && currentEntry) {
      nextCardsMap[cardKey] = {
        ...currentEntry,
        scriptModule: historicalEntry.scriptModule,
      };
    } else {
      nextCardsMap[cardKey] = historicalEntry;
    }

    const committed = await gqlClient.commitProjectPatch({
      projectId,
      expectedBaseRevisionId: project.headRevisionId,
      patches: [
        {
          op: currentEntry ? "replace" : "add",
          path: `/cards_map/${escapeJsonPointer(cardKey)}`,
          value: nextCardsMap[cardKey],
        },
      ],
      proposedCardsMap: nextCardsMap,
      source: "CHAT_TOOL",
      summary: `Reverted ${historicalEntry.cardDesc?.name || humanizeArtifactTitle(cardKey)} to revision ${targetRev.revisionNumber}`,
    });

    if (!committed.ok) {
      return res.status(409).json({ error: "Project changed concurrently; try again." });
    }

    return res.status(200).json({
      ok: true,
      revertedSource: "revision",
      revisionId: committed.revision.id,
      revisionNumber: committed.revision.revisionNumber,
    });
  }

  return res.status(400).json({ error: "Unsupported version identifier." });
}
