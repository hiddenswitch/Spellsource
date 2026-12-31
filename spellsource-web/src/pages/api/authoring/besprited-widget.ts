import {recordFailure} from "../../../server/telemetry/tracing";
import type { Server as HttpServer } from "node:http";
import type { NextApiRequest, NextApiResponse } from "next";
import sharp from "sharp";
import { z } from "zod";
import { compositeFrameToRgba, readAsepriteDocument } from "../../../lib/aseprite-codec";
import { contentAddressedArtHash } from "../../../lib/assigned-card-art";
import type { CardsMap } from "../../../lib/authoring-types";
import {
  storeContentAddressedArt,
  storeContentAddressedAseprite,
} from "../../../lib/s3-storage";
import { storePrivateArt, privateArtBytes } from "../../../server/authoring/art-proposals";
import {
  buildZoomedSpritePng,
  humanizeArtifactTitle,
  listBespritedArtifactVersions,
  readBespritedArtifactVersionBytes,
  recordBespritedArtifactVersion,
} from "../../../server/authoring/besprited-diff-webp";
import { ensureBespritedWsUpgradeAttached } from "../../../server/authoring/besprited-ws-proxy";
import {
  isValidWidgetSessionId,
  readOwnedBespritedWidgetGrant,
  type SealedBespritedWidgetGrant,
} from "../../../server/authoring/besprited-widget-grants";
import { getServerConfig } from "../../../server/config";
import { exchangeKeycloakAccessToken } from "../../../server/keycloak-token-exchange";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../../../server/authoring/k8s-sandbox-client";
import { resolveProjectArt } from "../../../server/authoring/project-art";
import { queryText } from "../../../server/authoring/request-auth";
import {
  buildAsepriteFromPngBytes,
  callSandboxBespritedMcp,
  connectAndSealSandboxBespritedWidget,
  readSandboxAsepriteBytes,
  toSandboxWorkspaceAsepritePath,
} from "../../../server/authoring/sandbox-besprited-client";
import { getValidNextAuthSession } from "../../../server/authoring/request-auth";

const postBodySchema = z.object({
  session: z.string().min(1),
  action: z.enum(["publish_to_card", "user_save"]).default("publish_to_card"),
  cardKey: z.string().trim().min(1).max(120).optional(),
  revision: z.number().int().nonnegative().optional(),
});

