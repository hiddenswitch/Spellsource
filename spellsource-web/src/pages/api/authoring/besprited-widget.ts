import type { Server as HttpServer } from "node:http";
import type { NextApiRequest, NextApiResponse } from "next";
import sharp from "sharp";
import { z } from "zod";
import { compositeFrameToRgba, readAsepriteDocument } from "../../../lib/aseprite-codec";
import type { CardsMap } from "../../../lib/authoring-types";
import { storeContentAddressedArt } from "../../../lib/s3-storage";
import { ensureBespritedWsUpgradeAttached } from "../../../server/authoring/besprited-ws-proxy";
import {
  isValidWidgetSessionId,
  mintBespritedWidgetWsTicket,
  readOwnedBespritedWidgetGrant,
} from "../../../server/authoring/besprited-widget-grants";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../../../server/authoring/k8s-sandbox-client";
import {
  callSandboxBespritedMcp,
  readSandboxAsepriteBytes,
} from "../../../server/authoring/sandbox-besprited-client";
import { getSessionDirect } from "../auth/[...nextauth]";

const postBodySchema = z.object({
  session: z.string().min(1),
  action: z.enum(["publish_to_card"]).default("publish_to_card"),
  cardKey: z.string().trim().min(1).max(120).optional(),
});

function escapeJsonPointer(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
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

  const session = await getSessionDirect(req);
  const userSub = session?.token?.sub;
  if (!userSub) {
    return res.status(401).json({ error: "Sign in to access the Besprited workspace." });
  }
  const accessToken = (session.token?.accessToken as string | undefined) ?? "";

  if (req.method === "GET") {
    const widgetSessionId = String(req.query.session ?? "");
    if (!isValidWidgetSessionId(widgetSessionId)) {
      return res.status(400).json({ error: "Invalid widget session identifier." });
    }
    const grant = await readOwnedBespritedWidgetGrant(widgetSessionId, userSub);
    if (!grant) {
      return res.status(404).json({ error: "Besprited widget session expired or unavailable." });
    }
    const wsTicket = await mintBespritedWidgetWsTicket(grant.widgetSessionId, userSub);
    return res.status(200).json({
      ok: true,
      session: {
        widgetSessionId: grant.widgetSessionId,
        projectId: grant.projectId,
        document: grant.document,
        token: grant.token,
        name: grant.name,
        filePath: grant.filePath,
        ...(grant.cardKey ? { cardKey: grant.cardKey } : {}),
        readOnly: grant.readOnly,
        wsPath: `/api/authoring/besprited-ws?session=${encodeURIComponent(
          grant.widgetSessionId
        )}&ticket=${encodeURIComponent(wsTicket)}`,
      },
    });
  }

  if (req.method === "POST") {
    const parsed = postBodySchema.safeParse(
      typeof req.body === "string" ? JSON.parse(req.body) : req.body
    );
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid Besprited widget publish request." });
    }
    if (!isValidWidgetSessionId(parsed.data.session)) {
      return res.status(400).json({ error: "Invalid widget session identifier." });
    }
    const grant = await readOwnedBespritedWidgetGrant(parsed.data.session, userSub);
    if (!grant) {
      return res.status(404).json({ error: "Besprited widget session expired or unavailable." });
    }
    const targetCardKey = parsed.data.cardKey ?? grant.cardKey;
    if (!targetCardKey || targetCardKey === "active") {
      return res.status(400).json({ error: "Choose a target cardKey to assign this sprite." });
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

      const { sha256, artUrl } = await storeContentAddressedArt(pngBytes);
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
        artHash: sha256,
        asepriteBase64,
        cardDesc: {
          ...existingEntry.cardDesc,
          art: {
            ...existingEntry.cardDesc.art,
            sprite: {
              ...existingEntry.cardDesc.art?.sprite,
              named: artUrl,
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
        summary: `Assigned Besprited sprite (${grant.name}) to ${targetCardKey}`,
      });

      if (!committed.ok) {
        return res.status(409).json({ error: "Project revision changed; retry publishing." });
      }

      return res.status(200).json({
        ok: true,
        cardKey: targetCardKey,
        sha256,
        artUrl,
        revisionId: committed.revision.id,
      });
    } catch (err) {
      return res
        .status(500)
        .json({ error: err instanceof Error ? err.message : "Could not publish Besprited sprite." });
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
