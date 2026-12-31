import {
  artifactKinds,
  messageArtifacts,
  messageUploads,
  type WorkshopArtifact,
  type WorkshopSourceMessage,
} from "../../lib/authoring-artifacts";
import { contentAddressedArtHash } from "../../lib/assigned-card-art";
import type { AuthoringCardEntry, CardsMap } from "../../lib/authoring-types";
import { uploadedFile } from "../../lib/authoring-uploads";
import { encodeIndex, searchEntries } from "../../lib/workshop-search";
import { recordFailure, runWithChildSpan } from "../telemetry/tracing";
import {
  humanizeArtifactTitle,
  listBespritedArtifactVersions,
  readBespritedArtifactVersionBytes,
  recordBespritedArtifactVersion,
} from "./besprited-diff-webp";
import { AuthoringGraphQLDataClient } from "./graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "./k8s-sandbox-client";
import type { ResolvedAuthoringAuth } from "./request-auth";
import {
  callSandboxBespritedMcp,
  toSandboxWorkspaceAsepritePath,
} from "./sandbox-besprited-client";
import { userUploadStore } from "./user-files";
import {
  readWorkshopArtifact,
  readWorkshopArtifactInputSchema,
} from "./workshop-artifact-tools";
import {
  broadcastProjectRefresh,
  type NormalizedAuthoringProject,
} from "./workspace-events";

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

