package com.hiddenswitch.framework.impl;

import com.hiddenswitch.spellsource.rpc.Spellsource.GameEventTypeMessage.GameEventType;
import com.hiddenswitch.spellsource.rpc.Spellsource.ZonesMessage.Zones;
import net.demilich.metastone.game.events.MissileFired;
import net.demilich.metastone.game.events.SpellCastedEvent;
import net.demilich.metastone.tests.util.TestBase;
import org.junit.jupiter.api.Test;
import java.util.List;
import static org.junit.jupiter.api.Assertions.*;

class AuthoringSpellEffectEventTests extends TestBase {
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
