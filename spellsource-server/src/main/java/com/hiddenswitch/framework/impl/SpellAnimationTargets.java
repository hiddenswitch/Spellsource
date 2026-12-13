package com.hiddenswitch.framework.impl;

import com.hiddenswitch.spellsource.rpc.Spellsource;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.events.AfterSpellCastedEvent;
import net.demilich.metastone.game.events.AbstractDamageEvent;
import net.demilich.metastone.game.events.MissileFired;
import net.demilich.metastone.game.events.Notification;
import net.demilich.metastone.game.events.SpellCastedEvent;

import net.demilich.metastone.game.entities.Entity;
import org.jetbrains.annotations.Nullable;
import java.util.LinkedHashMap;

/** Captures the actor a scripted spell actually hit when it did not ask the player to pick a target. */
final class SpellAnimationTargets {
	static @Nullable Spellsource.GameEvent spellAnimationEvent(GameContext context, Notification event, int viewer) {
		if (!(event instanceof SpellCastedEvent) && !(event instanceof MissileFired)) return null;
		var effect = (net.demilich.metastone.game.events.GameEvent) event;
		var source = effect.getSource(context);
		if (source == null || hiddenSpellEntity(source, viewer)
				|| effect.getTargets(context, viewer).stream().anyMatch(target -> hiddenSpellEntity(target, viewer))) return null;
		return UnityClientBehaviour.toClientEvent(context, event, viewer).build();
	}

	static boolean hiddenSpellEntity(Entity entity, int viewer) {
		if (entity.getOwner() == viewer) return false;
		var card = entity.getSourceCard();
		return (card != null && card.isSecret()) || switch (entity.getZone()) {
			case HAND, DECK, HIDDEN, DISCOVER, SECRET -> true;
			default -> false;
		};
	}

	private record Pending(Spellsource.GameEvent.Builder cast, LinkedHashMap<Integer, Spellsource.Entity> targets) {}
	private final LinkedHashMap<Integer, Pending> pending = new LinkedHashMap<>();

	// Mutate only the event builder already in the standard queue. Never send a
	// second frame, or let the damage overtake its cast.
	void observe(GameContext context, Notification notification, int viewer) {
		if (notification instanceof AbstractDamageEvent damage) {
			var source = damage.getSource(context);
			var cast = source == null ? null : pending.get(source.getId());
			var actor = damage.getTarget();
			if (cast != null && actor != null && !hiddenSpellEntity(actor, viewer)) {
				cast.targets.computeIfAbsent(actor.getId(), id -> ModelConversions.getEntity(context, actor, viewer).build());
			}
			return;
		}
		if (notification instanceof AfterSpellCastedEvent after) {
			finish(after.getSourceCard().getId(), viewer);
			return;
		}

	}

	void track(Notification notification, Spellsource.GameEvent.Builder event, int viewer) {
		var id = event.getSource().getId();
		if (notification instanceof SpellCastedEvent && !event.hasTarget() && event.getTargetsCount() == 0
				&& !event.getSource().getArt().getParticleHierarchyJson().isBlank()) {
			finish(id, viewer);
			pending.put(id, new Pending(event, new LinkedHashMap<>()));
			return;
		}
		if (notification instanceof MissileFired && pending.containsKey(id)) {
			var targets = pending.get(id).targets;
			if (event.hasTarget()) targets.put(event.getTarget().getId(), event.getTarget());
			for (var target : event.getTargetsList()) targets.put(target.getId(), target);
			finish(id, viewer);
		}
	}

	void finishAction(int viewer) {
		while (!pending.isEmpty()) finish(pending.firstEntry().getKey(), viewer);
	}

	private void finish(int sourceId, int viewer) {
		var cast = pending.remove(sourceId);
		if (cast == null) return;
		var event = cast.cast;
		if (cast.targets.size() == 1) {
			var target = cast.targets.firstEntry().getValue();
			event.setTarget(target).setIsTargetPlayerLocal(target.getOwner() == viewer);
		} else {
			event.addAllTargets(cast.targets.values());
		}
	}
}