type ArtifactMessageRow = Parameters<typeof messageArtifacts>[0];
type ArtifactMessagePage = {
  nodes: ArtifactMessageRow[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
};

function escapeJsonPointer(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

function cardFingerprint(entry: AuthoringCardEntry | undefined, kind?: string | null): string {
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

export async function queryAuthoringArtifacts(params: {
  auth: ResolvedAuthoringAuth;
  tab?: string | null;
  kinds?: string[] | null;
  after?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<{ items: WorkshopArtifact[]; after: string | null }> {
  return runWithChildSpan("authoring.artifacts.list", {}, async () => {
    const tab = params.tab ?? "artifacts";
    if (tab !== "artifacts" && tab !== "uploads") {
      throw new Error("Invalid artifacts tab.");
    }
    const kindSet = new Set(params.kinds ?? []);
    if (
      kindSet.size > 0 &&
      (tab === "uploads" ||
        [...kindSet].some((k) => !artifactKinds.some((allowed) => allowed === k)))
    ) {
      throw new Error("Unknown artifact type.");
    }
    if (params.after != null && params.after.length > 2048) {
      throw new Error("Invalid cursor.");
    }
    try {
      const client = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
      const isUploads = tab === "uploads";
      const { allAuthoringChatMessages: page } = await client.executeGraphQL<{
        allAuthoringChatMessages: ArtifactMessagePage;
      }>(
        isUploads
          ? `query WorkshopUploadHistory($owner: String!, $after: Cursor) {
              allAuthoringChatMessages(first: 20, after: $after, condition: {authorSub: $owner, role: "user"},
                orderBy: [CREATED_AT_DESC, ID_DESC]) {
                nodes { id authorSub role projectId threadId partsJson }
                pageInfo {hasNextPage endCursor}
              }
            }`
          : `query WorkshopArtifactHistory($after: Cursor) {
              allAuthoringChatMessages(first: 20, after: $after, condition: {role: "assistant"},
                orderBy: [CREATED_AT_DESC, ID_DESC]) {
                nodes { id authorSub role projectId threadId partsJson }
                pageInfo {hasNextPage endCursor}
              }
            }`,
        isUploads
          ? { owner: params.auth.userSub, after: params.after ?? null }
          : { after: params.after ?? null }
      );
      const items = page.nodes.flatMap(isUploads ? messageUploads : messageArtifacts);
      return {
        items: kindSet.size ? items.filter((item) => kindSet.has(item.kind)) : items,
        after: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
      };
    } catch (err) {
      recordFailure(err);
      throw new Error("Could not load artifacts.");
    }
  });
}

export async function queryAuthoringArtifactPreview(params: {
  auth: ResolvedAuthoringAuth;
  projectId?: string | null;
  messageId: string;
  toolCallId: string;
  artifactId: string;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<Record<string, unknown> | null> {
  return runWithChildSpan("authoring.artifacts.preview", {}, async () => {
    const parsed = readWorkshopArtifactInputSchema.safeParse({
      messageId: params.messageId,
      toolCallId: params.toolCallId,
      artifactId: params.artifactId,
    });
    if (!parsed.success) {
      throw new Error("Invalid artifact preview parameters.");
    }
    try {
      const client = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
      const result = await readWorkshopArtifact(
        client,
        params.auth.userSub,
        parsed.data,
        true
      );
      if (!result) return null;
      const { artifact, detail } = result;
      const url = typeof detail.url === "string" ? detail.url : "";
      const hash = contentAddressedArtHash(url) || uploadedFile(url)?.name.slice(0, 64);
      if (hash) {
        const { authoringProjectById: project } = await client.executeGraphQL<{
          authoringProjectById?: {
            title: string;
            headRevisionId: string;
            head?: { cardsMap: CardsMap };
          };
        }>(
          `query ArtifactUsage($id:UUID!) {
            authoringProjectById(id:$id) { title headRevisionId head:authoringRevisionByHeadRevisionId { cardsMap } }
          }`,
          { id: artifact.projectId }
        );
        if (project?.head?.cardsMap) {
          detail.project = project.title;
          if (artifact.kind === "Artwork" && params.projectId === artifact.projectId) {
            detail.revision = project.headRevisionId;
            detail.cards = Object.entries(project.head.cardsMap).map(([key, entry]) => ({
              key,
              name: entry.cardDesc?.name || key,
            }));
          }
          detail.assigned = Object.entries(project.head.cardsMap).flatMap(([key, entry]) => {
            const named = entry.cardDesc?.art?.sprite?.named;
            return (named ? contentAddressedArtHash(named) : entry.artHash) === hash
              ? [{ key, name: entry.cardDesc?.name || key }]
              : [];
          });
        }
      }
      return detail as Record<string, unknown>;
    } catch (err) {
      recordFailure(err);
      throw new Error("Could not load artifact preview.");
    }
  });
}

export async function queryAuthoringArtifactHistory(params: {
  auth: ResolvedAuthoringAuth;
  projectId: string;
  cardKey?: string | null;
  filePath?: string | null;
  kind?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<ArtifactVersionRecord[]> {
  return runWithChildSpan(
    "authoring.artifacts.history",
    { attributes: { "spellsource.project_id": params.projectId } },
    async () => {
      const { auth, projectId, cardKey, filePath, kind } = params;
      if (!projectId) throw new Error("projectId is required.");
      const gqlClient = params.gqlClient ?? new AuthoringGraphQLDataClient(auth);
      const project = await gqlClient.getProject(projectId);
      if (!project) throw new Error("Project not found.");

      const versions: ArtifactVersionRecord[] = [];
      const targetSlug =
        filePath || (cardKey && (kind === "Artwork" || !kind) ? `${cardKey}.aseprite` : "");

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

      return versions;
    }
  );
}

export async function executeRevertAuthoringArtifactVersion(params: {
  auth: ResolvedAuthoringAuth;
  projectId: string;
  versionId: string;
  kind?: string | null;
  cardKey?: string | null;
  filePath?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<{
  revertedSource: "besprited" | "revision";
  versionId?: string | null;
  thumbnailUrl?: string | null;
  revisionId?: string | null;
  revisionNumber?: number | null;
  project: NormalizedAuthoringProject | null;
}> {
  return runWithChildSpan(
    "authoring.artifacts.revert",
    { attributes: { "spellsource.project_id": params.projectId } },
    async () => {
      const { auth, projectId, versionId, kind, cardKey, filePath } = params;
      if (auth.isGuest) {
        throw new Error("FORBIDDEN: Sign in with a full Spellsource account to revert history.");
      }
      if (!projectId?.trim() || !versionId?.trim()) {
        throw new Error("Invalid artifact revert request.");
      }
      const gqlClient = params.gqlClient ?? new AuthoringGraphQLDataClient(auth);
      const project = await gqlClient.getProject(projectId);
      if (!project?.headRevision) {
        throw new Error("Project not found.");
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
          throw new Error("Sprite version not found.");
        }
        const aseBytes = await readBespritedArtifactVersionBytes({
          userSub: auth.userSub,
          accessToken: auth.accessToken,
          asepriteUploadName: target.asepriteUploadName,
        });
        if (!aseBytes) {
          throw new Error("Stored sprite bytes unavailable.");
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

        const refreshedProject = await broadcastProjectRefresh({
          gqlClient,
          projectId,
          type: "BESPRITED_SAVED",
          actorSub: auth.userSub,
        });

        return {
          revertedSource: "besprited",
          versionId: recorded?.versionId ?? target.versionId,
          thumbnailUrl: recorded?.thumbnailUrl ?? target.thumbnailUrl ?? null,
          revisionId: null,
          revisionNumber: null,
          project: refreshedProject,
        };
      }

      if (versionId.startsWith("rev_")) {
        const revId = versionId.slice(4);
        const targetRev = (project.revisions ?? []).find((r) => r.id === revId);
        if (!targetRev) {
          throw new Error("Project revision not found.");
        }
        if (!cardKey || !targetRev.cardsMap?.[cardKey]) {
          throw new Error("Card not present in the selected revision.");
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
          summary: `Reverted ${
            historicalEntry.cardDesc?.name || humanizeArtifactTitle(cardKey)
          } to revision ${targetRev.revisionNumber}`,
        });

        if (!committed.ok) {
          throw new Error("Project changed concurrently; try again.");
        }

        const refreshedProject = await broadcastProjectRefresh({
          gqlClient,
          projectId,
          type: "REVISION_UPDATED",
          actorSub: auth.userSub,
        });

        return {
          revertedSource: "revision",
          versionId: null,
          thumbnailUrl: null,
          revisionId: committed.revision.id,
          revisionNumber: committed.revision.revisionNumber,
          project: refreshedProject,
        };
      }

      throw new Error("Unsupported version identifier.");
    }
  );
}

export async function queryWorkshopSearchPage(params: {
  auth: ResolvedAuthoringAuth;
  after?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<{ gzipBase64: string; after: string | null }> {
  return runWithChildSpan("workshop.search.index", {}, async () => {
    if (params.after != null && params.after.length > 2048) {
      throw new Error("Invalid search cursor.");
    }
    try {
      const client = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
      const { allAuthoringChatMessages: page } = await client.executeGraphQL<{
        allAuthoringChatMessages: {
          nodes: WorkshopSourceMessage[];
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
        };
      }>(
        `query WorkshopSearchSource($owner:String!, $after:Cursor) {
          allAuthoringChatMessages(first:32, after:$after, condition:{authorSub:$owner}, orderBy:[CREATED_AT_DESC, ID_DESC]) {
            nodes { id role authorSub projectId threadId partsJson }
            pageInfo { hasNextPage endCursor }
          }
        }`,
        { owner: params.auth.userSub, after: params.after ?? null }
      );
      const entries = page.nodes
        .filter((row) => row.authorSub === params.auth.userSub)
        .flatMap(searchEntries);
      return {
        gzipBase64: Buffer.from(encodeIndex(entries)).toString("base64"),
        after: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
      };
    } catch (err) {
      recordFailure(err);
      throw new Error("Search is temporarily unavailable.");
    }
  });
}
