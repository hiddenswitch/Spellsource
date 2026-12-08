package com.hiddenswitch.framework.tests;

import com.hiddenswitch.framework.graphql.AuthorRogueChoiceCardInput;
import com.hiddenswitch.framework.impl.RogueCardAuthoringCompiler;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.catalogues.ClasspathCardCatalogue;
import net.demilich.metastone.game.cards.catalogues.ConcatenatedCardCatalogues;
import net.demilich.metastone.game.cards.catalogues.ListCardCatalogue;
import net.demilich.metastone.game.entities.heroes.HeroClass;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

public class RogueCardAuthoringCompilerTests {

    @Test
    public void compilesAndExecutesMinionWithKeywordsAndOpenerInGameContext() {
        ClasspathCardCatalogue.INSTANCE.loadCardsFromPackage();

        var input = new AuthorRogueChoiceCardInput(
                42L,
                "Runeforged Guardian",
                "MINION",
                3,
                4,
                5,
                "Guard. Opener: Gain 5 Armor and draw 1 card.",
                null);
        var compiled = RogueCardAuthoringCompiler.compile("user_rogue_guardian", HeroClass.BLUE, input);

        assertEquals("Runeforged Guardian", compiled.cardDesc().getName());
        assertEquals(3, compiled.cardDesc().getBaseManaCost());
        assertEquals(4, compiled.cardDesc().getBaseAttack());
        assertEquals(5, compiled.cardDesc().getBaseHp());
        assertFalse(compiled.cardDesc().isCollectible());
        assertEquals("ROGUE", compiled.cardDesc().getSet());
        assertTrue(compiled.cardDesc().getAttributes().containsKey(Attribute.TAUNT));
        assertTrue(compiled.cardDesc().getAttributes().containsKey(Attribute.BATTLECRY));

        // Execute the compiled card inside a real engine GameContext!
        var overlay = new ListCardCatalogue();
        overlay.loadCards(List.of(compiled.cardDesc()));
        var cat = new ConcatenatedCardCatalogues(List.of(overlay, ClasspathCardCatalogue.INSTANCE));

        var context = new GameContext(cat, cat.getFormat("Rogue"));
        var p0 = new Player(HeroClass.BLUE, cat);
        p0.setId(GameContext.PLAYER_1);
        for (int i = 0; i < 10; i++) {
            p0.getDeck().addCard(cat.getCardById("minion_test_1_3").clone());
        }
        var p1 = new Player(HeroClass.RED, cat);
        p1.setId(GameContext.PLAYER_2);
        for (int i = 0; i < 10; i++) {
            p1.getDeck().addCard(cat.getCardById("minion_test_1_3").clone());
        }
        context.setPlayer1(p0);
        context.setPlayer2(p1);
        context.init();
        context.setActivePlayerId(p0.getId());
        int armorBefore = p0.getHero().getArmor();
        int deckBefore = p0.getDeck().getCount();
        p0.setMana(10);
        p0.setMaxMana(10);

        var card = cat.getCardById("user_rogue_guardian");
        context.getLogic().receiveCard(p0.getId(), card);

        var playAction = context.getValidActions().stream()
                .filter(a -> card.getReference().equals(a.getSource(context) != null ? a.getSource(context).getReference() : null))
                .findFirst()
                .orElseThrow(() -> new AssertionError("Expected playable action for Runeforged Guardian"));
        context.performAction(p0.getId(), playAction);

        assertEquals(armorBefore + 5, p0.getHero().getArmor(), "Opener should grant 5 Armor");
        assertEquals(deckBefore - 1, p0.getDeck().getCount(), "Opener should draw 1 card from deck");
        assertTrue(p0.getMinions().stream().anyMatch(m ->
                "Runeforged Guardian".equals(m.getName())
                        && m.getAttack() == 4
                        && m.getHp() == 5
                        && m.hasAttribute(Attribute.TAUNT)),
                "Summoned minion should have 4/5 and Guard (TAUNT)");
    }

    @Test
    public void compilesSpellAndWeaponCardsCleanly() {
        var spellInput = new AuthorRogueChoiceCardInput(
                7L,
                "Arcane Surge",
                "SPELL",
                2,
                0,
                0,
                "Deal 3 damage to all enemies. Draw 1 card.",
                "/art/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.png");
        var spell = RogueCardAuthoringCompiler.compile("user_rogue_surge", HeroClass.BLUE, spellInput);
        assertEquals("MetaSpell", spell.cardScript().getJsonObject("spell").getString("class"));
        assertEquals("/art/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.png",
                spell.cardDesc().getArt().getSprite().getNamed());

        var weaponInput = new AuthorRogueChoiceCardInput(
                8L,
                "Venomfang Blade",
                "WEAPON",
                3,
                3,
                2,
                "Lifesteal. Toxic. Aftermath: Gain 4 Armor.",
                null);
        var weapon = RogueCardAuthoringCompiler.compile("user_rogue_blade", HeroClass.BLACK, weaponInput);
        assertEquals(3, weapon.cardDesc().getDamage());
        assertEquals(2, weapon.cardDesc().getDurability());
        assertTrue(weapon.cardDesc().getAttributes().containsKey(Attribute.LIFESTEAL));
        assertTrue(weapon.cardDesc().getAttributes().containsKey(Attribute.POISONOUS));
        assertTrue(weapon.cardDesc().getAttributes().containsKey(Attribute.DEATHRATTLES));
    }
}
