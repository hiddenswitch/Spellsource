import type { PlayableMatchEntity, PlayableSpellAction } from "./authoring-types";

interface FlattenedActionButton {
  actionIndex: number;
  label: string;
  isSharedCardAction: boolean;
  isEndTurn: boolean;
}

export function flattenPlayableActions(
  actions: PlayableSpellAction[] | undefined,
  entities: PlayableMatchEntity[],
  sharedCardId: string
): FlattenedActionButton[] {
  if (!actions || actions.length === 0) return [];
  const entityById = new Map<number, PlayableMatchEntity>();
  for (const e of entities) {
    entityById.set(e.id, e);
  }

  const out: FlattenedActionButton[] = [];
  const seen = new Set<number>();

  const pushAction = (
    idx: number,
    label: string,
    sourceEntity: PlayableMatchEntity | undefined,
    actionType: string
  ) => {
    if (idx < 0 || seen.has(idx)) return;
    seen.add(idx);
    out.push({
      actionIndex: idx,
      label,
      isSharedCardAction: sourceEntity?.cardId === sharedCardId,
      isEndTurn: actionType === "END_TURN",
    });
  };

  for (const act of actions) {
    const src = entityById.get(act.sourceId);
    const srcLabel = src?.name || act.description || act.actionType;

    if (act.actionType === "END_TURN" && act.action >= 0) {
      pushAction(act.action, "End Turn", src, act.actionType);
      continue;
    }

    if (act.targetKeyToActions && act.targetKeyToActions.length > 0) {
      // Collapse duplicate battlefield placement indices for the same untargeted summon so buttons stay concise
      let addedUntargetedSummon = false;
      for (const pair of act.targetKeyToActions) {
        if (pair.target <= 0 && act.actionType === "SUMMON") {
          if (addedUntargetedSummon) continue;
          addedUntargetedSummon = true;
          pushAction(pair.action, `Play ${srcLabel}`, src, act.actionType);
        } else {
          const tgt = entityById.get(pair.target);
          const tgtLabel = tgt
            ? `${tgt.name}${tgt.owner === 1 ? " (Enemy)" : " (Friendly)"}`
            : pair.friendlyBattlefieldIndex >= 0
            ? `Slot ${pair.friendlyBattlefieldIndex + 1}`
            : `Target #${pair.target}`;
          const verb = act.actionType === "PHYSICAL_ATTACK" ? "Attack" : `Play ${srcLabel} →`;
          pushAction(
            pair.action,
            act.actionType === "PHYSICAL_ATTACK"
              ? `${srcLabel}: ${verb} ${tgtLabel}`
              : `${verb} ${tgtLabel}`,
            src,
            act.actionType
          );
        }
      }
    }

    if (act.choices && act.choices.length > 0) {
      for (const choice of act.choices) {
        if (choice.targetKeyToActions && choice.targetKeyToActions.length > 0) {
          for (const pair of choice.targetKeyToActions) {
            const tgt = entityById.get(pair.target);
            pushAction(
              pair.action,
              `${choice.description || srcLabel}${tgt ? ` → ${tgt.name}` : ""}`,
              src,
              choice.actionType
            );
          }
        } else if (choice.action >= 0) {
          pushAction(choice.action, choice.description || srcLabel, src, choice.actionType);
        }
      }
    }

    if (act.action >= 0) {
      const label =
        act.actionType === "SPELL" || act.actionType === "EQUIP_WEAPON" || act.actionType === "SUMMON"
          ? `Play ${srcLabel}`
          : act.actionType === "HERO_POWER"
          ? `Hero Power: ${srcLabel}`
          : act.description || `Use ${srcLabel}`;
      pushAction(act.action, label, src, act.actionType);
    }
  }

  return out.sort((a, b) => {
    if (a.isSharedCardAction !== b.isSharedCardAction) {
      return a.isSharedCardAction ? -1 : 1;
    }
    if (a.isEndTurn !== b.isEndTurn) {
      return a.isEndTurn ? 1 : -1;
    }
    return a.actionIndex - b.actionIndex;
  });
}
