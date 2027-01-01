import {z} from "zod";
import type {BattlefieldStudy} from "./battlefield-study";

type Fixture = typeof import("./approved-actor-cast-battlefield.json");

// Protobuf JSON omits scalar defaults, including the first player and slot.
const int = z.int32();
const sprite = z.looseObject({named: z.string().optional()});
const art = z.looseObject({
  particleHierarchyJson: z.string().optional(),
  cardLayoutJson: z.string().optional(),
  statusIcon: z.string().optional(),
  sprite: sprite.optional(),
  battlefieldSprite: sprite.optional(),
  cardSprite: sprite.optional(),
});
const entity = z.looseObject({
  id: int.default(0), owner: int.default(0), entityType: z.string().default("ANY"),
  cardId: z.string().optional(), host: int.optional(), art: art.optional(),
  location: z.object({zone: z.string().default("NONE"), index: int.default(0), player: int.optional()}).optional(),
});
type Entity = z.infer<typeof entity>;
const event = z.object({
  eventType: z.string(), id: int.default(0), description: z.string().optional(),
  value: int.optional(), isPowerHistory: z.boolean().default(false),
  source: entity.optional(), target: entity.optional(), targets: z.array(entity).default([]),
  damage: z.object({damageType: z.string().optional()}).optional(),
  performedGameAction: z.object({actionType: z.string()}).optional(),
  cardEvent: z.object({card: entity, showLocal: z.boolean().default(false)}).optional(),
  triggerFired: z.object({triggerSourceId: int.optional(), triggerTargetIds: z.array(int).default([])}).optional(),
  destroy: z.object({objects: z.array(z.object({
    source: entity.optional(), target: entity, aftermaths: z.array(entity).default([]),
  })).default([])}).optional(),
});
const state = z.object({
  entities: z.array(entity).nonempty(), turnState: z.string().optional(),
  isLocalPlayerTurn: z.boolean().default(false),
  powerHistory: z.array(event).optional(), hasPowerHistory: z.boolean().optional(),
});
const frame = z.object({
  messageType: z.enum(["ON_UPDATE", "ON_GAME_EVENT"]), localPlayerId: int.default(0),
  gameState: state.optional(), event: event.optional(), changes: z.object({ids: z.array(int).default([])}).optional(),
});
const combat = z.looseObject({version: z.literal(1), sourceId: int, targetId: int});
const tape = z.object({initial: frame, frames: z.array(frame).nonempty()});

// The private engine catalogue may rewrite shipped Unity names to asset URLs
// unavailable on the web host. Retain the study's local name for the same
// printing while keeping the engine's animation, pivot and status metadata.
function projectedArt(staged: Entity["art"], resolved: Entity["art"]) {
  // The preview may supply only a binding map. Keep the server's art,
  // including the character sprite, through every frame of this printing.
  const base = staged && resolved ? {...staged, ...resolved,
    ...(staged.particleHierarchyJson && {particleHierarchyJson: staged.particleHierarchyJson}),
    ...(staged.cardLayoutJson && {cardLayoutJson: staged.cardLayoutJson}),
    ...(staged.statusIcon && {statusIcon: staged.statusIcon}),
  } : resolved ?? staged;
  const named = staged?.sprite?.named;
  if (!named || /^(?:\/|https?:|data:)/i.test(named)) return base;
  const result = {...base, sprite: {...base?.sprite, named}};
  for (const key of ["battlefieldSprite", "cardSprite"] as const) {
    if (resolved?.[key]?.named?.startsWith("/art/")) result[key] = {...resolved[key], named};
  }
  return result;
}

function slot(e: Entity) {
  const zone = e.entityType === "PLAYER" ? "PLAYER" : e.location?.zone;
  return [e.owner, zone, zone === "BATTLEFIELD" || zone === "HAND" || zone === "GRAVEYARD" ? e.location?.index : 0].join("/");
}

function inventory(e: Entity) {
  return e.location?.zone === "DECK" || (e.location?.zone === "NONE" && e.id <= -1000000);
}

/** Overlay one engine-resolved attack on a staged gesture. This is a local
 * playback stream. Never forward live request IDs, offers or the other POV. */