function escapeJsonPointer(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

async function resolveRehydratedAsepriteSeed(params: {
  userSub: string;
  accessToken: string;
  projectId: string;
  workspacePath: string;
  cardKey?: string;
  gqlClient: AuthoringGraphQLDataClient;
  sandboxClient: KubernetesAuthoringSandboxClient;
}): Promise<{ existingInSandbox: boolean; seedBytes?: Buffer }> {
  const existing = await readSandboxAsepriteBytes({
    userSub: params.userSub,
    accessToken: params.accessToken,
    projectId: params.projectId,
    sandboxClient: params.sandboxClient,
    workspaceFilePath: params.workspacePath,
  }).catch(() => undefined);
  if (existing && existing.length > 0) {
    return { existingInSandbox: true, seedBytes: existing };
  }

  const versions = await listBespritedArtifactVersions({
    userSub: params.userSub,
    accessToken: params.accessToken,
    projectId: params.projectId,
    artifactNameOrPath: params.workspacePath,
  }).catch(() => []);
  if (versions[0]?.asepriteUploadName) {
    const versionBytes = await readBespritedArtifactVersionBytes({
      userSub: params.userSub,
      accessToken: params.accessToken,
      asepriteUploadName: versions[0].asepriteUploadName,
    }).catch(() => null);
    if (versionBytes && versionBytes.length > 0) {
      return { existingInSandbox: false, seedBytes: versionBytes };
    }
  }

  const project = await params.gqlClient.getProject(params.projectId);
  if (!project) {
    return { existingInSandbox: false };
  }

  let pngBytes: Buffer | undefined;
  if (params.cardKey && params.cardKey !== "active") {
    const cardEntry = project.headRevision?.cardsMap?.[params.cardKey];
    if (cardEntry) {
      if (cardEntry.asepriteBase64) {
        return {
          existingInSandbox: false,
          seedBytes: Buffer.from(cardEntry.asepriteBase64, "base64"),
        };
      }
      const artHash =
        cardEntry.artHash ||
        contentAddressedArtHash(cardEntry.cardDesc?.art?.sprite?.named);
      const urlMap = artHash
        ? await resolveProjectArt(
            params.gqlClient,
            params.userSub,
            params.projectId,
            [artHash]
          ).catch(() => new Map<string, string>())
        : new Map<string, string>();
      const resolvedUrl =
        (artHash && urlMap.get(artHash)) ||
        cardEntry.cardDesc?.art?.sprite?.named;
      if (resolvedUrl) {
        pngBytes = await privateArtBytes(
          { userSub: params.userSub, accessToken: params.accessToken },
          resolvedUrl
        ).catch(() => undefined);
        if (!pngBytes && /^\/art\/[0-9a-f]{64}\.png$/i.test(resolvedUrl)) {
          const { readContentAddressedArt } = await import("../../../lib/s3-storage");
          const s3 = await readContentAddressedArt(resolvedUrl.slice(5, 69)).catch(() => undefined);
          if (s3?.status === "ok") pngBytes = s3.body;
        }
      }
    }
    if (!pngBytes) {
      const threads = await params.gqlClient.listChatThreads(params.projectId).catch(() => []);
      for (const t of threads) {
        const badges = Object.values(t.generationContextJson?.badges ?? {});
        const matched = badges.findLast((b) => b.cardKey === params.cardKey && Boolean(b.artUrl));
        if (matched?.artUrl) {
          pngBytes = await privateArtBytes(
            { userSub: params.userSub, accessToken: params.accessToken },
            matched.artUrl
          ).catch(() => undefined);
          if (pngBytes) break;
        }
      }
    }
  }

  if (pngBytes && pngBytes.length > 0) {
    const built = await buildAsepriteFromPngBytes(pngBytes, { layerPreset: "derek_yu" });
    return { existingInSandbox: false, seedBytes: built.asepriteBytes };
  }
  return { existingInSandbox: false };
}

async function rehydrateWidgetSession(params: {
  widgetSessionId: string;
  userSub: string;
  accessToken: string;
  projectId: string;
  filePath?: string;
  cardKey?: string;
  name?: string;
  readOnly: boolean;
}): Promise<{ grant: SealedBespritedWidgetGrant; preview8xDataUrl?: string } | null> {
  const gqlClient = new AuthoringGraphQLDataClient({
    userSub: params.userSub,
    accessToken: params.accessToken,
  });
  const project = await gqlClient.getProject(params.projectId).catch(() => null);
  if (!project) return null;

  const sandboxClient = new KubernetesAuthoringSandboxClient({
    userSub: params.userSub,
    projectId: params.projectId,
  });
  const { workspacePath } = toSandboxWorkspaceAsepritePath(
    params.filePath || params.cardKey || params.name || "sprite.aseprite"
  );
  const { seedBytes } = await resolveRehydratedAsepriteSeed({
    userSub: params.userSub,
    accessToken: params.accessToken,
    projectId: params.projectId,
    workspacePath,
    cardKey: params.cardKey,
    gqlClient,
    sandboxClient,
  });
  if (!seedBytes) {
    return null;
  }

  await callSandboxBespritedMcp({
    userSub: params.userSub,
    projectId: params.projectId,
    sandboxClient,
    toolName: "besprited_open",
    toolArguments: { filePath: workspacePath },
    workspaceFilePath: workspacePath,
    seedAsepriteBytes: seedBytes,
    overwriteSeed: false,
  });
  await connectAndSealSandboxBespritedWidget({
    userSub: params.userSub,
    projectId: params.projectId,
    cardKey: params.cardKey,
    readOnly: params.readOnly,
    preferredWidgetSessionId: params.widgetSessionId,
    sandboxClient,
  });

  const grant = await readOwnedBespritedWidgetGrant(params.widgetSessionId, params.userSub);
  if (!grant) return null;

  let preview8xDataUrl: string | undefined;
  try {
    const doc = readAsepriteDocument(seedBytes);
    const zoomed = await buildZoomedSpritePng({
      rgba1x: compositeFrameToRgba(doc, 0),
      width: doc.width,
      height: doc.height,
      zoom: 8,
    });
    preview8xDataUrl = `data:image/png;base64,${zoomed.pngBytes.toString("base64")}`;
  } catch {
    // Optional fallback preview
  }

  return { grant, preview8xDataUrl };
}

export default async function bespritedWidgetHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const socketWithServer = req.socket as typeof req.socket & { server?: HttpServer };
  ensureBespritedWsUpgradeAttached(socketWithServer?.server);

  res.setHeader("Cache-Control", "private, no-store");

  if (req.method === "GET" && req.query.init === "1") {
    return res.status(200).json({ ok: true, upgradeAttached: true });
  }

  const session = await getValidNextAuthSession(req);
  const userSub = session?.token?.sub;
  if (!userSub) {
    return res.status(401).json({ error: "Sign in to access the Besprited workspace." });
  }
  const isGuest = Boolean(session.token?.isGuest);
  const accessToken = (session.token?.accessToken as string | undefined) ?? "";

  if (req.method === "GET") {
    const widgetSessionId = String(req.query.session ?? "");
    if (!isValidWidgetSessionId(widgetSessionId)) {
      return res.status(400).json({ error: "Invalid widget session identifier." });
    }
    const forceRehydrate = queryText(req, "rehydrate") === "1";
    let grant = forceRehydrate
      ? null
      : await readOwnedBespritedWidgetGrant(widgetSessionId, userSub);
    let preview8xDataUrl: string | undefined;

    if (!grant) {
      const hintProjectId = queryText(req, "projectId");
      if (hintProjectId && !isGuest) {
        const readOnlyParam = queryText(req, "readOnly");
        const rehydrated = await rehydrateWidgetSession({
          widgetSessionId,
          userSub,
          accessToken,
          projectId: hintProjectId,
          filePath: queryText(req, "filePath") || undefined,
          cardKey: queryText(req, "cardKey") || undefined,
          name: queryText(req, "name") || undefined,
          readOnly: readOnlyParam === "1" || readOnlyParam === "true",
        }).catch(() => null);
        if (rehydrated) {
          grant = rehydrated.grant;
          preview8xDataUrl = rehydrated.preview8xDataUrl;
        }
      }
    }

    if (!grant) {
      return res.status(404).json({ error: "Besprited widget session expired or unavailable." });
    }

    if (!preview8xDataUrl) {
      try {
        const sandboxClient = new KubernetesAuthoringSandboxClient({
          userSub,
          projectId: grant.projectId,
        });
        const aseBytes = await readSandboxAsepriteBytes({
          userSub,
          accessToken,
          projectId: grant.projectId,
          sandboxClient,
          workspaceFilePath: grant.filePath,
        });
        const doc = readAsepriteDocument(aseBytes);
        const zoomed = await buildZoomedSpritePng({
          rgba1x: compositeFrameToRgba(doc, 0),
          width: doc.width,
          height: doc.height,
          zoom: 8,
        });
        preview8xDataUrl = `data:image/png;base64,${zoomed.pngBytes.toString("base64")}`;
      } catch {
        // Optional preview
      }
    }

    let wsPath = `/api/authoring/besprited-ws?session=${encodeURIComponent(
      grant.widgetSessionId
    )}`;
    if (accessToken) {
      try {
        const exchanged = await exchangeKeycloakAccessToken(accessToken, "besprited", {
          serviceLabel: "Besprited workspace",
        });
        wsPath += `&access_token=${encodeURIComponent(exchanged.accessToken)}`;
      } catch (err) {
        if (!getServerConfig().auth.allowInsecureDevAuth) {
          recordFailure(err);
          return res
            .status(401)
            .json({ error: "The Besprited workspace could not authorize this session. Sign in again." });
        }
      }
    } else if (!getServerConfig().auth.allowInsecureDevAuth) {
      return res.status(401).json({ error: "Sign in to access the Besprited workspace." });
    }

    return res.status(200).json({
      ok: true,
      ...(preview8xDataUrl ? { preview8xDataUrl } : {}),
      session: {
        widgetSessionId: grant.widgetSessionId,
        projectId: grant.projectId,
        document: grant.document,
        token: grant.token,
        name: grant.name,
        filePath: grant.filePath,
        ...(grant.cardKey ? { cardKey: grant.cardKey } : {}),
        readOnly: grant.readOnly,
        wsPath,
      },
    });
  }

  if (req.method === "POST") {
    if (isGuest) {
      return res.status(403).json({ error: "Sign in with a full Spellsource account to edit sprites." });
    }
    const parsed = postBodySchema.safeParse(
      typeof req.body === "string" ? JSON.parse(req.body) : req.body
    );
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid Besprited widget request." });
    }
    if (!isValidWidgetSessionId(parsed.data.session)) {
      return res.status(400).json({ error: "Invalid widget session identifier." });
    }
    const grant = await readOwnedBespritedWidgetGrant(parsed.data.session, userSub);
    if (!grant) {
      return res.status(404).json({ error: "Besprited widget session expired or unavailable." });
    }
    if (grant.readOnly) {
      return res.status(403).json({ error: "Read-only Besprited sessions cannot save or assign artwork." });
    }

    try {
      const sandboxClient = new KubernetesAuthoringSandboxClient({
        userSub,
        projectId: grant.projectId,
      });

      if (!grant.readOnly) {
        await callSandboxBespritedMcp({
          userSub,
          projectId: grant.projectId,
          sandboxClient,
          toolName: "besprited_save",
          toolArguments: {},
          workspaceFilePath: grant.filePath,
        }).catch(() => undefined);
      }

      const aseBytes = await readSandboxAsepriteBytes({
        userSub,
        accessToken,
        projectId: grant.projectId,
        sandboxClient,
        workspaceFilePath: grant.filePath,
      });
      const doc = readAsepriteDocument(aseBytes);
      const frame0Rgba = compositeFrameToRgba(doc, 0);
      const pngBytes = await sharp(Buffer.from(frame0Rgba), {
        raw: { width: doc.width, height: doc.height, channels: 4 },
      })
        .png()
        .toBuffer();

      const artifactTitle = humanizeArtifactTitle(grant.cardKey || grant.name);
      const versionEntry = await recordBespritedArtifactVersion({
        userSub,
        accessToken,
        projectId: grant.projectId,
        artifactNameOrPath: grant.filePath,
        title: artifactTitle,
        summary:
          parsed.data.action === "user_save"
            ? "Edited in Besprited"
            : "Assigned to card",
        asepriteBytes: aseBytes,
      });

      if (parsed.data.action === "user_save") {
        const privatePreview = await storePrivateArt(
          { userSub, accessToken },
          pngBytes,
          `${grant.name.replace(/\.(aseprite|ase)$/i, "")}-edited.png`
        );
        return res.status(200).json({
          ok: true,
          artifactTitle,
          name: grant.name,
          filePath: grant.filePath,
          cardKey: grant.cardKey,
          artUrl: privatePreview.artUrl,
          sha256: privatePreview.sha256,
          frameCount: doc.frames.length,
          revision: parsed.data.revision,
          versionId: versionEntry?.versionId,
        });
      }

      const targetCardKey = parsed.data.cardKey ?? grant.cardKey;
      if (!targetCardKey || targetCardKey === "active") {
        return res.status(400).json({ error: "Choose a target cardKey to assign this sprite." });
      }

      const isAnimated = doc.frames.length > 1;
      const [pngStored, aseStored] = await Promise.all([
        storeContentAddressedArt(pngBytes),
        isAnimated ? storeContentAddressedAseprite(aseBytes) : Promise.resolve(undefined),
      ]);
      const assignedSpriteUrl = aseStored ? aseStored.artUrl : pngStored.artUrl;
      const assignedHash = aseStored ? aseStored.sha256 : pngStored.sha256;

      const gqlClient = new AuthoringGraphQLDataClient({ userSub, accessToken });
      const project = await gqlClient.getProject(grant.projectId);
      if (!project?.headRevision) {
        return res.status(404).json({ error: "Project unavailable." });
      }
      const existingEntry = project.headRevision.cardsMap?.[targetCardKey];
      if (!existingEntry) {
        return res.status(404).json({ error: `Unknown project card: ${targetCardKey}` });
      }

      const nextCardsMap: CardsMap = JSON.parse(
        JSON.stringify(project.headRevision.cardsMap ?? {})
      );
      const asepriteBase64 = aseBytes.toString("base64");
      nextCardsMap[targetCardKey] = {
        ...existingEntry,
        artHash: assignedHash,
        asepriteBase64,
        cardDesc: {
          ...existingEntry.cardDesc,
          art: {
            ...existingEntry.cardDesc.art,
            sprite: {
              ...existingEntry.cardDesc.art?.sprite,
              named: assignedSpriteUrl,
            },
          },
        },
      };

      const committed = await gqlClient.commitProjectPatch({
        projectId: grant.projectId,
        expectedBaseRevisionId: project.headRevisionId,
        patches: [
          {
            op: "replace",
            path: `/cards_map/${escapeJsonPointer(targetCardKey)}`,
            value: nextCardsMap[targetCardKey],
          },
        ],
        proposedCardsMap: nextCardsMap,
        source: "CHAT_TOOL",
        summary: `Assigned Besprited sprite (${artifactTitle}) to ${targetCardKey}`,
      });

      if (!committed.ok) {
        return res.status(409).json({ error: "Project revision changed; retry publishing." });
      }

      return res.status(200).json({
        ok: true,
        cardKey: targetCardKey,
        sha256: assignedHash,
        artUrl: assignedSpriteUrl,
        previewUrl: pngStored.artUrl,
        animated: isAnimated,
        revisionId: committed.revision.id,
      });
    } catch (err) {
      recordFailure(err);
      return res.status(500).json({ error: "Could not process Besprited sprite." });
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
