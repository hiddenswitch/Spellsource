package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.graphql.CollectionType;
import com.hiddenswitch.framework.graphql.DeckType;
import com.hiddenswitch.framework.graphql.Zone;
import com.hiddenswitch.spellsource.rpc.Spellsource;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class GraphQLModelConversionTest {

	@Test
	void collectionAndDeckConversionsPreserveEveryEntityField() {
		var protoEntity = Spellsource.Entity.newBuilder()
				.setId(42)
				.setName("Ember Conduit")
				.setDescription("Opener: Spell Damage +2. Overload: (1).")
				.setCardId("minion_ember_conduit")
				.setCardType(Spellsource.CardTypeMessage.CardType.MINION)
				.setEntityType(Spellsource.EntityTypeMessage.EntityType.MINION)
				.setRarity(Spellsource.RarityMessage.Rarity.EPIC)
				.setLocation(Spellsource.EntityLocation.newBuilder()
						.setIndex(3)
						.setZone(Spellsource.ZonesMessage.Zones.BATTLEFIELD)
						.setPlayer(1)
						.build())
				.setArt(Spellsource.Art.newBuilder()
						.setPrimary(Spellsource.Color.newBuilder().setR(0.8f).setG(0.2f).setB(0.1f).setA(1.0f).build())
						.setSprite(Spellsource.Sprite.newBuilder().setNamed("/art/ember.png").build())
						.setStatusIcon("spell_damage")
						.build())
				.setOwner(1)
				.setBoardPosition(3)
				.setAttack(4)
				.setBaseAttack(3)
				.setHp(5)
				.setBaseHp(6)
				.setMaxHp(6)
				.setArmor(2)
				.setManaCost(3)
				.setBaseManaCost(4)
				.setDurability(1)
				.setSpellDamage(2)
				.setOverload(1)
				.setExtraAttack(1)
				.setMana(7)
				.setMaxMana(10)
				.setLockedMana(1)
				.setBattlecry(true)
				.setCannotAttack(true)
				.setCharge(true)
				.setChooseOne(true)
				.setCollectible(true)
				.setCombo(true)
				.setConditionMet(true)
				.setDeathrattles(true)
				.setDeflect(true)
				.setDestroyed(true)
				.setDiscarded(true)
				.setDivineShield(true)
				.setEnraged(true)
				.setFrozen(true)
				.setGameStarted(true)
				.setGold(true)
				.setHostsTrigger(true)
				.setImmune(true)
				.setIsStartingTurn(true)
				.setLifesteal(true)
				.setPermanent(true)
				.setPlayable(true)
				.setPoisonous(true)
				.setRoasted(true)
				.setRush(true)
				.setSilenced(true)
				.setStealth(true)
				.setSummoningSickness(true)
				.setTaunt(true)
				.setUncensored(true)
				.setUnderAura(true)
				.setUntargetableBySpells(true)
				.setWindfury(true)
				.setCharges(3)
				.setCountUntilCast(2)
				.setFires(5)
				.setHost(99)
				.addAllHeroClasses(List.of("RED", "BLUE"))
				.setCardSet("CUSTOM")
				.addAllCardSets(List.of("CUSTOM", "SPELLSOURCE_BASIC"))
				.setEnchantmentType("AURA")
				.addAllTribes(List.of("ELEMENTAL"))
				.setNote("Test note")
				.addTooltips(Spellsource.Tooltip.newBuilder()
						.setText("Opener")
						.addKeywords("BATTLECRY")
						.build())
				.build();

		var protoRecord = Spellsource.CardRecord.newBuilder()
				.setId(101L)
				.setUserId("user-1")
				.setCount(2)
				.addCollectionIds("coll-1")
				.setEntity(protoEntity)
				.build();

		var protoCollection = Spellsource.InventoryCollection.newBuilder()
				.setId("coll-1")
				.setName("Elemental Surge")
				.setHeroClass("RED")
				.setFormat("Spellsource")
				.setDeckType(Spellsource.InventoryCollection.InventoryCollectionDeckType.CONSTRUCTED)
				.setType(Spellsource.InventoryCollection.InventoryCollectionType.DECK)
				.setUserId("user-1")
				.setIsStandardDeck(true)
				.addInventory(protoRecord)
				.setValidationReport(Spellsource.ValidationReport.newBuilder()
						.setValid(false)
						.addErrors("Deck requires 30 cards")
						.build())
				.build();

		var protoDeck = Spellsource.DecksGetResponse.newBuilder()
				.setCollection(protoCollection)
				.setInventoryIdsSize(2)
				.build();

		var gqlDeck = GraphQLGameBridge.protoToGraphqlDeck(protoDeck);
		assertEquals(2, gqlDeck.getInventoryIdsSize());
		var gqlColl = gqlDeck.getCollection();
		assertEquals("coll-1", gqlColl.getId());
		assertEquals(DeckType.CONSTRUCTED, gqlColl.getDeckType());
		assertEquals(CollectionType.DECK, gqlColl.getCollectionType());
		assertNotNull(gqlColl.getValidationReport());
		assertFalse(gqlColl.getValidationReport().getValid());
		assertEquals(List.of("Deck requires 30 cards"), gqlColl.getValidationReport().getErrors());

		var entity = gqlColl.getInventory().get(0).getEntity();
		assertEquals(42, entity.getId());
		assertEquals("Ember Conduit", entity.getName());
		assertEquals("minion_ember_conduit", entity.getCardId());
		assertNotNull(entity.getLocation());
		assertEquals(3, entity.getLocation().getIndex());
		assertEquals(Zone.BATTLEFIELD, entity.getLocation().getZone());
		assertEquals(1, entity.getLocation().getPlayer());
		assertNotNull(entity.getArt());
		assertEquals("/art/ember.png", entity.getArt().getSprite().getNamed());
		assertEquals("spell_damage", entity.getArt().getStatusIcon());
		assertEquals(1, entity.getOwner());
		assertEquals(3, entity.getBoardPosition());
		assertEquals(4, entity.getAttack());
		assertEquals(3, entity.getBaseAttack());
		assertEquals(5, entity.getHp());
		assertEquals(6, entity.getBaseHp());
		assertEquals(6, entity.getMaxHp());
		assertEquals(2, entity.getArmor());
		assertEquals(3, entity.getManaCost());
		assertEquals(4, entity.getBaseManaCost());
		assertEquals(1, entity.getDurability());
		assertEquals(2, entity.getSpellDamage());
		assertEquals(1, entity.getOverload());
		assertEquals(1, entity.getExtraAttack());
		assertEquals(7, entity.getMana());
		assertEquals(10, entity.getMaxMana());
		assertEquals(1, entity.getLockedMana());
		assertTrue(entity.getBattlecry());
		assertTrue(entity.getCannotAttack());
		assertTrue(entity.getCharge());
		assertTrue(entity.getChooseOne());
		assertTrue(entity.getCollectible());
		assertTrue(entity.getCombo());
		assertTrue(entity.getConditionMet());
		assertTrue(entity.getDeathrattles());
		assertTrue(entity.getDeflect());
		assertTrue(entity.getDestroyed());
		assertTrue(entity.getDiscarded());
		assertTrue(entity.getDivineShield());
		assertTrue(entity.getEnraged());
		assertTrue(entity.getFrozen());
		assertTrue(entity.getGameStarted());
		assertTrue(entity.getGold());
		assertTrue(entity.getHostsTrigger());
		assertTrue(entity.getImmune());
		assertTrue(entity.getIsStartingTurn());
		assertTrue(entity.getLifesteal());
		assertTrue(entity.getPermanent());
		assertTrue(entity.getPlayable());
		assertTrue(entity.getPoisonous());
		assertTrue(entity.getRoasted());
		assertTrue(entity.getRush());
		assertTrue(entity.getSilenced());
		assertTrue(entity.getStealth());
		assertTrue(entity.getSummoningSickness());
		assertTrue(entity.getTaunt());
		assertTrue(entity.getUncensored());
		assertTrue(entity.getUnderAura());
		assertTrue(entity.getUntargetableBySpells());
		assertTrue(entity.getWindfury());
		assertEquals(3, entity.getCharges());
		assertEquals(2, entity.getCountUntilCast());
		assertEquals(5, entity.getFires());
		assertEquals(99, entity.getHost());
		assertEquals(List.of("RED", "BLUE"), entity.getHeroClasses());
		assertEquals("CUSTOM", entity.getCardSet());
		assertEquals(List.of("CUSTOM", "SPELLSOURCE_BASIC"), entity.getCardSets());
		assertEquals("AURA", entity.getEnchantmentType());
		assertEquals(List.of("ELEMENTAL"), entity.getTribes());
		assertEquals("Test note", entity.getNote());
		assertEquals(1, entity.getTooltips().size());
		assertEquals("Opener", entity.getTooltips().get(0).getText());
		assertEquals(List.of("BATTLECRY"), entity.getTooltips().get(0).getKeywords());
	}
}