export function stageResolvedCombat(message: Fixture, study: BattlefieldStudy, raw: unknown) {
  const viewer = message.localPlayerId;
  const head = combat.parse(raw);
  const {initial, frames} = tape.parse(viewer === 1 ? head.opponent : head.friend);
  if (study.action !== "attack" || initial.localPlayerId !== viewer || !initial.gameState ||
      frames.some(f => f.localPlayerId !== viewer) || frames.at(-1)?.messageType !== "ON_UPDATE") {
    throw new Error("The combat recording does not match this seat or is incomplete.");
  }

  const staged: Entity[] = message.gameState.entities;
  const actorPrograms = new Map(staged.filter(e => e.entityType === "MINION" && e.cardId && e.art?.particleHierarchyJson)
    .map(e => [e.cardId!, e.art!]));
  if (study.summonedActor) {
    const {cardId, sprite, particleHierarchyJson} = study.summonedActor;
    actorPrograms.set(cardId, {particleHierarchyJson, ...(sprite && {sprite:{named:sprite}})});
  }
  const slots = new Map(staged.filter(e => !inventory(e)).map(e => [slot(e), e]));
  const mapped = new Map<number, Entity>();
  const ids = new Map<number, number>();
  let next = Math.max(...staged.map(e => e.id)) + 1;
  function mapId(id: number) {
    if (id < 0) return ids.get(id) ?? id;
    if (!ids.has(id)) ids.set(id, next++);
    return ids.get(id)!;
  }

  // Bind only once. The same slot may contain a different unit after a
  // deathrattle, and an engine ID can collide with any authored hand/board ID.
  for (const e of initial.gameState.entities) {
    if (inventory(e)) continue;
    const match = slots.get(slot(e));
    if (!match || match.entityType !== e.entityType) continue;
    if (e.location?.zone === "BATTLEFIELD" && e.cardId && e.cardId !== match.cardId) {
      throw new Error("The recorded board has changed. Resolve this attack again.");
    }
    ids.set(e.id, match.id);
    if (e.location?.zone !== "HAND" || e.owner === viewer) mapped.set(e.id, match);
  }
  const sourceId = ids.get(head.sourceId);
  const targetId = ids.get(head.targetId);
  if (sourceId === undefined || targetId === undefined || sourceId !== message.actions.all[0]?.sourceId ||
      targetId !== study.targetIds[0]) throw new Error("The recording uses a different attacker or defender.");

  // Unspecified hand and pile slots exist only in the staged view. The engine
  // receives actual card IDs, never placeholder cards that might affect combat.
  const bound = new Set(ids.values());
  const extra = staged.filter(e => !bound.has(e.id) &&
    (e.location?.zone === "HAND" || e.location?.zone === "GRAVEYARD"));
  const decks = [0, 1].map(owner => {
    const backs = staged.filter(e => e.owner === owner && e.location?.zone === "DECK");
    let faces = staged.filter(e => e.owner === owner && e.location?.zone === "NONE" && inventory(e));
    let count = initial.gameState!.entities.filter(e => e.owner === owner && e.location?.zone === "DECK").length;
    const unspecified = backs.length - count;
    return (snapshot: Entity[]) => {
      const tokens = snapshot.filter(e => e.owner === owner && e.location?.zone === "DECK");
      const total = unspecified + tokens.length;
      while (backs.length < total) backs.push({id: next++, entityType: "CARD", owner,
        location: {zone: "DECK", player: owner, index: backs.length}});
      tokens.forEach((token, i) => ids.set(token.id, backs[i].id));
      if (tokens.length < count) {
        // A hidden draw can consume any known printing. Keep only copies
        // independently confirmed by the server's viewer-specific inventory.
        const remaining = snapshot.filter(e => e.owner === owner && inventory(e) && e.location?.zone === "NONE");
        faces = faces.filter(face => {
          const index = remaining.findIndex(card => card.cardId === face.cardId);
          if (index < 0) return false;
          remaining.splice(index, 1);
          return true;
        });
      }
      count = tokens.length;
      return [...backs.slice(0, total), ...faces];
    };
  });
  const locations = new Map<number, Entity["location"]>();
  function project(e: Entity): Entity {
    const id = mapId(e.id);
    const location = e.location ?? locations.get(e.id);
    const original = mapped.get(e.id);
    if (inventory(e) || location?.zone === "DECK" || (location?.zone === "HAND" && e.owner !== viewer)) {
      return {id, owner: e.owner, location, entityType: "CARD", uncensored: false};
    }
    // Carry authored imagery if an engine summary omits its face. Never merge
    // mutable flags from the previous frame (e.g. a shield has been consumed).
    const same = original && (!e.cardId || original.cardId === e.cardId);
    const result = {
      ...e, id, location,
      ...(same && {cardId: e.cardId || original.cardId, name: e.name ?? original.name,
        // Dead minions arrive as anonymous stand-ins with the proto default HERO.
        cardType: e.cardId ? e.cardType ?? original.cardType : original.cardType,
        description: e.description ?? original.description, art: projectedArt(original.art, e.art)}),
      ...(e.host !== undefined && {host: mapId(e.host)}),
    };
    if (e.cardId && location?.zone === "BATTLEFIELD") {
      // Tokens created by the actual trigger can enter an occupied slot with a new ID.
      const binding = actorPrograms.get(e.cardId);
      if (!same && binding && e.entityType === "MINION") result.art = projectedArt(binding, result.art);
      mapped.set(e.id, result);
    }
    return result;
  }
  function projectEvent(entry: z.infer<typeof event>) {
    const source = entry.source && project(entry.source);
    const targets = entry.targets.map(project);
    const target = entry.target ? project(entry.target) : targets.length === 1 ? targets[0] : undefined;
    if (entry.eventType === "PHYSICAL_ATTACK" && (!source || !target)) throw new Error("Missing combat actors.");
    if ((entry.eventType === "DAMAGE" || entry.eventType === "HEAL") && !target) throw new Error("Missing effect recipient.");
    return {
      ...entry, source, target, targets,
      isSourcePlayerLocal: source?.owner === viewer, isTargetPlayerLocal: target?.owner === viewer,
      ...(entry.cardEvent && {cardEvent: {...entry.cardEvent, card: project(entry.cardEvent.card)}}),
      ...(entry.triggerFired && {triggerFired: {
        triggerSourceId: entry.triggerFired.triggerSourceId === undefined ? undefined : mapId(entry.triggerFired.triggerSourceId),
        triggerTargetIds: entry.triggerFired.triggerTargetIds.map(mapId),
      }}),
      ...(entry.destroy && {destroy: {objects: entry.destroy.objects.map(o => ({
        source: o.source && project(o.source), target: project(o.target), aftermaths: o.aftermaths.map(project),
      }))}}),
    };
  }
  function projectState(snapshot: z.infer<typeof state>) {
    for (const e of snapshot.entities) locations.set(e.id, e.location);
    const entities = snapshot.entities.filter(e => !inventory(e)).map(project);
    for (const e of extra) {
      // Older recordings borrow example faces for an unspecified second
      // hand. Those examples may come from the other viewer's private hand.
      entities.push(e.location?.zone === "HAND" && (e.owner !== viewer || (e.owner === 1 && !study.opponentHand)) ?
        {id: e.id, owner: e.owner, entityType: "CARD", location: e.location, uncensored: false} : e);
    }
    for (const deck of decks) entities.push(...deck(snapshot.entities));
    if (new Set(entities.map(e => e.id)).size !== entities.length) throw new Error("Duplicate combat actor.");
    return {...snapshot, entities, turnNumber: study.turn, turnState: snapshot.turnState ?? message.gameState.turnState,
      powerHistory: snapshot.powerHistory?.map(projectEvent)};
  }
  const opening = projectState(initial.gameState);
  // A fresh snapshot clears the sidebar on rewind. Omitted history on later
  // frames means to retain the entries accumulated during that playthrough.
  opening.powerHistory ??= [];
  const messages = frames.map(f => {
    if (f.messageType === "ON_UPDATE" ? !f.gameState : !f.event) throw new Error("Incomplete combat frame.");
    return {
      messageType: f.messageType, localPlayerId: viewer,
      gameState: f.gameState && projectState(f.gameState),
      event: f.event && projectEvent(f.event),
      changes: f.changes && {ids: f.changes.ids.map(mapId)},
    };
  });
  if (!messages.some(m => m.event?.eventType === "PHYSICAL_ATTACK")) throw new Error("No attack in recording.");
  Object.assign(message.gameState, opening);
  return {sourceId, targetId, messages};
}
