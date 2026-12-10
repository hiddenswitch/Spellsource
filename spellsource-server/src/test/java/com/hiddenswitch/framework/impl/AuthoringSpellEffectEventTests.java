package com.hiddenswitch.framework.impl;

import com.hiddenswitch.spellsource.rpc.Spellsource.GameEventTypeMessage.GameEventType;
import com.hiddenswitch.spellsource.rpc.Spellsource.ZonesMessage.Zones;
import net.demilich.metastone.game.events.MissileFired;
import net.demilich.metastone.game.events.SpellCastedEvent;
import net.demilich.metastone.tests.util.TestBase;
import org.junit.jupiter.api.Test;
import com.hiddenswitch.spellsource.rpc.Spellsource;
import com.hiddenswitch.spellsource.rpc.Spellsource.DamageTypeMessage.DamageType;
import net.demilich.metastone.game.events.AfterSpellCastedEvent;
import net.demilich.metastone.game.events.DamageEvent;
import net.demilich.metastone.game.events.PreDamageEvent;
import net.demilich.metastone.game.events.Notification;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.function.Consumer;
import static org.junit.jupiter.api.Assertions.*;

class AuthoringSpellEffectEventTests extends TestBase {
	@Test
	void implicitCastsUseOnlyTheirOwnResolvedActorsAndKeepUntargetedFallbacks() {
		runGym((ctx, player, opponent) -> {
			var card = receiveCard(ctx, player, "spell_lunstone");
			card.setDesc(card.getDesc().clone().setArt(Spellsource.Art.newBuilder().setParticleHierarchyJson("{}").build()));
			card.moveOrAddTo(ctx, Zones.SET_ASIDE_ZONE);
			var source = player.getHero();
			var enemy = opponent.getHero();
			var scriptedCast = new SpellCastedEvent(ctx, player.getId(), card, null);
			var complete = new AfterSpellCastedEvent(ctx, player.getId(), card, null);
			var animations = new AuthoringSpellAnimations();
			var sent = new ArrayList<Spellsource.ServerToClientMessage>();
			Consumer<Notification> fire = event -> animations.observe(ctx, event, player.getId(),
					cue -> Spellsource.ServerToClientMessage.newBuilder().setEvent(cue).build(), sent::add);
			var damage = EnumSet.of(DamageType.MAGICAL);
			fire.accept(scriptedCast);
			fire.accept(new DamageEvent(ctx, source, enemy, 1, damage));
			var hidden = receiveCard(ctx, opponent, "minion_neutral_test");
			fire.accept(new DamageEvent(ctx, hidden, card, 1, damage));
			fire.accept(new DamageEvent(ctx, enemy, card, 1, damage));
			fire.accept(new DamageEvent(ctx, enemy, card, 1, damage));
			assertTrue(sent.isEmpty());
			fire.accept(complete);
			assertEquals(1, sent.size());
			assertEquals(enemy.getId(), sent.getLast().getEvent().getTarget().getId());
			assertFalse(sent.getLast().getEvent().getIsTargetPlayerLocal());

			fire.accept(scriptedCast);
			fire.accept(new PreDamageEvent(ctx, source, card, 1, damage));
			fire.accept(complete);
			assertEquals(source.getId(), sent.getLast().getEvent().getTarget().getId());
			assertTrue(sent.getLast().getEvent().getIsTargetPlayerLocal());

			fire.accept(scriptedCast);
			fire.accept(new DamageEvent(ctx, source, card, 1, damage));
			fire.accept(new DamageEvent(ctx, enemy, card, 1, damage));
			fire.accept(complete);
			assertEquals(List.of(source.getId(), enemy.getId()), sent.getLast().getEvent()
					.getTargetsList().stream().map(Spellsource.Entity::getId).toList());

			fire.accept(scriptedCast);
			fire.accept(complete);
			assertFalse(sent.getLast().getEvent().hasTarget());
			fire.accept(scriptedCast);
			fire.accept(new MissileFired(ctx, player.getId(), card, List.of(enemy)));
			assertEquals(GameEventType.SPELL_CASTED, sent.get(sent.size() - 2).getEvent().getEventType());
			assertEquals(enemy.getId(), sent.get(sent.size() - 2).getEvent().getTarget().getId());
			assertEquals(GameEventType.MISSILE_FIRED, sent.getLast().getEvent().getEventType());
			fire.accept(complete);
			assertEquals(6, sent.size());

			fire.accept(new SpellCastedEvent(ctx, player.getId(), card, enemy));
			assertEquals(enemy.getId(), sent.getLast().getEvent().getTarget().getId());
			fire.accept(scriptedCast);
			animations.finishAction(player.getId(), sent::add);
			assertEquals(8, sent.size());
			assertFalse(sent.getLast().getEvent().hasTarget());
		});
	}

	@Test
	void onlyVisibleCastsAndMissilesReachEachSeat() {
		runGym((ctx, player, opponent) -> {
			var card = receiveCard(ctx, player, "spell_lunstone");
			var cast = new SpellCastedEvent(ctx, player.getId(), card, opponent.getHero());
			assertNull(AuthoringMatchManager.spellAnimationEvent(ctx, cast, opponent.getId()));
			card.moveOrAddTo(ctx, Zones.SET_ASIDE_ZONE);
			assertEquals(GameEventType.SPELL_CASTED, AuthoringMatchManager.spellAnimationEvent(ctx, cast, opponent.getId()).getEventType());
			var missile = new MissileFired(ctx, player.getId(), card, List.of(opponent.getHero()));
			assertEquals(opponent.getHero().getId(), AuthoringMatchManager.spellAnimationEvent(ctx, missile, player.getId()).getTarget().getId());
			var hiddenTarget = receiveCard(ctx, opponent, "minion_neutral_test");
			assertNull(AuthoringMatchManager.spellAnimationEvent(ctx, new MissileFired(ctx, player.getId(), card, List.of(hiddenTarget)), player.getId()));
			var secret = receiveCard(ctx, opponent, "secret_desperation");
			secret.moveOrAddTo(ctx, Zones.SET_ASIDE_ZONE);
			var secretCast = new SpellCastedEvent(ctx, opponent.getId(), secret, null);
			assertNull(AuthoringMatchManager.spellAnimationEvent(ctx, secretCast, player.getId()));
			assertNotNull(AuthoringMatchManager.spellAnimationEvent(ctx, secretCast, opponent.getId()));
		});
	}
}
