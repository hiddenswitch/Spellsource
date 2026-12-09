import type { NextApiRequest, NextApiResponse } from "next";
import { generateObject } from "ai";
import { z } from "zod";
import { getSessionDirect } from "../auth/[...nextauth]";
import type { AuthoringCardEntry, BulkRecodeRow, CardsMap } from "../../../lib/authoring-types";
import {
  buildBatchApplyPatches,
  buildBatchRevertPatches,
  validateAndNormalizeCardDesc,
} from "../../../lib/card-consistency";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../../../server/authoring/k8s-sandbox-client";
import {
  buildPromptCacheProviderOptions,
  extractCacheReadTokens,
  getAuthoringModelRegistry,
} from "../../../server/authoring/model-registry";
import {
  AuthoringQuotaExceededError,
  getAuthoringQuotaManager,
} from "../../../server/authoring/quotas";
import { canonicalJsonStringify } from "../../../server/authoring/core/types";
import { AUTHORING_SYSTEM_PROMPT } from "../../../server/authoring/tools";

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
    const attrs = { ...(merged.attributes ?? {}) };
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
          ...( /all enemy minions/i.test(descText) ? { target: "ENEMY_MINIONS" } : {}),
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

export default async function bulkRecodeHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const session = await getSessionDirect(req);
  const userSub = session?.token?.sub;
  const accessToken = (session?.token?.accessToken as string | undefined) ?? "";

  if (!userSub) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const body = (typeof req.body === "string" ? JSON.parse(req.body) : req.body) as {
    action?: "commit_recode" | "apply_approved" | "revert_batch";
    projectId?: string;
    baseRevisionId?: string;
    batchId?: string;
    rows?: BulkRecodeRow[];
    approvedCardKeys?: string[];
    batchCardKeys?: string[];
    modelId?: string;
  };

  const projectId = body.projectId?.trim();
  if (!projectId) {
    res.status(400).json({ error: "projectId is required" });
    return;
  }

  const gqlClient = new AuthoringGraphQLDataClient({ userSub, accessToken });
  const project = await gqlClient.getProject(projectId);
  if (!project) {
    res.status(404).json({ error: `Project ${projectId} not found` });
    return;
  }

  const action = body.action ?? "commit_recode";

  const savedBatch = body.batchId && (action === "apply_approved" || action === "revert_batch")
    ? await gqlClient.getBulkRecodeBatch(body.batchId) : null;
  if (body.batchId && (!savedBatch || savedBatch.projectId !== projectId)) {
    return res.status(404).json({ error: "Batch not found in this project" });
  }

  if (action === "apply_approved") {
    if (savedBatch && savedBatch.status !== "READY_FOR_REVIEW") {
      return res.status(409).json({ error: "This batch is no longer awaiting review." });
    }
    const rows = savedBatch?.rows ?? body.rows ?? [];
    const approvedSet = new Set(body.approvedCardKeys ?? rows.map((r) => r.cardKey));
    const baseId = savedBatch?.baseRevisionId ?? body.baseRevisionId ?? project.headRevisionId;
    const base = project.revisions?.find(revision => revision.id === baseId);
    if (!base) return res.status(409).json({ error: "The reviewed revision is unavailable." });
    const { patches, nextCardsMap } = buildBatchApplyPatches(base.cardsMap, rows, approvedSet);

    const committed = await gqlClient.commitProjectPatch({
      projectId,
      expectedBaseRevisionId: baseId,
      patches,
      proposedCardsMap: nextCardsMap,
      source: "BULK_APPLY",
      summary: `Applied ${approvedSet.size} approved spreadsheet recoded card(s)`,
    });

    if (!committed.ok) {
      res.status(409).json({ error: "A reviewed card changed. Review the latest revision before retrying.", conflict: committed.conflict });
      return;
    }

    if (body.batchId) {
      await gqlClient.updateBulkRecodeBatch({
        batchId: body.batchId,
        status: "APPLIED",
        rows,
        appliedRevisionId: committed.revision.id,
      });
    }

    res.status(200).json({ revision: committed.revision });
    return;
  }

  if (action === "revert_batch") {
    if (savedBatch && savedBatch.status !== "APPLIED") {
      return res.status(409).json({ error: "Only an applied batch can be reverted." });
    }
    const appliedId = savedBatch?.appliedRevisionId ?? body.baseRevisionId;
    const applied = project.revisions?.find(revision => revision.id === appliedId);
    const parent = project.revisions?.find(revision => revision.id === applied?.parentRevisionId);
    if (!applied || !parent || applied.source !== "BULK_APPLY") {
      return res.status(409).json({ error: "The applied batch revision is unavailable." });
    }
    const keys = body.batchCardKeys ?? savedBatch?.rows.map(row => row.cardKey) ?? [];
    const { patches, revertedCardsMap } = buildBatchRevertPatches(applied.cardsMap, parent.cardsMap, keys);

    const committed = await gqlClient.commitProjectPatch({
      projectId,
      expectedBaseRevisionId: applied.id,
      patches,
      proposedCardsMap: revertedCardsMap,
      source: "REVERT",
      summary: `Reverted bulk batch (${keys.length} card(s)) to prior state`,
    });

    if (!committed.ok) {
      res.status(409).json({ error: "A reviewed card changed. Review the latest revision before retrying.", conflict: committed.conflict });
      return;
    }

    if (body.batchId) {
      await gqlClient.updateBulkRecodeBatch({
        batchId: body.batchId,
        status: "REVERTED",
        rows: savedBatch?.rows ?? body.rows ?? [],
        appliedRevisionId: applied.id,
      });
    }

    res.status(200).json({ revision: committed.revision });
    return;
  }

  // action === "commit_recode": Explicit user commit of dirty rows to LLM recoding + sandbox tests
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (rows.length === 0) {
    res.status(400).json({ error: "No changed rows supplied for bulk recoding" });
    return;
  }

  const quotaManager = getAuthoringQuotaManager();
  let lease;
  try {
    lease = await quotaManager.acquireLease(userSub, "BULK_RECODE", rows.length);
  } catch (err) {
    if (err instanceof AuthoringQuotaExceededError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    throw err;
  }

  try {
    const baseRevisionId = body.baseRevisionId ?? project.headRevisionId;
    const batch = await gqlClient.createBulkRecodeBatch({
      projectId,
      baseRevisionId,
      rows,
    });

    const rowsNeedingLlm = rows.filter((r) => r.needsLlmRecode);
    const recodedByKey = new Map<string, AuthoringCardEntry["cardDesc"]>();
    const bulkProviderOptions = buildPromptCacheProviderOptions("spellsource-bulk-recode", project.id);
    let totalCachedPromptTokens = 0;

    if (rowsNeedingLlm.length > 0) {
      const hasOpenAiKey = Boolean(process.env.OPENAI_API_KEY?.trim());
      const hasCustomModels = Boolean(process.env.AUTHORING_MODELS_JSON?.trim());

      if (hasOpenAiKey || hasCustomModels) {
        const registry = getAuthoringModelRegistry();
        const { choice, model } = registry.resolveModel(body.modelId);

        // Process in chunks of up to 8 cards sharing project glossary & class context
        const chunkSize = 8;
        for (let offset = 0; offset < rowsNeedingLlm.length; offset += chunkSize) {
          const chunk = rowsNeedingLlm.slice(offset, offset + chunkSize);
          const { object, usage } = await generateObject({
            model,
            schema: RecodedBatchSchema,
            system: AUTHORING_SYSTEM_PROMPT,
            providerOptions: bulkProviderOptions,
            prompt: `Recode the following edited Spellsource card rows into valid, complete CardDesc JSON matching their updated description and stats.\n\nROWS:\n${canonicalJsonStringify(
              chunk.map((r) => ({
                cardKey: r.cardKey,
                targetCardDesc: { ...r.originalCardDesc, ...r.editedFields },
              })),
              2
            )}`,
          });

          for (const rec of object.cards) {
            recodedByKey.set(
              rec.cardKey,
              rec.cardDesc as AuthoringCardEntry["cardDesc"]
            );
          }

          const cacheReadTokens = extractCacheReadTokens(usage);
          totalCachedPromptTokens += cacheReadTokens;

          await quotaManager.recordUsage(gqlClient, {
            userSub,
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
        ...(candidateCardsMap[row.cardKey] ?? {}),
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

    const sandboxClient = new KubernetesAuthoringSandboxClient({ userSub, projectId });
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

    res.setHeader("X-Spellsource-Prompt-Cache-Key", bulkProviderOptions.openai.promptCacheKey);
    res.setHeader("X-Spellsource-Cached-Prompt-Tokens", String(totalCachedPromptTokens));
    res.status(200).json({
      batch: readyBatch,
      sandboxReport,
      promptCacheKey: bulkProviderOptions.openai.promptCacheKey,
      cacheReadTokens: totalCachedPromptTokens,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: message });
  } finally {
    await lease.release();
  }
}
