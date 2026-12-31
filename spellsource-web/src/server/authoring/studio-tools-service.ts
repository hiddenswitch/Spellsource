import { SpanKind } from "@opentelemetry/api";
import { generateObject } from "ai";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { compositeFrameToRgba, readAsepriteDocument } from "../../lib/aseprite-codec";
import { sanitizeWorkshopErrorText } from "../../lib/authoring-error-display";
import type {
  AuthoringCardEntry,
  BulkRecodeRow,
  CardsMap,
  RevisionSource,
  Rfc6902PatchOp,
  TestsMap,
} from "../../lib/authoring-types";
import {
  buildBatchApplyPatches,
  buildBatchRevertPatches,
  validateAndNormalizeCardDesc,
} from "../../lib/card-consistency";
import { decodePngDataUrlOrBase64, pngDimensions } from "../../lib/png-dimensions";
import { getOptionalRedisClient } from "../../lib/redis-client";
import * as s3Storage from "../../lib/s3-storage";
import {
  clientFailureSources,
  redactClientDiagnostic,
} from "../../lib/workshop-client-error";
import { withoutPngText } from "../comfy-client";
import { getServerConfig } from "../config";
import {
  ENDUSER_ID_ATTR,
  recordFailure,
  runWithChildSpan,
  sanitizeTelemetryString,
} from "../telemetry/tracing";
import { storePrivateArt } from "./art-proposals";
import {
  humanizeArtifactTitle,
  recordBespritedArtifactVersion,
} from "./besprited-diff-webp";
import {
  isValidWidgetSessionId,
  readOwnedBespritedWidgetGrant,
} from "./besprited-widget-grants";
import { canonicalJsonStringify } from "./core/types";
import { AuthoringGraphQLDataClient } from "./graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "./k8s-sandbox-client";
import {
  matchCredentials,
  readMatchReceipt,
  resolveResumedMatchSeat,
  retirePreviousMatch,
} from "./match-receipt";
import {
  generateValidated,
  InvalidModelOutput,
} from "./model-output-recovery";
import {
  buildPromptCacheProviderOptions,
  extractCacheReadTokens,
  getAuthoringModelRegistry,
} from "./model-registry";
import {
  fgaInvite,
  fgaMatchSession,
  fgaPrincipal,
  getAuthoringOpenFgaClient,
  isGuestUsername,
} from "./openfga-client";
import {
  offerDecks,
  playableDecks,
  preparedSession,
  publishedSeat,
  publishSeat,
  selectedDeck,
  selectDeck,
} from "./opponent-decks";
import {
  AuthoringQuotaExceededError,
  getAuthoringQuotaManager,
} from "./quotas";
import {
  decodeJwtClaimsUnverified,
  type ResolvedAuthoringAuth,
} from "./request-auth";
import {
  callSandboxBespritedMcp,
  readSandboxAsepriteBytes,
} from "./sandbox-besprited-client";
import { getAuthoringSharingService } from "./sharing-service";
import { AUTHORING_SYSTEM_PROMPT } from "./tools";
import {
  broadcastProjectRefresh,
  normalizeRevision,
  type NormalizedAuthoringProject,
  type NormalizedAuthoringRevision,
} from "./workspace-events";

