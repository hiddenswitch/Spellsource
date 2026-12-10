package com.hiddenswitch.framework.impl;

import com.hiddenswitch.spellsource.rpc.Spellsource;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.events.AfterSpellCastedEvent;
import net.demilich.metastone.game.events.AbstractDamageEvent;
import net.demilich.metastone.game.events.MissileFired;
import net.demilich.metastone.game.events.Notification;
import net.demilich.metastone.game.events.SpellCastedEvent;

import java.util.LinkedHashMap;
import java.util.function.Consumer;
import java.util.function.Function;

/** Captures the actor a scripted spell actually hit when it did not ask the player to pick a target. */
final class AuthoringSpellAnimations {
	private record Pending(Spellsource.ServerToClientMessage cast, LinkedHashMap<Integer, Spellsource.Entity> targets) {}
	private final LinkedHashMap<Integer, Pending> pending = new LinkedHashMap<>();

	void observe(GameContext context, Notification notification, int viewer,
				 Function<Spellsource.GameEvent, Spellsource.ServerToClientMessage> snapshot,
				 Consumer<Spellsource.ServerToClientMessage> send) {
		if (notification instanceof AbstractDamageEvent damage) {
			var source = damage.getSource(context);
			var cast = source == null ? null : pending.get(source.getId());
			var actor = damage.getTarget();
			if (cast != null && actor != null && !AuthoringMatchManager.hiddenSpellEntity(actor, viewer)) {
				cast.targets.computeIfAbsent(actor.getId(), id -> ModelConversions.getEntity(context, actor, viewer).build());
			}
			return;
		}
		if (notification instanceof AfterSpellCastedEvent after) {
			finish(after.getSourceCard().getId(), viewer, send);
			return;
		}

		var event = AuthoringMatchManager.spellAnimationEvent(context, notification, viewer);
		if (event == null) return;
		var id = event.getSource().getId();
		if (notification instanceof SpellCastedEvent && !event.hasTarget() && event.getTargetsCount() == 0
				&& !event.getSource().getArt().getParticleHierarchyJson().isBlank()) {
			finish(id, viewer, send);
			pending.put(id, new Pending(snapshot.apply(event), new LinkedHashMap<>()));
			return;
		}
		if (notification instanceof MissileFired && pending.containsKey(id)) {
			var targets = pending.get(id).targets;
			if (event.hasTarget()) targets.put(event.getTarget().getId(), event.getTarget());
			for (var target : event.getTargetsList()) targets.put(target.getId(), target);
			finish(id, viewer, send);
		}
		send.accept(snapshot.apply(event));
	}

	void finishAction(int viewer, Consumer<Spellsource.ServerToClientMessage> send) {
		while (!pending.isEmpty()) finish(pending.firstEntry().getKey(), viewer, send);
	}

	private void finish(int sourceId, int viewer, Consumer<Spellsource.ServerToClientMessage> send) {
		var cast = pending.remove(sourceId);
		if (cast == null) return;
		if (cast.targets.isEmpty()) {
			send.accept(cast.cast);
			return;
		}
		var event = cast.cast.getEvent().toBuilder();
		if (cast.targets.size() == 1) {
			var target = cast.targets.firstEntry().getValue();
			event.setTarget(target).setIsTargetPlayerLocal(target.getOwner() == viewer);
		} else {
			event.addAllTargets(cast.targets.values());
		}
		send.accept(cast.cast.toBuilder().setEvent(event).build());
	}
}
