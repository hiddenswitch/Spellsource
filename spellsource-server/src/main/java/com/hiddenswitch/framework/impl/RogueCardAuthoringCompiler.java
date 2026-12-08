package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.graphql.AuthorRogueChoiceCardInput;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.cards.desc.CardDesc;
import net.demilich.metastone.game.entities.heroes.HeroClass;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Compiles player-written Rogue Run card fields and natural-language rules text into a
 * schema-validated, engine-executable {@link CardDesc} JSON document (#1954).
 */
public final class RogueCardAuthoringCompiler {

    private static final Pattern SPELL_DAMAGE_PATTERN =
            Pattern.compile("(?:spellpower|spell\\s+damage)\\s*\\+?(\\d+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern DEAL_DAMAGE_ALL_ENEMIES =
            Pattern.compile("deal\\s+(\\d+)\\s+damage\\s+to\\s+all\\s+enem(?:ies|y\\s+characters)", Pattern.CASE_INSENSITIVE);
    private static final Pattern DEAL_DAMAGE_ALL_ENEMY_UNITS =
            Pattern.compile("deal\\s+(\\d+)\\s+damage\\s+to\\s+all\\s+enemy\\s+(?:units|minions)", Pattern.CASE_INSENSITIVE);
    private static final Pattern DEAL_DAMAGE_ENEMY_HERO =
            Pattern.compile("deal\\s+(\\d+)\\s+damage\\s+to\\s+(?:the\\s+)?enemy\\s+(?:champion|hero)", Pattern.CASE_INSENSITIVE);
    private static final Pattern DEAL_DAMAGE_GENERIC =
            Pattern.compile("deal\\s+(\\d+)\\s+damage", Pattern.CASE_INSENSITIVE);
    private static final Pattern RESTORE_ALL_ALLIES =
            Pattern.compile("restore\\s+(\\d+)\\s+health\\s+to\\s+all\\s+all(?:ies|ied\\s+characters)", Pattern.CASE_INSENSITIVE);
    private static final Pattern RESTORE_HEALTH =
            Pattern.compile("(?:restore\\s+(\\d+)\\s+health|heal\\s+(\\d+))", Pattern.CASE_INSENSITIVE);
    private static final Pattern GAIN_ARMOR =
            Pattern.compile("gain\\s+(\\d+)\\s+armor", Pattern.CASE_INSENSITIVE);
    private static final Pattern DRAW_CARDS =
            Pattern.compile("draw\\s+(a|an|\\d+)\\s+cards?", Pattern.CASE_INSENSITIVE);
    private static final Pattern BUFF_ALL_ALLIES =
            Pattern.compile("give\\s+(?:all\\s+)?(?:your\\s+|allied\\s+|friendly\\s+)(?:units|minions|allies)\\s+\\+(\\d+)/\\+(\\d+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern BUFF_SINGLE_ALLY =
            Pattern.compile("give\\s+(?:an?\\s+)?(?:ally|allied\\s+unit|friendly\\s+unit|friendly\\s+minion)\\s+\\+(\\d+)/\\+(\\d+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern GAIN_SELF_BUFF =
            Pattern.compile("gain\\s+\\+(\\d+)/\\+(\\d+)", Pattern.CASE_INSENSITIVE);

    private RogueCardAuthoringCompiler() {
    }

    public record CompiledRogueCard(String cardId, JsonObject cardScript, CardDesc cardDesc) {
    }

    public static CompiledRogueCard compile(
            String cardId,
            String heroClass,
            AuthorRogueChoiceCardInput input) {
        if (input == null) {
            throw new IllegalArgumentException("Card input is required");
        }
        var rawName = input.getName() == null ? "" : input.getName().trim();
        if (rawName.isEmpty()) {
            throw new IllegalArgumentException("Card name is required");
        }
        var name = rawName.length() > 48 ? rawName.substring(0, 48).trim() : rawName;

        var rawDesc = input.getDescription() == null ? "" : input.getDescription().trim();
        var description = rawDesc.length() > 240 ? rawDesc.substring(0, 240).trim() : rawDesc;

        var normalizedType = normalizeType(input.getCardType());
        var resolvedHeroClass = (heroClass == null || heroClass.isBlank()) ? HeroClass.ANY : heroClass.trim().toUpperCase(Locale.ROOT);
        int manaCost = clamp(input.getManaCost() != null ? input.getManaCost() : 3, 0, 10);

        var card = new JsonObject()
                .put("name", name)
                .put("baseManaCost", manaCost)
                .put("type", normalizedType)
                .put("heroClass", resolvedHeroClass)
                .put("rarity", "EPIC")
                .put("description", description)
                .put("collectible", false)
                .put("set", "ROGUE")
                .put("fileFormatVersion", 1);

        var attributes = new JsonObject();
        parseKeywords(description, normalizedType, attributes);

        if ("MINION".equals(normalizedType)) {
            int attack = clamp(input.getAttack() != null ? input.getAttack() : 3, 0, 20);
            int hp = clamp(input.getHp() != null ? input.getHp() : 4, 1, 30);
            card.put("baseAttack", attack);
            card.put("baseHp", hp);
            applyTriggeredClauses(card, attributes, name, description, true);
        } else if ("WEAPON".equals(normalizedType)) {
            int damage = clamp(input.getAttack() != null ? input.getAttack() : 2, 0, 20);
            int durability = clamp(input.getHp() != null ? input.getHp() : 2, 1, 10);
            card.put("damage", damage);
            card.put("durability", durability);
            applyTriggeredClauses(card, attributes, name, description, false);
        } else {
            var parsed = parseSpellSection(name, description, true);
            card.put("targetSelection", parsed.targetSelection());
            card.put("spell", parsed.spell());
        }

        if (!attributes.isEmpty()) {
            card.put("attributes", attributes);
        }

        var sprite = input.getArtSpriteNamed() == null ? "" : input.getArtSpriteNamed().trim();
        if (!sprite.isEmpty()) {
            card.put("art", new JsonObject().put("sprite", new JsonObject().put("named", sprite)));
        }

        var withId = card.copy().put("id", cardId);
        var desc = withId.mapTo(CardDesc.class);
        return new CompiledRogueCard(cardId, card, desc);
    }

    private static String normalizeType(String rawType) {
        if (rawType == null || rawType.isBlank()) {
            return "MINION";
        }
        var upper = rawType.trim().toUpperCase(Locale.ROOT);
        return switch (upper) {
            case "SPELL" -> "SPELL";
            case "WEAPON" -> "WEAPON";
            default -> "MINION";
        };
    }

    private static void parseKeywords(String description, String cardType, JsonObject attributes) {
        if (description == null || description.isBlank()) {
            return;
        }
        var lower = description.toLowerCase(Locale.ROOT);
        if ("MINION".equals(cardType)) {
            if (containsWord(lower, "guard") || containsWord(lower, "taunt")) {
                attributes.put("TAUNT", true);
            }
            if (containsWord(lower, "charge")) {
                attributes.put("CHARGE", true);
            }
            if (containsWord(lower, "rush")) {
                attributes.put("RUSH", true);
            }
            if (containsWord(lower, "dodge") || lower.contains("divine shield")) {
                attributes.put("DIVINE_SHIELD", true);
            }
            if (containsWord(lower, "hidden") || containsWord(lower, "stealth")) {
                attributes.put("STEALTH", true);
            }
            if (containsWord(lower, "deflect")) {
                attributes.put("DEFLECT", true);
            }
        }
        if (!"SPELL".equals(cardType)) {
            if (containsWord(lower, "lifesteal") || containsWord(lower, "lifelink")) {
                attributes.put("LIFESTEAL", true);
            }
            if (containsWord(lower, "toxic") || containsWord(lower, "lethal") || containsWord(lower, "poisonous")) {
                attributes.put("POISONOUS", true);
            }
            if (containsWord(lower, "windfury")) {
                attributes.put("WINDFURY", true);
            }
            var spMatcher = SPELL_DAMAGE_PATTERN.matcher(description);
            if (spMatcher.find()) {
                attributes.put("SPELL_DAMAGE", clamp(Integer.parseInt(spMatcher.group(1)), 1, 10));
            }
        } else if (containsWord(lower, "lifesteal")) {
            attributes.put("LIFESTEAL", true);
        }
    }

    private static void applyTriggeredClauses(
            JsonObject card,
            JsonObject attributes,
            String cardName,
            String description,
            boolean allowSelfBuff) {
        if (description == null || description.isBlank()) {
            return;
        }

        String openerText = extractSection(description, "(?:opener|battlecry)\\s*:", "(?:aftermath|deathrattle)\\s*:");
        String aftermathText = extractSection(description, "(?:aftermath|deathrattle)\\s*:", "(?:opener|battlecry)\\s*:");

        if (openerText == null && aftermathText == null) {
            // If player wrote an active effect without "Opener:" prefix on a minion/weapon, run it as an Opener.
            var implicit = parseSpellSection(cardName, description, true, allowSelfBuff, true);
            if (implicit.matchedAny()) {
                var bc = new JsonObject().put("spell", implicit.spell());
                if (!"NONE".equals(implicit.targetSelection())) {
                    bc.put("targetSelection", implicit.targetSelection());
                }
                card.put("battlecry", bc);
                attributes.put("BATTLECRY", true);
            }
            return;
        }

        if (openerText != null) {
            var opener = parseSpellSection(cardName, openerText, true, allowSelfBuff, true);
            if (opener.matchedAny()) {
                var bc = new JsonObject().put("spell", opener.spell());
                if (!"NONE".equals(opener.targetSelection())) {
                    bc.put("targetSelection", opener.targetSelection());
                }
                card.put("battlecry", bc);
                attributes.put("BATTLECRY", true);
            }
        }

        if (aftermathText != null) {
            var aftermath = parseSpellSection(cardName, aftermathText, false, false, false);
            if (aftermath.matchedAny()) {
                card.put("deathrattle", aftermath.spell());
                attributes.put("DEATHRATTLES", true);
            }
        }
    }

    private static String extractSection(String text, String startRegex, String stopRegex) {
        var startMatcher = Pattern.compile(startRegex, Pattern.CASE_INSENSITIVE).matcher(text);
        if (!startMatcher.find()) {
            return null;
        }
        String rest = text.substring(startMatcher.end());
        var stopMatcher = Pattern.compile(stopRegex, Pattern.CASE_INSENSITIVE).matcher(rest);
        if (stopMatcher.find()) {
            rest = rest.substring(0, stopMatcher.start());
        }
        return rest.trim();
    }

    private record ParsedSpell(String targetSelection, JsonObject spell, boolean matchedAny) {
    }

    private static ParsedSpell parseSpellSection(String cardName, String text, boolean allowTargeting) {
        return parseSpellSection(cardName, text, allowTargeting, false, false);
    }

    private static ParsedSpell parseSpellSection(
            String cardName,
            String text,
            boolean allowTargeting,
            boolean allowSelfBuff,
            boolean isBattlecry) {
        var spells = new ArrayList<JsonObject>();
        String targetSelection = "NONE";

        if (text != null && !text.isBlank()) {
            // Split on sentence boundaries so multi-effect cards compile into a MetaSpell.
            String[] clauses = text.split("[.;]+");
            for (String rawClause : clauses) {
                String clause = rawClause.trim();
                if (clause.isEmpty()) {
                    continue;
                }

                Matcher m;
                if ((m = DEAL_DAMAGE_ALL_ENEMIES.matcher(clause)).find()) {
                    spells.add(new JsonObject()
                            .put("class", "DamageSpell")
                            .put("target", "ENEMY_CHARACTERS")
                            .put("value", clamp(Integer.parseInt(m.group(1)), 1, 30)));
                } else if ((m = DEAL_DAMAGE_ALL_ENEMY_UNITS.matcher(clause)).find()) {
                    spells.add(new JsonObject()
                            .put("class", "DamageSpell")
                            .put("target", "ENEMY_MINIONS")
                            .put("value", clamp(Integer.parseInt(m.group(1)), 1, 30)));
                } else if ((m = DEAL_DAMAGE_ENEMY_HERO.matcher(clause)).find()) {
                    spells.add(new JsonObject()
                            .put("class", "DamageSpell")
                            .put("target", "ENEMY_HERO")
                            .put("value", clamp(Integer.parseInt(m.group(1)), 1, 30)));
                } else if ((m = DEAL_DAMAGE_GENERIC.matcher(clause)).find()) {
                    int dmg = clamp(Integer.parseInt(m.group(1)), 1, 30);
                    if (allowTargeting && "NONE".equals(targetSelection)) {
                        targetSelection = isBattlecry ? "ENEMY_CHARACTERS" : "ANY";
                        spells.add(new JsonObject()
                                .put("class", "DamageSpell")
                                .put("value", dmg));
                    } else {
                        spells.add(new JsonObject()
                                .put("class", "DamageSpell")
                                .put("target", "ENEMY_CHARACTERS")
                                .put("randomTarget", true)
                                .put("value", dmg));
                    }
                }

                if ((m = RESTORE_ALL_ALLIES.matcher(clause)).find()) {
                    spells.add(new JsonObject()
                            .put("class", "HealSpell")
                            .put("target", "FRIENDLY_CHARACTERS")
                            .put("value", clamp(Integer.parseInt(m.group(1)), 1, 30)));
                } else if ((m = RESTORE_HEALTH.matcher(clause)).find()) {
                    String num = m.group(1) != null ? m.group(1) : m.group(2);
                    spells.add(new JsonObject()
                            .put("class", "HealSpell")
                            .put("target", "FRIENDLY_HERO")
                            .put("value", clamp(Integer.parseInt(num), 1, 30)));
                }

                if ((m = GAIN_ARMOR.matcher(clause)).find()) {
                    spells.add(new JsonObject()
                            .put("class", "BuffSpell")
                            .put("target", "FRIENDLY_HERO")
                            .put("armorBonus", clamp(Integer.parseInt(m.group(1)), 1, 30))
                            .put("name", cardName + "'s Aegis"));
                }

                if ((m = DRAW_CARDS.matcher(clause)).find()) {
                    String countToken = m.group(1).toLowerCase(Locale.ROOT);
                    int count = ("a".equals(countToken) || "an".equals(countToken))
                            ? 1
                            : clamp(Integer.parseInt(countToken), 1, 10);
                    spells.add(new JsonObject()
                            .put("class", "DrawCardSpell")
                            .put("value", count));
                }

                if ((m = BUFF_ALL_ALLIES.matcher(clause)).find()) {
                    spells.add(new JsonObject()
                            .put("class", "BuffSpell")
                            .put("target", "FRIENDLY_MINIONS")
                            .put("attackBonus", clamp(Integer.parseInt(m.group(1)), 0, 20))
                            .put("hpBonus", clamp(Integer.parseInt(m.group(2)), 0, 20))
                            .put("name", cardName));
                } else if ((m = BUFF_SINGLE_ALLY.matcher(clause)).find()) {
                    int atk = clamp(Integer.parseInt(m.group(1)), 0, 20);
                    int hp = clamp(Integer.parseInt(m.group(2)), 0, 20);
                    if (allowTargeting && "NONE".equals(targetSelection)) {
                        targetSelection = "FRIENDLY_MINIONS";
                        spells.add(new JsonObject()
                                .put("class", "BuffSpell")
                                .put("attackBonus", atk)
                                .put("hpBonus", hp)
                                .put("name", cardName));
                    } else {
                        spells.add(new JsonObject()
                                .put("class", "BuffSpell")
                                .put("target", "FRIENDLY_MINIONS")
                                .put("randomTarget", true)
                                .put("attackBonus", atk)
                                .put("hpBonus", hp)
                                .put("name", cardName));
                    }
                } else if (allowSelfBuff && (m = GAIN_SELF_BUFF.matcher(clause)).find()) {
                    spells.add(new JsonObject()
                            .put("class", "BuffSpell")
                            .put("target", "SELF")
                            .put("attackBonus", clamp(Integer.parseInt(m.group(1)), 0, 20))
                            .put("hpBonus", clamp(Integer.parseInt(m.group(2)), 0, 20))
                            .put("name", cardName));
                }
            }
        }

        if (spells.isEmpty()) {
            return new ParsedSpell("NONE", new JsonObject().put("class", "NullSpell"), false);
        }
        if (spells.size() == 1) {
            return new ParsedSpell(targetSelection, spells.get(0), true);
        }
        return new ParsedSpell(
                targetSelection,
                new JsonObject().put("class", "MetaSpell").put("spells", new JsonArray(new ListWrapper(spells))),
                true);
    }

    private static final class ListWrapper extends ArrayList<Object> {
        ListWrapper(List<JsonObject> items) {
            super(items);
        }
    }

    private static boolean containsWord(String lowerText, String word) {
        return Pattern.compile("\\b" + Pattern.quote(word) + "\\b").matcher(lowerText).find();
    }

    private static int clamp(int value, int min, int max) {
        return Math.max(min, Math.min(max, value));
    }
}