function escapeJsonPointer(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

// ---------------------------------------------------------------------------
// 1. Upload Authoring Art (from art.ts)
// ---------------------------------------------------------------------------
export async function executeUploadAuthoringArt(params: {
  auth: ResolvedAuthoringAuth;
  projectId: string;
  cardKey?: string | null;
  pngBase64: string;
  prompt?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<{ sha256: string; artUrl: string }> {
  return runWithChildSpan(
    "authoring.art.upload",
    { attributes: { "spellsource.project_id": params.projectId } },
    async () => {
      const { auth, projectId, cardKey, pngBase64, prompt } = params;
      if (auth.isGuest) {
        throw new Error("FORBIDDEN: Sign in with a full Spellsource account to upload artwork.");
      }
      if (!pngBase64 || typeof pngBase64 !== "string") {
        throw new Error("pngBase64 is required.");
      }
      if (!projectId) {
        throw new Error("Project required.");
      }

      let pngBytes: Buffer;
      let dimensions: { width: number; height: number };
      try {
        pngBytes = withoutPngText(decodePngDataUrlOrBase64(pngBase64));
        dimensions = pngDimensions(pngBytes);
      } catch {
        throw new Error("Payload must be a valid PNG image.");
      }

      if (pngBytes.length > 4 * 1024 * 1024) {
        throw new Error("Uploaded PNG exceeds 4 MiB limit.");
      }

      const sha256 = createHash("sha256").update(pngBytes).digest("hex").toLowerCase();
      const artUrl = `/art/${sha256}.png`;
      const gqlClient = params.gqlClient ?? new AuthoringGraphQLDataClient(auth);

      try {
        const preview = await gqlClient.getSharedCardPreview({
          projectId,
          cardKey: cardKey ?? undefined,
        });
        if (!preview?.canEditProject || (cardKey && preview.cardKey !== cardKey)) {
          throw new Error("FORBIDDEN: This project is unavailable for editing.");
        }

        if (getServerConfig().s3.art.isConfigured) {
          if (typeof s3Storage.storeContentAddressedArt === "function") {
            await s3Storage.storeContentAddressedArt(pngBytes, "image/png");
          } else {
            await s3Storage.putS3Object({
              key: `sha256/${sha256}.png`,
              body: pngBytes,
              contentType: "image/png",
            });
          }
        }

        await gqlClient.executeGraphQL(
          `mutation RegisterAuthoringArt($projectId: String, $cardKey: String, $pngBase64: String!) {
            registerAuthoringArt(projectId: $projectId, cardKey: $cardKey, pngBase64: $pngBase64) {
              sha256
              artUrl
            }
          }`,
          {
            projectId: projectId ?? null,
            cardKey: cardKey ?? null,
            pngBase64: pngBytes.toString("base64"),
          }
        );

        await gqlClient.registerArtAsset({
          projectId,
          entry: {
            badge: "ASE",
            ...dimensions,
            scale: 1,
            sha256,
            artUrl,
            prompt: prompt || `Assigned pixel art for ${cardKey || "card"}`,
            seed: 0,
            modelUri: "pixel-canvas-editor",
            createdAt: new Date().toISOString(),
          },
        });

        return { sha256, artUrl };
      } catch (err) {
        if (err instanceof Error && /^FORBIDDEN:/i.test(err.message)) {
          throw err;
        }
        recordFailure(err);
        throw new Error("Could not save the artwork. Please try again.");
      }
    }
  );
}

// ---------------------------------------------------------------------------
// 2. Sandbox Tests (from sandbox-test.ts)
// ---------------------------------------------------------------------------
export async function executeRunAuthoringSandboxTests(params: {
  auth: ResolvedAuthoringAuth;
  projectId: string;
  cardsMapJson?: string | null;
  testsMapJson?: string | null;
  fuzzGames?: number | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<string> {
  return runWithChildSpan(
    "authoring.sandbox.run_tests",
    { attributes: { "spellsource.project_id": params.projectId } },
    async () => {
      const { auth, projectId } = params;
      if (auth.isGuest) {
        throw new Error("FORBIDDEN: Sign in with a full Spellsource account to run sandbox tests.");
      }
      if (!projectId) {
        throw new Error("projectId is required.");
      }
      const gqlClient = params.gqlClient ?? new AuthoringGraphQLDataClient(auth);
      const project = await gqlClient.getProject(projectId);
      if (!project && getServerConfig().auth.requireGraphql) {
        throw new Error("Project not found.");
      }
      if (project && getServerConfig().auth.requireGraphql) {
        const preview = await gqlClient
          .getSharedCardPreview({ projectId })
          .catch(() => null);
        if (preview && !preview.canEditProject && project.ownerSub !== auth.userSub) {
          throw new Error("FORBIDDEN: Write access to project is required to run sandbox tests.");
        }
      }

      const rawFuzz =
        typeof params.fuzzGames === "number" && Number.isFinite(params.fuzzGames)
          ? Math.trunc(params.fuzzGames)
          : 5;
      const boundedFuzzGames = Math.max(0, Math.min(25, rawFuzz));

      const cardsMap = params.cardsMapJson
        ? (JSON.parse(params.cardsMapJson) as CardsMap)
        : project?.headRevision?.cardsMap ?? {};
      const testsMap = params.testsMapJson
        ? (JSON.parse(params.testsMapJson) as TestsMap)
        : project?.headRevision?.testsMap ?? {};

      const sandboxClient = new KubernetesAuthoringSandboxClient({
        userSub: auth.userSub,
        projectId,
      });

      const report = await sandboxClient.validateAndTestCards({
        cardsMap,
        testsMap,
        fuzzGames: boundedFuzzGames,
      });

      await getAuthoringQuotaManager().recordUsage(gqlClient, {
        userSub: auth.userSub,
        projectId,
        kind: "SANDBOX_EXEC",
        modelOrQueue: report.sandboxBackend,
        sandboxMs: report.durationMs,
      });

      return JSON.stringify(report);
    }
  );
}

// ---------------------------------------------------------------------------
// 3. Besprited Widget Save / Publish to Card (from besprited-widget.ts POST)
// ---------------------------------------------------------------------------
export async function executeSaveAuthoringBespritedWidget(params: {
  auth: ResolvedAuthoringAuth;
  session: string;
  action?: string | null;
  cardKey?: string | null;
  revision?: number | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<{
  resultJson: string;
  project: NormalizedAuthoringProject | null;
}> {
  return runWithChildSpan("authoring.besprited.widget_save", {}, async () => {
    const { auth, session } = params;
    if (auth.isGuest) {
      throw new Error("FORBIDDEN: Sign in with a full Spellsource account to edit sprites.");
    }
    const action = params.action === "user_save" ? "user_save" : "publish_to_card";
    if (!isValidWidgetSessionId(session)) {
      throw new Error("Invalid widget session identifier.");
    }
    const grant = await readOwnedBespritedWidgetGrant(session, auth.userSub);
    if (!grant) {
      throw new Error("NOT_FOUND: Besprited widget session expired or unavailable.");
    }
    if (grant.readOnly) {
      throw new Error("FORBIDDEN: Read-only Besprited sessions cannot save or assign artwork.");
    }

    try {
      const sandboxClient = new KubernetesAuthoringSandboxClient({
        userSub: auth.userSub,
        projectId: grant.projectId,
      });

      await callSandboxBespritedMcp({
        userSub: auth.userSub,
        projectId: grant.projectId,
        sandboxClient,
        toolName: "besprited_save",
        toolArguments: {},
        workspaceFilePath: grant.filePath,
      }).catch(() => undefined);

      const aseBytes = await readSandboxAsepriteBytes({
        userSub: auth.userSub,
        accessToken: auth.accessToken,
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
        userSub: auth.userSub,
        accessToken: auth.accessToken,
        projectId: grant.projectId,
        artifactNameOrPath: grant.filePath,
        title: artifactTitle,
        summary: action === "user_save" ? "Edited in Besprited" : "Assigned to card",
        asepriteBytes: aseBytes,
      });

      const gqlClient = params.gqlClient ?? new AuthoringGraphQLDataClient(auth);

      if (action === "user_save") {
        const privatePreview = await storePrivateArt(
          { userSub: auth.userSub, accessToken: auth.accessToken },
          pngBytes,
          `${grant.name.replace(/\.(aseprite|ase)$/i, "")}-edited.png`
        );
        const refreshedProject = await broadcastProjectRefresh({
          gqlClient,
          projectId: grant.projectId,
          type: "BESPRITED_SAVED",
          actorSub: auth.userSub,
        });
        return {
          resultJson: JSON.stringify({
            ok: true,
            artifactTitle,
            name: grant.name,
            filePath: grant.filePath,
            cardKey: grant.cardKey,
            artUrl: privatePreview.artUrl,
            sha256: privatePreview.sha256,
            frameCount: doc.frames.length,
            revision: params.revision ?? undefined,
            versionId: versionEntry?.versionId,
          }),
          project: refreshedProject,
        };
      }

      const targetCardKey = params.cardKey ?? grant.cardKey;
      if (!targetCardKey || targetCardKey === "active") {
        throw new Error("Choose a target cardKey to assign this sprite.");
      }

      const isAnimated = doc.frames.length > 1;
      const [pngStored, aseStored] = await Promise.all([
        s3Storage.storeContentAddressedArt(pngBytes),
        isAnimated
          ? s3Storage.storeContentAddressedAseprite(aseBytes)
          : Promise.resolve(undefined),
      ]);
      const assignedSpriteUrl = aseStored ? aseStored.artUrl : pngStored.artUrl;
      const assignedHash = aseStored ? aseStored.sha256 : pngStored.sha256;

      const project = await gqlClient.getProject(grant.projectId);
      if (!project?.headRevision) {
        throw new Error("Project unavailable.");
      }
      const existingEntry = project.headRevision.cardsMap?.[targetCardKey];
      if (!existingEntry) {
        throw new Error(`Unknown project card: ${targetCardKey}`);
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
        throw new Error("CONFLICT: Project revision changed; retry publishing.");
      }

      const refreshedProject = await broadcastProjectRefresh({
        gqlClient,
        projectId: grant.projectId,
        type: "REVISION_UPDATED",
        actorSub: auth.userSub,
      });

      return {
        resultJson: JSON.stringify({
          ok: true,
          cardKey: targetCardKey,
          sha256: assignedHash,
          artUrl: assignedSpriteUrl,
          previewUrl: pngStored.artUrl,
          animated: isAnimated,
          revisionId: committed.revision.id,
        }),
        project: refreshedProject,
      };
    } catch (err) {
      if (err instanceof Error && /^(?:FORBIDDEN|NOT_FOUND|CONFLICT):/.test(err.message)) {
        throw err;
      }
      recordFailure(err);
      throw err instanceof Error ? err : new Error("Could not process Besprited sprite.");
    }
  });
}

// ---------------------------------------------------------------------------
// 4. Bulk Recode (from bulk-recode.ts)
// ---------------------------------------------------------------------------
const RecodedBatchSchema = z.object({
  cards: z.array(
    z.object({
      cardKey: z.string(),
      cardDesc: z.record(z.string(), z.unknown()),
    })
  ),
});

function synthesizeFallbackCardDescFromText(
  row: BulkRecodeRow
): AuthoringCardEntry["cardDesc"] {
  const merged: AuthoringCardEntry["cardDesc"] = {
    ...row.originalCardDesc,
    ...row.editedFields,
  };
  const descChanged = row.editedFields.description !== undefined;
  const descText = merged.description ?? "";

  if (descChanged) {
    const attrs = { ...merged.attributes };
    if (!/\bGuard\b/i.test(descText)) delete attrs.TAUNT;
    if (!/\bOpener\s*:/i.test(descText)) {
      delete attrs.BATTLECRY;
      delete merged.battlecry;
    }
    if (!/\bAftermath\s*:/i.test(descText)) {
      delete attrs.DEATHRATTLES;
      delete merged.deathrattle;
    }
    merged.attributes = attrs;
  }

  if (/\bOpener\s*:/i.test(descText) && (descChanged || !merged.battlecry)) {
    const dmgMatch = descText.match(/Deal\s+(\d+)\s+damage/i);
    const drawMatch = descText.match(/Draw\s+(\d+|a)\s+card/i);
    const armorMatch = descText.match(/Gain\s+(\d+)\s+Armor/i);
    if (dmgMatch) {
      merged.battlecry = {
        targetSelection: /all enemy/i.test(descText) ? "NONE" : "ANY",
        spell: {
          class: "DamageSpell",
          ...(/all enemy minions/i.test(descText) ? { target: "ENEMY_MINIONS" } : {}),
          value: Number(dmgMatch[1]),
        },
      };
    } else if (drawMatch) {
      merged.battlecry = {
        targetSelection: "NONE",
        spell: {
          class: "DrawCardSpell",
          value: drawMatch[1].toLowerCase() === "a" ? 1 : Number(drawMatch[1]),
        },
      };
    } else if (armorMatch) {
      merged.battlecry = {
        targetSelection: "NONE",
        spell: {
          class: "BuffSpell",
          target: "FRIENDLY_HERO",
          armorBonus: Number(armorMatch[1]),
        },
      };
    } else {
      merged.battlecry = {
        targetSelection: "NONE",
        spell: { class: "NullSpell" },
      };
    }
  }

  if (/\bAftermath\s*:/i.test(descText) && (descChanged || !merged.deathrattle)) {
    const summonMatch = descText.match(/Summon\s+(?:a|an)\s+(\d+)\/(\d+)/i);
    const dmgMatch = descText.match(/Deal\s+(\d+)\s+damage/i);
    if (dmgMatch) {
      merged.deathrattle = {
        class: "DamageSpell",
        target: "ENEMY_HERO",
        value: Number(dmgMatch[1]),
      };
    } else if (summonMatch) {
      merged.deathrattle = {
        class: "SummonSpell",
        card: "token_skeleton",
      };
    } else {
      merged.deathrattle = {
        class: "DrawCardSpell",
        value: 1,
      };
    }
  }

  if ((merged.type ?? "MINION").toUpperCase() === "SPELL" && !merged.spell) {
    const dmgMatch = descText.match(/Deal\s+(\d+)\s+damage/i);
    merged.spell = dmgMatch
      ? { class: "DamageSpell", value: Number(dmgMatch[1]) }
      : { class: "DrawCardSpell", value: 1 };
  }

  return validateAndNormalizeCardDesc(row.cardKey, merged).normalizedCardDesc;
}

export async function executeMutateAuthoringBulkRecode(params: {
  auth: ResolvedAuthoringAuth;
  projectId: string;
  action?: string | null;
  baseRevisionId?: string | null;
  batchId?: string | null;
  rowsJson?: string | null;
  approvedCardKeys?: string[] | null;
  batchCardKeys?: string[] | null;
  modelId?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<{
  resultJson: string;
  revision: NormalizedAuthoringRevision | null;
  project: NormalizedAuthoringProject | null;
}> {
  return runWithChildSpan(
    "authoring.bulk_recode.mutate",
    { attributes: { "spellsource.project_id": params.projectId } },
    async () => {
      const { auth } = params;
      if (auth.isGuest) {
        throw new Error("FORBIDDEN: Sign in with a full Spellsource account to bulk-edit cards.");
      }
      const projectId = params.projectId?.trim();
      if (!projectId) {
        throw new Error("projectId is required");
      }
      const gqlClient = params.gqlClient ?? new AuthoringGraphQLDataClient(auth);
      const project = await gqlClient.getProject(projectId);
      if (!project) {
        throw new Error(`Project ${projectId} not found`);
      }

      const action = params.action ?? "commit_recode";
      const parsedRows = params.rowsJson
        ? (JSON.parse(params.rowsJson) as BulkRecodeRow[])
        : undefined;

      const savedBatch =
        params.batchId && (action === "apply_approved" || action === "revert_batch")
          ? await gqlClient.getBulkRecodeBatch(params.batchId)
          : null;
      if (params.batchId && (!savedBatch || savedBatch.projectId !== projectId)) {
        throw new Error("Batch not found in this project");
      }

      const commitBatchTransition = async (transition: {
        expectedBaseRevisionId: string;
        patches: Rfc6902PatchOp[];
        proposedCardsMap: CardsMap;
        source: RevisionSource;
        summary: string;
        nextStatus: "APPLIED" | "REVERTED";
        rows: BulkRecodeRow[];
        appliedRevisionIdForBatch?: string;
      }) => {
        const committed = await gqlClient.commitProjectPatch({
          projectId,
          expectedBaseRevisionId: transition.expectedBaseRevisionId,
          patches: transition.patches,
          proposedCardsMap: transition.proposedCardsMap,
          source: transition.source,
          summary: transition.summary,
        });
        if (!committed.ok) {
          return {
            resultJson: JSON.stringify({
              status: 409,
              error: "A reviewed card changed. Review the latest revision before retrying.",
              conflict: committed.conflict,
            }),
            revision: null,
            project: null,
          };
        }
        if (params.batchId) {
          await gqlClient.updateBulkRecodeBatch({
            batchId: params.batchId,
            status: transition.nextStatus,
            rows: transition.rows,
            appliedRevisionId:
              transition.appliedRevisionIdForBatch ?? committed.revision.id,
          });
        }
        const refreshedProject = await broadcastProjectRefresh({
          gqlClient,
          projectId,
          type: "REVISION_UPDATED",
          actorSub: auth.userSub,
        });
        return {
          resultJson: JSON.stringify({ status: 200, revision: committed.revision }),
          revision: normalizeRevision(committed.revision, projectId),
          project: refreshedProject,
        };
      };

      if (action === "apply_approved") {
        if (savedBatch && savedBatch.status !== "READY_FOR_REVIEW") {
          throw new Error("This batch is no longer awaiting review.");
        }
        const rows = savedBatch?.rows ?? parsedRows ?? [];
        const approvedSet = new Set(
          params.approvedCardKeys ?? rows.map((r) => r.cardKey)
        );
        const baseId =
          savedBatch?.baseRevisionId ?? params.baseRevisionId ?? project.headRevisionId;
        const base = project.revisions?.find((revision) => revision.id === baseId);
        if (!base) {
          throw new Error("The reviewed revision is unavailable.");
        }
        const { patches, nextCardsMap } = buildBatchApplyPatches(
          base.cardsMap,
          rows,
          approvedSet
        );
        return commitBatchTransition({
          expectedBaseRevisionId: baseId,
          patches,
          proposedCardsMap: nextCardsMap,
          source: "BULK_APPLY",
          summary: `Applied ${approvedSet.size} approved spreadsheet recoded card(s)`,
          nextStatus: "APPLIED",
          rows,
        });
      }

      if (action === "revert_batch") {
        if (savedBatch && savedBatch.status !== "APPLIED") {
          throw new Error("Only an applied batch can be reverted.");
        }
        const appliedId = savedBatch?.appliedRevisionId ?? params.baseRevisionId;
        const applied = project.revisions?.find((revision) => revision.id === appliedId);
        const parent = project.revisions?.find(
          (revision) => revision.id === applied?.parentRevisionId
        );
        if (!applied || !parent || applied.source !== "BULK_APPLY") {
          throw new Error("The applied batch revision is unavailable.");
        }
        const keys =
          params.batchCardKeys ?? savedBatch?.rows.map((row) => row.cardKey) ?? [];
        const { patches, revertedCardsMap } = buildBatchRevertPatches(
          applied.cardsMap,
          parent.cardsMap,
          keys
        );
        return commitBatchTransition({
          expectedBaseRevisionId: applied.id,
          patches,
          proposedCardsMap: revertedCardsMap,
          source: "REVERT",
          summary: `Reverted bulk batch (${keys.length} card(s)) to prior state`,
          nextStatus: "REVERTED",
          rows: savedBatch?.rows ?? parsedRows ?? [],
          appliedRevisionIdForBatch: applied.id,
        });
      }

      const rows = Array.isArray(parsedRows) ? parsedRows : [];
      if (rows.length === 0) {
        throw new Error("No changed rows supplied for bulk recoding");
      }

      const quotaManager = getAuthoringQuotaManager();
      let lease;
      try {
        lease = await quotaManager.acquireLease(auth.userSub, "BULK_RECODE", rows.length);
      } catch (err) {
        if (err instanceof AuthoringQuotaExceededError) {
          throw new Error(err.message);
        }
        throw err;
      }

      try {
        const baseRevisionId = params.baseRevisionId ?? project.headRevisionId;
        const batch = await gqlClient.createBulkRecodeBatch({
          projectId,
          baseRevisionId,
          rows,
        });

        const rowsNeedingLlm = rows.filter((r) => r.needsLlmRecode);
        const recodedByKey = new Map<string, AuthoringCardEntry["cardDesc"]>();
        const bulkProviderOptions = buildPromptCacheProviderOptions(
          "spellsource-bulk-recode",
          project.id
        );
        let totalCachedPromptTokens = 0;

        if (rowsNeedingLlm.length > 0) {
          const { models } = getServerConfig().authoring;
          const registry = getAuthoringModelRegistry();
          let resolvedModel: ReturnType<typeof registry.resolveModel> | null = null;
          if (Boolean(models.openAiApiKey) || Boolean(models.modelsJson)) {
            try {
              resolvedModel = registry.resolveModel(params.modelId ?? undefined);
            } catch {
              resolvedModel = null;
            }
          }

          if (resolvedModel) {
            const { choice, model } = resolvedModel;
            const chunkSize = 8;
            for (let offset = 0; offset < rowsNeedingLlm.length; offset += chunkSize) {
              const chunk = rowsNeedingLlm.slice(offset, offset + chunkSize);
              const promptText = `Recode the following edited Spellsource card rows into valid, complete CardDesc JSON matching their updated description and stats.\n\nROWS:\n${canonicalJsonStringify(
                chunk.map((r) => ({
                  cardKey: r.cardKey,
                  targetCardDesc: { ...r.originalCardDesc, ...r.editedFields },
                })),
                2
              )}`;
              const { object, usage } = await runWithChildSpan(
                "workshop.bulk_recode",
                {
                  kind: SpanKind.CLIENT,
                  attributes: {
                    [ENDUSER_ID_ATTR]: auth.userSub,
                    "spellsource.project_id": projectId,
                    "gen_ai.operation.name": "chat",
                    "gen_ai.request.model": choice.modelId,
                    "gen_ai.system_instructions": AUTHORING_SYSTEM_PROMPT,
                    "gen_ai.input.messages": JSON.stringify([
                      { role: "user", content: promptText },
                    ]),
                  },
                },
                async (span) => {
                  const out = await generateValidated(async (correction) => {
                    const result = await generateObject({
                      model,
                      schema: RecodedBatchSchema,
                      system: AUTHORING_SYSTEM_PROMPT + correction,
                      providerOptions: {
                        openai: {
                          ...bulkProviderOptions.openai,
                          reasoningEffort: "medium",
                        },
                      },
                      prompt: promptText,
                    });
                    const keys = new Set(chunk.map((row) => row.cardKey));
                    if (
                      result.object.cards.some((card) => !keys.delete(card.cardKey)) ||
                      keys.size
                    ) {
                      throw new InvalidModelOutput(
                        "Expected one recoded card per requested key."
                      );
                    }
                    return result;
                  });
                  span.setAttribute(
                    "gen_ai.output.messages",
                    JSON.stringify([
                      { role: "assistant", content: JSON.stringify(out.object) },
                    ])
                  );
                  if (typeof out.usage?.inputTokens === "number") {
                    span.setAttribute("gen_ai.usage.input_tokens", out.usage.inputTokens);
                  }
                  if (typeof out.usage?.outputTokens === "number") {
                    span.setAttribute("gen_ai.usage.output_tokens", out.usage.outputTokens);
                  }
                  return out;
                }
              );

              for (const rec of object.cards) {
                recodedByKey.set(
                  rec.cardKey,
                  rec.cardDesc as AuthoringCardEntry["cardDesc"]
                );
              }

              const cacheReadTokens = extractCacheReadTokens(usage);
              totalCachedPromptTokens += cacheReadTokens;

              await quotaManager.recordUsage(gqlClient, {
                userSub: auth.userSub,
                projectId,
                kind: "LLM_TURN",
                modelOrQueue: choice.modelId,
                promptTokens: usage?.inputTokens ?? 0,
                completionTokens: usage?.outputTokens ?? 0,
                cachedTokens: cacheReadTokens,
              });
            }
          }
        }

        const candidateCardsMap: CardsMap = JSON.parse(
          JSON.stringify(project.headRevision?.cardsMap ?? {})
        );

        const preparedRows: BulkRecodeRow[] = rows.map((row) => {
          const rawProposed =
            recodedByKey.get(row.cardKey) ??
            (row.needsLlmRecode
              ? synthesizeFallbackCardDescFromText(row)
              : { ...row.originalCardDesc, ...row.editedFields });

          const check = validateAndNormalizeCardDesc(row.cardKey, rawProposed);
          candidateCardsMap[row.cardKey] = {
            ...candidateCardsMap[row.cardKey],
            cardKey: row.cardKey,
            cardDesc: check.normalizedCardDesc,
            dirtyDescriptionOnly: false,
          };

          return {
            ...row,
            proposedCardDesc: check.normalizedCardDesc,
            consistencyWarnings: check.warnings,
            consistencyErrors: check.errors,
            approved: check.valid,
          };
        });

        await gqlClient.updateBulkRecodeBatch({
          batchId: batch.id,
          status: "TESTING",
          rows: preparedRows,
        });

        const sandboxClient = new KubernetesAuthoringSandboxClient({
          userSub: auth.userSub,
          projectId,
        });
        const sandboxReport = await sandboxClient.validateAndTestCards({
          cardsMap: candidateCardsMap,
          fuzzGames: 3,
        });

        const reviewedRows: BulkRecodeRow[] = preparedRows.map((row) => {
          const cardRes = sandboxReport.cardResults[row.cardKey];
          const passed = Boolean(cardRes?.validSchema && cardRes?.jitCompiled);
          const assertions = sandboxReport.testAssertions.filter((a) =>
            a.name.includes(row.cardKey)
          );
          return {
            ...row,
            sandboxPassed: passed,
            sandboxAssertions: assertions,
            approved: passed,
          };
        });

        const readyBatch = await gqlClient.updateBulkRecodeBatch({
          batchId: batch.id,
          status: "READY_FOR_REVIEW",
          rows: reviewedRows,
        });

        return {
          resultJson: JSON.stringify({
            status: 200,
            batch: readyBatch,
            sandboxReport,
            promptCacheKey: bulkProviderOptions.openai.promptCacheKey,
            cacheReadTokens: totalCachedPromptTokens,
          }),
          revision: null,
          project: null,
        };
      } catch (error) {
        recordFailure(error);
        throw new Error("Could not update the selected cards. Try again.");
      } finally {
        await lease.release();
      }
    }
  );
}

// ---------------------------------------------------------------------------
// 5. Share Play & Opponent Invites (from share-play.ts)
// ---------------------------------------------------------------------------
interface MatchInvitePayload {
  inviteId: string;
  kind: "workshop-opponent" | "workshop-choice";
  ticket: string;
  hostSub: string;
  matchTarget: string;
  expiresAt: string;
}

const MATCH_INVITE_TTL_SECONDS = 3600;
const MATCH_INVITE_KEY_PREFIX = "workshop:match-invite:";
const fallbackMatchInvites = new Map<string, MatchInvitePayload>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function matchInviteRedisKey(inviteId: string): string {
  return `${MATCH_INVITE_KEY_PREFIX}${inviteId}`;
}

async function createOpenFgaMatchInvite(params: {
  hostSub: string;
  hostAccessToken: string;
  projectId?: string | null;
  kind: "workshop-opponent" | "workshop-choice";
  ticket: string;
  matchSessionId?: string | null;
  lobbyId?: string | null;
}): Promise<string> {
  const expiresAt = new Date(Date.now() + MATCH_INVITE_TTL_SECONDS * 1000).toISOString();
  const matchTarget = params.matchSessionId || params.lobbyId || params.ticket;
  const sharing = getAuthoringSharingService();
  const record = await sharing.createOrUpdateShareLink({
    actorSub: params.hostSub,
    scope: params.kind === "workshop-choice" ? "MATCH_CHOICE" : "MATCH_OPPONENT",
    projectId: params.projectId ?? "",
    matchSessionId: params.matchSessionId ?? null,
    lobbyId: params.lobbyId ?? null,
    title: "Workshop Opponent Invitation",
    role: "OPPONENT",
    requiresAuth: false,
    expiresAt,
    auth: {
      userSub: params.hostSub,
      accessToken: params.hostAccessToken,
      isGuest: false,
    },
  });

  const payload: MatchInvitePayload = {
    inviteId: record.id,
    kind: params.kind,
    ticket: params.ticket,
    hostSub: params.hostSub,
    matchTarget,
    expiresAt,
  };
  fallbackMatchInvites.set(record.id, payload);
  if (getServerConfig().redis.enabled) {
    const opt = getOptionalRedisClient();
    if (opt) {
      await opt
        .set(
          matchInviteRedisKey(record.id),
          JSON.stringify(payload),
          "EX",
          MATCH_INVITE_TTL_SECONDS
        )
        .catch(() => undefined);
    }
  }
  return record.id;
}

async function readOpenFgaMatchInvite(
  inviteId: unknown
): Promise<MatchInvitePayload | null> {
  if (typeof inviteId !== "string" || !UUID_RE.test(inviteId.trim())) {
    return null;
  }
  const cleanId = inviteId.trim();
  let payload: MatchInvitePayload | null = null;
  if (getServerConfig().redis.enabled) {
    const opt = getOptionalRedisClient();
    if (opt) {
      const raw = await opt.get(matchInviteRedisKey(cleanId)).catch(() => null);
      if (raw) payload = JSON.parse(raw) as MatchInvitePayload;
    }
  }
  if (!payload) {
    payload = fallbackMatchInvites.get(cleanId) ?? null;
  }
  if (!payload || Date.parse(payload.expiresAt) <= Date.now()) {
    fallbackMatchInvites.delete(cleanId);
    return null;
  }

  const fga = getAuthoringOpenFgaClient();
  const redeemableByGuest = await fga.check(
    {
      user: "guest:*",
      relation: "can_redeem_guest",
      object: fgaInvite(cleanId),
    },
    { context: { current_time: new Date().toISOString() } }
  );
  if (!redeemableByGuest) return null;
  return payload;
}

export async function queryAuthoringSharedCardPreview(params: {
  auth: ResolvedAuthoringAuth | null;
  projectId: string;
  cardKey?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<string | null> {
  return runWithChildSpan(
    "authoring.share_play.preview",
    { attributes: { "spellsource.project_id": params.projectId } },
    async () => {
      if (!params.projectId) throw new Error("projectId is required");
      const gqlClient =
        params.gqlClient ??
        new AuthoringGraphQLDataClient(
          {
            userSub: params.auth?.userSub ?? "",
            accessToken: params.auth?.accessToken ?? "",
          },
          { allowAnonymous: true }
        );
      const preview = await gqlClient.getSharedCardPreview({
        projectId: params.projectId,
        cardKey: params.cardKey ?? undefined,
      });
      return preview ? JSON.stringify(preview) : null;
    }
  );
}

export async function executeMutateAuthoringSharePlay(params: {
  auth: ResolvedAuthoringAuth | null;
  operation: string;
  payloadJson: string;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<Record<string, unknown>> {
  return runWithChildSpan(
    `authoring.share_play.${params.operation}`,
    {},
    async () => {
      let userSub = params.auth?.userSub ?? "";
      const accessToken = params.auth?.accessToken ?? "";
      let isGuest = Boolean(params.auth?.isGuest);
      if (accessToken && !userSub) {
        const claims = decodeJwtClaimsUnverified(accessToken);
        userSub = claims.sub ?? "";
        isGuest = isGuest || isGuestUsername(claims.preferredUsername);
      }

      const gqlClient =
        params.gqlClient ??
        new AuthoringGraphQLDataClient(
          { userSub, accessToken },
          { allowAnonymous: true }
        );

      const body = (params.payloadJson ? JSON.parse(params.payloadJson) : {}) as {
        resumeToken?: string;
        opponent?: boolean;
        opponentDecks?: unknown;
        lobbyId?: string;
        deckId?: string;
        inspect?: boolean;
        previousResumeToken?: string;
        token?: string;
        projectId?: string | null;
        cardKey?: string;
        sessionId?: string;
        playerSecret?: string;
        actionIndex?: number;
        webgl?: boolean;
      };

      const op = params.operation || "start_shared_match";

      try {
        if (
          op === "invitation_link" ||
          op === "invite_opponent" ||
          op === "join_opponent" ||
          op === "host_decks" ||
          op === "opponent_ready"
        ) {
          if (op !== "join_opponent") {
            if (!userSub || isGuest) {
              return { status: 403, error: "Sign in with a full Spellsource account to host invitations." };
            }
            const hostClient = params.gqlClient ?? new AuthoringGraphQLDataClient({ userSub, accessToken });
            const prepared = body.projectId && preparedSession(body.projectId);
            if (op === "invitation_link" || (op === "opponent_ready" && prepared)) {
              if (!body.lobbyId || !prepared || !userSub) {
                return { status: 400, error: "Invalid lobby parameters." };
              }
              const ready = !!(await selectedDeck(body.lobbyId, userSub, prepared));
              if (op === "opponent_ready") return { status: 200, ready };
              const inviteId = await createOpenFgaMatchInvite({
                hostSub: userSub,
                hostAccessToken: accessToken,
                projectId: body.projectId,
                kind: "workshop-choice",
                ticket: body.lobbyId,
                lobbyId: body.lobbyId,
              });
              return { status: 200, token: inviteId, ready };
            }

            const receipt = await readMatchReceipt(accessToken, body.resumeToken);
            if (!receipt?.sessionId || !userSub) {
              return { status: 403, error: "Open your playtest before inviting an opponent." };
            }
            if (op === "host_decks") {
              const decks = await playableDecks(hostClient);
              return {
                status: 200,
                decks: decks.map(({ id, name }) => ({ id, name })),
              };
            }
            if (op === "opponent_ready") {
              if (!body.lobbyId) return { status: 400, error: "lobbyId required" };
              return {
                status: 200,
                ready: !!(await selectedDeck(body.lobbyId, userSub, receipt.sessionId)),
              };
            }
            if (body.opponentDecks) {
              const lobbyId = await offerDecks(
                hostClient,
                userSub,
                receipt.sessionId,
                body.opponentDecks
              );
              const inviteId = await createOpenFgaMatchInvite({
                hostSub: userSub,
                hostAccessToken: accessToken,
                projectId: body.projectId,
                kind: "workshop-choice",
                ticket: lobbyId,
                matchSessionId: receipt.sessionId,
                lobbyId,
              });
              return { status: 200, token: inviteId, lobbyId };
            }

            const previous = await readMatchReceipt(
              accessToken,
              body.previousResumeToken
            );
            const origin = previous?.sessionId || prepared;
            if (
              body.lobbyId &&
              (receipt.opponentLobby !== body.lobbyId ||
                !origin ||
                origin === receipt.sessionId ||
                !(await selectedDeck(body.lobbyId, userSub, origin)))
            ) {
              return { status: 403, error: "Invalid opponent lobby origin." };
            }
            if (body.lobbyId) {
              const published = await publishedSeat(body.lobbyId);
              if (published) {
                return published === receipt.sessionId
                  ? { status: 200, ready: true }
                  : { status: 409, error: "Seat conflict." };
              }
              const { isInMatch } = await hostClient.executeGraphQL<{
                isInMatch?: string;
              }>("query {isInMatch}");
              if (String(isInMatch) !== receipt.serverGameId) {
                return { status: 202, ready: false };
              }
            }
            const result = await hostClient.executeGraphQL<{
              inviteAuthoringOpponent: string;
            }>(
              "mutation InviteOpponent($id: String!) { inviteAuthoringOpponent(sessionId: $id) }",
              { id: receipt.sessionId }
            );
            if (body.lobbyId && origin) {
              await publishSeat(
                body.lobbyId,
                userSub,
                origin,
                receipt.sessionId,
                result.inviteAuthoringOpponent
              );
              return { status: 200, ready: true };
            }
            const inviteId = await createOpenFgaMatchInvite({
              hostSub: userSub,
              hostAccessToken: accessToken,
              projectId: body.projectId,
              kind: "workshop-opponent",
              ticket: result.inviteAuthoringOpponent,
              matchSessionId: receipt.sessionId,
            });
            return { status: 200, token: inviteId };
          }

          // join_opponent
          const invite = await readOpenFgaMatchInvite(body.token);
          if (!invite) {
            return {
              status: 410,
              error: "This invitation has expired. Ask the host for a new link.",
            };
          }
          if (body.inspect && invite.kind === "workshop-opponent") {
            return { status: 200, mode: "assigned" };
          }
          if (!accessToken || !userSub) {
            return { status: 401, error: "Guest session required before joining opponent seat." };
          }

          const fga = getAuthoringOpenFgaClient();
          const principal = fgaPrincipal(userSub, isGuest);
          const canRedeem = await fga.check(
            {
              user: principal,
              relation: isGuest ? "can_redeem_guest" : "can_redeem_user",
              object: fgaInvite(invite.inviteId),
            },
            { context: { current_time: new Date().toISOString() } }
          );
          if (!canRedeem) {
            return {
              status: 410,
              error: "This invitation has expired. Ask the host for a new link.",
            };
          }
          await fga.writeTuples([
            {
              user: principal,
              relation: "redeemed_viewer",
              object: fgaInvite(invite.inviteId),
            },
          ]);
          const canControlOpponentSeat = await fga.check({
            user: principal,
            relation: "can_control_seat1",
            object: fgaMatchSession(invite.matchTarget),
          });
          if (!canControlOpponentSeat) {
            return { status: 403, error: "You do not have access to this opponent seat." };
          }

          let ticket = invite.ticket;
          if (invite.kind === "workshop-choice") {
            const result = await selectDeck(
              gqlClient,
              ticket,
              userSub,
              body.inspect ? undefined : body.deckId
            );
            if (!result) {
              return { status: 409, error: "This seat or deck is unavailable." };
            }
            if (result.choices) return { status: 200, ...result };
            if (body.inspect || !result.ticket) return { status: 202, waiting: true };
            ticket = result.ticket;
          }
          const { joinAuthoringOpponent: match } = await gqlClient.executeGraphQL<{
            joinAuthoringOpponent: {
              sessionId: string;
              gameId: string;
              playerKey: string;
              playerSecret: string;
            };
          }>(
            "mutation JoinOpponent($ticket: String!) { joinAuthoringOpponent(ticket: $ticket) { sessionId gameId playerKey playerSecret } }",
            { ticket }
          );
          return {
            status: 200,
            match,
            ...(await matchCredentials(accessToken, match, undefined, {
              isOpponent: true,
            })),
          };
        }

        if (op === "resume_match") {
          return resolveResumedMatchSeat(gqlClient, accessToken, body.resumeToken);
        }

        const wantsWebGL =
          body.webgl === true &&
          ((op === "play_snapshot" && body.token) ||
            (op === "start_shared_match" && body.cardKey));

        if (op === "play_snapshot") {
          if (!body.token) {
            return { status: 400, error: "Play link required" };
          }
          if (UUID_RE.test(body.token) && userSub) {
            const sharing = getAuthoringSharingService();
            const resolved = await sharing
              .resolveShareLinkAsync(body.token, { userSub, accessToken, isGuest })
              .catch(() => null);
            if (resolved) {
              await sharing
                .acceptShareLink({
                  userSub,
                  isGuest,
                  inviteId: resolved.id,
                  auth: { userSub, accessToken, isGuest },
                })
                .catch(() => undefined);
            }
          }
          const match = await gqlClient.startSharedSnapshotMatch(body.token);
          if (wantsWebGL && accessToken) {
            await retirePreviousMatch(
              gqlClient,
              accessToken,
              body.previousResumeToken,
              match.sessionId
            );
          }
          return {
            status: 200,
            match,
            ...(wantsWebGL && accessToken
              ? await matchCredentials(accessToken, match)
              : {}),
          };
        }

        if (op === "start_shared_match") {
          if (!body.cardKey) {
            return { status: 400, error: "cardKey is required" };
          }
          const match = await gqlClient.startSharedAuthoringMatch({
            projectId: body.projectId ?? null,
            cardKey: body.cardKey,
          });
          if (wantsWebGL && accessToken) {
            await retirePreviousMatch(
              gqlClient,
              accessToken,
              body.previousResumeToken,
              match.sessionId
            );
          }
          return {
            status: 200,
            match,
            ...(wantsWebGL && accessToken
              ? await matchCredentials(accessToken, match)
              : {}),
          };
        }

        if (op === "play_action") {
          if (
            !body.sessionId ||
            !body.playerSecret ||
            typeof body.actionIndex !== "number"
          ) {
            return {
              status: 400,
              error: "sessionId, playerSecret, and numeric actionIndex are required",
            };
          }
          const match = await gqlClient.playAuthoringMatchAction({
            sessionId: body.sessionId,
            playerSecret: body.playerSecret,
            actionIndex: body.actionIndex,
          });
          return {
            status: 200,
            match,
            ...(wantsWebGL && accessToken
              ? await matchCredentials(accessToken, match)
              : {}),
          };
        }

        return { status: 400, error: `Unsupported share-play operation '${op}'` };
      } catch (err: unknown) {
        recordFailure(err);
        const msg = String(err);
        if (/Invitation expired/.test(msg)) {
          return { status: 410, error: "This invitation has expired." };
        }
        if (
          /Invitation unavailable|cannot accept another player|Finish the current playtest/.test(
            msg
          )
        ) {
          return {
            status: 409,
            error:
              "This seat is unavailable. Check the current match or ask the host for a new link.",
          };
        }
        if (/private|not found|not authorized|unauthorized|42501/i.test(msg)) {
          return {
            status: 403,
            error: "You don’t have access to this project or match.",
          };
        }
        return {
          status: 500,
          error: /startAuthoringMatch|authoringMatchState/.test(msg)
            ? sanitizeWorkshopErrorText(err, "match")
            : "The game could not start. Please try again.",
        };
      }
    }
  );
}

// ---------------------------------------------------------------------------
// 6. Client Error Telemetry (from client-error.ts)
// ---------------------------------------------------------------------------
const clientErrorReportSchema = z.object({
  source: z.enum(clientFailureSources),
  name: z.string().max(100),
  message: z.string().max(4096),
  stack: z.string().max(8192).optional().nullable(),
  buildId: z
    .string()
    .regex(/^[\w.-]{1,200}$/)
    .optional()
    .nullable(),
  action: z.string().max(150).optional().nullable(),
  width: z.number().int().optional().nullable(),
  height: z.number().int().optional().nullable(),
  dpr: z.number().optional().nullable(),
  heapBytes: z.number().int().nonnegative().optional().nullable(),
});

function cleanDiag(value: string): string {
  return sanitizeTelemetryString(redactClientDiagnostic(value));
}

export async function executeReportAuthoringClientError(
  rawInput: unknown
): Promise<boolean> {
  const parsed = clientErrorReportSchema.safeParse(rawInput);
  if (!parsed.success) return false;
  const { source, name, message, stack, buildId, width, height, dpr, action, heapBytes } =
    parsed.data;
  await runWithChildSpan(
    "spellsource.client." + source,
    {
      attributes: {
        "spellsource.webgl.build_id": buildId ?? undefined,
        "spellsource.canvas.width": width ?? undefined,
        "spellsource.canvas.height": height ?? undefined,
        "spellsource.canvas.dpr": dpr ?? undefined,
        "spellsource.webgl.heap_bytes": heapBytes ?? undefined,
        "spellsource.action": action ? cleanDiag(action) : undefined,
      },
    },
    async (span) => {
      const error = new Error(cleanDiag(message));
      error.name = cleanDiag(name);
      error.stack = stack ? cleanDiag(stack) : undefined;
      recordFailure(error, span);
    }
  );
  return true;
}

// ---------------------------------------------------------------------------
// 7. Rogue Run Card Authoring (from rogue-run.ts)
// ---------------------------------------------------------------------------
const ROGUE_RUN_SELECTION = `
  id
  state
  heroClass
  deck
  opponentDeck
  opponentInfo
  gold
  lives
  bossesDefeated
  currentChoice {
    id
    type
    cards
    packSize
    canPick
    canReroll
  }
`;

export async function queryAuthoringRogueRun(params: {
  auth: ResolvedAuthoringAuth;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<string> {
  return runWithChildSpan("authoring.rogue_run.current", {}, async () => {
    const gqlClient = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
    const data = await gqlClient.executeGraphQL<{
      currentRogueRun: Record<string, unknown> | null;
    }>(`query CurrentAuthoringRogueRun { currentRogueRun { ${ROGUE_RUN_SELECTION} } }`);
    return JSON.stringify({ rogueRun: data.currentRogueRun ?? null });
  });
}

export async function executeMutateAuthoringRogueRun(params: {
  auth: ResolvedAuthoringAuth;
  action: string;
  payloadJson?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<string> {
  return runWithChildSpan(`authoring.rogue_run.${params.action}`, {}, async () => {
    const gqlClient = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
    const body = (params.payloadJson ? JSON.parse(params.payloadJson) : {}) as {
      heroClass?: string;
      choiceId?: string | number;
      name?: string;
      cardType?: string;
      manaCost?: number;
      attack?: number;
      hp?: number;
      description?: string;
      artSpriteNamed?: string | null;
    };

    try {
      if (params.action === "start") {
        const heroClass = (body.heroClass || "BLUE").trim().toUpperCase();
        const started = await gqlClient.executeGraphQL<{
          startRogueRun: Record<string, unknown>;
        }>(
          `mutation StartAuthoringRogueRun($heroClass: String!) {
            startRogueRun(heroClass: $heroClass) {
              ${ROGUE_RUN_SELECTION}
            }
          }`,
          { heroClass }
        );
        return JSON.stringify({ rogueRun: started.startRogueRun });
      }

      let resolvedChoiceId = body.choiceId != null ? String(body.choiceId) : "";
      if (!resolvedChoiceId) {
        const active = await gqlClient.executeGraphQL<{
          currentRogueRun: {
            id: string;
            state: string;
            currentChoice?: { id?: string | null; type?: string | null } | null;
          } | null;
        }>(
          `query ActiveRogueChoiceLookup { currentRogueRun { id state currentChoice { id type } } }`
        );

        if (!active.currentRogueRun) {
          throw new Error(
            "No active Rogue Run found. Start a Rogue Run first to add an authored card."
          );
        }
        if (!active.currentRogueRun.currentChoice?.id) {
          throw new Error(
            `Active Rogue Run #${active.currentRogueRun.id} is in ${active.currentRogueRun.state} state without an open reward choice.`
          );
        }
        if (active.currentRogueRun.currentChoice.type !== "EQUIPMENT") {
          throw new Error(
            "Card authoring is only available on equipment or treasure rewards."
          );
        }
        resolvedChoiceId = String(active.currentRogueRun.currentChoice.id);
      }

      const name = (body.name ?? "").trim();
      if (!name) {
        throw new Error("Card name is required");
      }

      const result = await gqlClient.executeGraphQL<{
        authorRogueChoiceCard: {
          cardId: string;
          cardJson: string;
          rogueRun: Record<string, unknown>;
        };
      }>(
        `mutation AuthorCardForRogueRun($input: AuthorRogueChoiceCardInput!) {
          authorRogueChoiceCard(input: $input) {
            cardId
            cardJson
            rogueRun {
              ${ROGUE_RUN_SELECTION}
            }
          }
        }`,
        {
          input: {
            choiceId: resolvedChoiceId,
            name,
            cardType: (body.cardType || "MINION").toUpperCase(),
            manaCost: typeof body.manaCost === "number" ? body.manaCost : 3,
            attack: typeof body.attack === "number" ? body.attack : 3,
            hp: typeof body.hp === "number" ? body.hp : 4,
            description: body.description ?? "",
            artSpriteNamed: body.artSpriteNamed ?? null,
          },
        }
      );

      return JSON.stringify(result.authorRogueChoiceCard);
    } catch (err) {
      recordFailure(err);
      throw err instanceof Error ? err : new Error("Could not add this card to the run.");
    }
  });
}
