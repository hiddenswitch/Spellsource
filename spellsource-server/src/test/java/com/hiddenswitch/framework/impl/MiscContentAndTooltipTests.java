package com.hiddenswitch.framework.impl;

import com.hiddenswitch.spellsource.rpc.Spellsource;
import com.hiddenswitch.spellsource.rpc.Spellsource.CardTypeMessage.CardType;
import com.hiddenswitch.spellsource.rpc.Spellsource.RarityMessage.Rarity;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ConcatenatedCardCatalogues;
import net.demilich.metastone.game.cards.catalogues.ListCardCatalogue;
import net.demilich.metastone.game.cards.desc.CardDesc;
import net.demilich.metastone.game.entities.heroes.HeroClass;
import net.demilich.metastone.game.spells.ModifyAttributeSpell;
import net.demilich.metastone.game.spells.desc.SpellArg;
import net.demilich.metastone.game.spells.desc.SpellDesc;
import net.demilich.metastone.game.spells.trigger.Enchantment;
import net.demilich.metastone.game.targeting.TargetSelection;
import net.demilich.metastone.tests.util.TestBase;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class MiscContentAndTooltipTests extends TestBase {
	@BeforeAll
	static void loadCatalogue() {
		ClasspathCardCatalogue.INSTANCE.loadCardsFromPackage();
	}

	@Test
	void miscContentTooltipResolvesOnCardsAndMinionsAndIsExcludedFromPools() {
		var overlay = new ListCardCatalogue();

		var miscTooltip = new CardDesc();
		miscTooltip.setId("misc_tooltip_fuse");
		miscTooltip.setName("Fuse");
		miscTooltip.setType(CardType.MISC_CONTENT);
		miscTooltip.setHeroClass(HeroClass.ANY);
		miscTooltip.setRarity(Rarity.FREE);
		miscTooltip.setCollectible(false);
		miscTooltip.setSet("CUSTOM");
		miscTooltip.setTooltips(new Spellsource.Tooltip[]{
				Spellsource.Tooltip.newBuilder()
						.addKeywords("fuse")
						.setText("<b>Fuse (X):</b> Counts down when advanced. At 0, triggers its effect.")
						.build()
		});

		var hatch = new CardDesc();
		hatch.setId("token_test_rat_hatch");
		hatch.setName("Rat Hatch");
		hatch.setType(CardType.MINION);
		hatch.setHeroClass(HeroClass.ANY);
		hatch.setRarity(Rarity.FREE);
		hatch.setBaseManaCost(2);
		hatch.setBaseAttack(0);
		hatch.setBaseHp(3);
		hatch.setCollectible(false);
		hatch.setSet("CUSTOM");
		hatch.setDescription("Rig. Fuse 2: Summon three Tin Rats.");
		hatch.setTooltips(new Spellsource.Tooltip[]{
				Spellsource.Tooltip.newBuilder()
						.setText("<b>Rat Hatch:</b> Custom one-off tooltip.")
						.build()
		});

		var refuseMinion = new CardDesc();
		refuseMinion.setId("minion_test_refuse");
		refuseMinion.setName("Stubborn Guard");
		refuseMinion.setType(CardType.MINION);
		refuseMinion.setHeroClass(HeroClass.ANY);
		refuseMinion.setRarity(Rarity.COMMON);
		refuseMinion.setBaseManaCost(1);
		refuseMinion.setBaseAttack(1);
		refuseMinion.setBaseHp(2);
		refuseMinion.setCollectible(true);
		refuseMinion.setSet("CUSTOM");
		refuseMinion.setDescription("Refuse to budge.");

		overlay.addOrReplaceCard(miscTooltip);
		overlay.addOrReplaceCard(hatch);
		overlay.addOrReplaceCard(refuseMinion);

		// Excluded from gameplay/uncollectible queries
		assertTrue(overlay.query(overlay.all()).stream().noneMatch(c -> "misc_tooltip_fuse".equals(c.getCardId())));
		assertTrue(overlay.queryUncollectible(overlay.all()).stream().noneMatch(c -> "misc_tooltip_fuse".equals(c.getCardId())));

		var combined = new ConcatenatedCardCatalogues(List.of(overlay, ClasspathCardCatalogue.INSTANCE));

		runGym((context, player, opponent) -> {
			context.setCardCatalogue(combined);

			var hatchCard = combined.getCardById("token_test_rat_hatch");
			var cardEntity = ModelConversions.getEntity(context, hatchCard, player.getId()).build();
			assertTrue(cardEntity.getTooltipsList().stream().anyMatch(t -> t.getText().contains("Fuse (X)")),
					() -> "Expected Fuse keyword tooltip on card, got: " + cardEntity.getTooltipsList());
			assertTrue(cardEntity.getTooltipsList().stream().anyMatch(t -> t.getText().contains("Custom one-off tooltip")),
					() -> "Expected card-specific tooltip on card, got: " + cardEntity.getTooltipsList());

			var summoned = playMinionCard(context, player, hatchCard);
			var minionEntity = ModelConversions.getEntity(context, summoned, player.getId()).build();
			assertTrue(minionEntity.getTooltipsList().stream().anyMatch(t -> t.getText().contains("Fuse (X)")),
					() -> "Expected Fuse keyword tooltip on battlefield minion, got: " + minionEntity.getTooltipsList());

			var refuseCard = combined.getCardById("minion_test_refuse");
			var refuseEntity = ModelConversions.getEntity(context, refuseCard, player.getId()).build();
			assertFalse(refuseEntity.getTooltipsList().stream().anyMatch(t -> t.getText().contains("Fuse (X)")),
					() -> "Whole-word matching should not match 'Refuse' for keyword 'fuse'");
		});
	}

	@Test
	void modifyReservedAttributeHidesRawInternalBannerAndHonorsExplicitDescription() {
		runGym((context, player, opponent) -> {
			var target = playMinionCard(context, player, "minion_neutral_test_1");

			// 1. Modifying RESERVED_INTEGER_1 without description should hide the raw banner
			var silentTick = new SpellDesc(ModifyAttributeSpell.class);
			silentTick.put(SpellArg.ATTRIBUTE, Attribute.RESERVED_INTEGER_1);
			silentTick.put(SpellArg.VALUE, -1);
			context.getLogic().castSpell(player.getId(), silentTick, player.getHero().getReference(), target.getReference(), TargetSelection.NONE, false, null);

			var hiddenEnch = context.getTriggers().stream()
					.filter(t -> t instanceof Enchantment e && target.getReference().equals(e.getHostReference()))
					.map(t -> (Enchantment) t)
					.findFirst()
					.orElseThrow();
			assertTrue(hiddenEnch.hasAttribute(Attribute.HIDDEN), "Unnamed RESERVED_* inline enchantment must be HIDDEN");
			assertNull(hiddenEnch.getRuntimeDescription(), "RESERVED_* must not auto-format as 'Reserved Integer 1.'");

			// 2. Modifying RESERVED_INTEGER_1 WITH explicit name + description should stay visible and show custom text
			var namedTick = new SpellDesc(ModifyAttributeSpell.class);
			namedTick.put(SpellArg.ATTRIBUTE, Attribute.RESERVED_INTEGER_1);
			namedTick.put(SpellArg.VALUE, -1);
			namedTick.put(SpellArg.NAME, "Fuse");
			namedTick.put(SpellArg.DESCRIPTION, "Fuse -1.");
			context.getLogic().castSpell(player.getId(), namedTick, player.getHero().getReference(), target.getReference(), TargetSelection.NONE, false, null);

			var visibleEnch = context.getTriggers().stream()
					.filter(t -> t instanceof Enchantment e && "Fuse".equals(e.getName()))
					.map(t -> (Enchantment) t)
					.findFirst()
					.orElseThrow();
			assertFalse(visibleEnch.hasAttribute(Attribute.HIDDEN), "Explicitly described RESERVED_* enchantment should be visible");
			assertEquals("Fuse -1.", visibleEnch.getRuntimeDescription());
		});
	}

	@Test
	void miscContentAndFormatCardsDriveMergedGameStateSkinOverrides() {
		var overlay = new ListCardCatalogue();

		var miscTheme = new CardDesc();
		miscTheme.setId("misc_theme_savannah");
		miscTheme.setName("Savannah Board Theme");
		miscTheme.setType(CardType.MISC_CONTENT);
		miscTheme.setHeroClass(HeroClass.ANY);
		miscTheme.setRarity(Rarity.FREE);
		miscTheme.setCollectible(false);
		miscTheme.setSet("CUSTOM");
		miscTheme.setArt(Spellsource.Art.newBuilder()
				.setSkinOverridesJson("{\"slots\":{\"board.background\":\"/art/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png\",\"board.tile\":\"/art/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png\"}}")
				.build());

		var formatRules = new CardDesc();
		formatRules.setId("format_savannah_rules");
		formatRules.setName("Savannah Rules");
		formatRules.setType(CardType.FORMAT);
		formatRules.setHeroClass(HeroClass.ANY);
		formatRules.setRarity(Rarity.FREE);
		formatRules.setCollectible(false);
		formatRules.setSet("CUSTOM");
		formatRules.setSets(new String[]{"CUSTOM"});
		formatRules.setArt(Spellsource.Art.newBuilder()
				.setSkinOverridesJson("{\"slots\":{\"board.tile\":\"/art/cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc.png\",\"mana.available\":\"/art/dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd.png\"}}")
				.build());

		overlay.addOrReplaceCard(miscTheme);
		overlay.addOrReplaceCard(formatRules);

		var combined = new ConcatenatedCardCatalogues(List.of(overlay, ClasspathCardCatalogue.INSTANCE));
		runGym((context, player, opponent) -> {
			context.setCardCatalogue(combined);
			var gs = ModelConversions.getGameState(context, player, opponent).build();
			var skinJson = gs.getSkinOverridesJson();
			assertNotNull(skinJson);
			assertTrue(skinJson.contains("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), "Expected MISC_CONTENT background slot");
			assertTrue(skinJson.contains("cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"), "Expected FORMAT card to override board.tile");
			assertTrue(skinJson.contains("dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"), "Expected FORMAT card mana.available slot");
			assertFalse(skinJson.contains("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"), "Overridden MISC_CONTENT board.tile should be replaced by FORMAT");
		});
	}
}
