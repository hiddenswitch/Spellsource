package com.hiddenswitch.spellsource.testutils;

import com.hiddenswitch.spellsource.rpc.Spellsource.CardTypeMessage.CardType;
import net.demilich.metastone.game.cards.Attribute;
import net.demilich.metastone.game.cards.AttributeMap;
import net.demilich.metastone.game.cards.desc.CardDesc;
import net.demilich.metastone.game.spells.NullSpell;
import net.demilich.metastone.game.spells.desc.SpellDesc;
import net.demilich.metastone.game.spells.desc.trigger.EnchantmentDesc;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Description-vs-implementation alignment linter for Spellsource {@link CardDesc} definitions.
 * <p>
 * Catches common Workshop/LLM authoring mismatches before cards enter playtesting:
 * <ul>
 *   <li>{@code NULL_SPELL_STUB}: top-level {@link NullSpell} placeholder in {@code spell},
 *       {@code battlecry.spell}, {@code deathrattle}, {@code trigger(s)}, {@code secret}, or {@code quest}.</li>
 *   <li>{@code MISSING_KEYWORD_ATTRIBUTE}: standalone keyword clauses declared in the card's
 *       description (e.g. {@code Guard}/{@code Taunt}, {@code Elusive}, {@code Dash}/{@code Rush},
 *       {@code Dodge}/{@code Divine Shield}, {@code Drain}/{@code Lifesteal}, {@code Reborn},
 *       {@code Charge}, {@code Hidden}/{@code Stealth}, {@code Toxic}/{@code Poisonous},
 *       {@code Double Attack}/{@code Windfury}) without the corresponding {@link Attribute}.</li>
 *   <li>Mismatched {@code Battlecry}/{@code Opener} and {@code Deathrattle}/{@code Aftermath}
 *       declarations (missing implementation, missing attribute, orphan attribute, or opener placed
 *       in the {@code spell} slot on a minion/weapon).</li>
 * </ul>
 */
public final class CardDescriptionAlignmentLinter {

	public enum Severity {
		ERROR,
		WARNING
	}

	public record LintFinding(
			@NotNull Severity severity,
			@NotNull String code,
			@NotNull String message
	) {
	}

	private record KeywordRule(Pattern exactTokenPattern, Attribute attribute, String label) {
	}

	private static final List<KeywordRule> KEYWORD_RULES = List.of(
			new KeywordRule(Pattern.compile("^(?:Guard|Taunt)$", Pattern.CASE_INSENSITIVE), Attribute.TAUNT, "Guard/Taunt"),
			new KeywordRule(Pattern.compile("^Elusive$", Pattern.CASE_INSENSITIVE), Attribute.UNTARGETABLE_BY_SPELLS, "Elusive"),
			new KeywordRule(Pattern.compile("^(?:Dash|Rush)$", Pattern.CASE_INSENSITIVE), Attribute.RUSH, "Dash/Rush"),
			new KeywordRule(Pattern.compile("^(?:Dodge|Divine\\s+Shield)$", Pattern.CASE_INSENSITIVE), Attribute.DIVINE_SHIELD, "Dodge/Divine Shield"),
			new KeywordRule(Pattern.compile("^(?:Drain|Lifesteal)$", Pattern.CASE_INSENSITIVE), Attribute.LIFESTEAL, "Drain/Lifesteal"),
			new KeywordRule(Pattern.compile("^Reborn$", Pattern.CASE_INSENSITIVE), Attribute.REBORN, "Reborn"),
			new KeywordRule(Pattern.compile("^(?:Charge|Blitz)$", Pattern.CASE_INSENSITIVE), Attribute.CHARGE, "Charge/Blitz"),
			new KeywordRule(Pattern.compile("^(?:Hidden|Stealth)$", Pattern.CASE_INSENSITIVE), Attribute.STEALTH, "Hidden/Stealth"),
			new KeywordRule(Pattern.compile("^(?:Toxic|Poisonous)$", Pattern.CASE_INSENSITIVE), Attribute.POISONOUS, "Toxic/Poisonous"),
			new KeywordRule(Pattern.compile("^(?:Double\\s+Attack|Windfury)$", Pattern.CASE_INSENSITIVE), Attribute.WINDFURY, "Double Attack/Windfury")
	);

	private static final Pattern HTML_TAG = Pattern.compile("<[^>]+>");
	private static final Pattern BBCODE_TAG = Pattern.compile("\\[/?[a-zA-Z0-9=#_-]+\\]");
	private static final Pattern MULTI_SPACE = Pattern.compile("\\s+");
	private static final Pattern SENTENCE_SPLIT = Pattern.compile("[.!?\\n;]+");
	private static final Pattern TOKEN_SPLIT = Pattern.compile("\\s*(?:,|\\band\\b)\\s*", Pattern.CASE_INSENSITIVE);
	private static final Pattern OPENER_HEADER = Pattern.compile("(?:^|[\\s.;!?\\n])(?:Opener|Battlecry)\\s*:", Pattern.CASE_INSENSITIVE);
	private static final Pattern AFTERMATH_HEADER = Pattern.compile("(?:^|[\\s.;!?\\n])(?:Aftermath|Deathrattle)\\s*:", Pattern.CASE_INSENSITIVE);
	private static final Pattern EFFECT_HEADER = Pattern.compile(
			"\\b(?:Opener|Battlecry|Aftermath|Deathrattle|Combo|Choose\\s+One|Finale|Triggered|Whenever|After|Before|When|At\\s+the|Inspire|Overkill|Frenzy|Outcast|Quickdraw|Spellburst|Honorable\\s+Kill)\\b",
			Pattern.CASE_INSENSITIVE);

	private CardDescriptionAlignmentLinter() {
	}

	public static @NotNull List<LintFinding> lint(@Nullable CardDesc desc) {
		List<LintFinding> findings = new ArrayList<>();
		if (desc == null) {
			return findings;
		}
		String cardId = desc.getId() != null && !desc.getId().isBlank() ? desc.getId() : "<unnamed>";
		CardType type = desc.getType();
		String description = desc.getDescription() != null ? desc.getDescription() : "";
		String cleaned = stripMarkup(description);
		AttributeMap attributes = desc.getAttributes();

		// 1. NullSpell stub detection
		boolean hasAlternateSpellMechanic = desc.getAura() != null
				|| (desc.getAuras() != null && desc.getAuras().length > 0)
				|| desc.getTrigger() != null
				|| (desc.getTriggers() != null && desc.getTriggers().length > 0)
				|| (desc.getPassiveTriggers() != null && desc.getPassiveTriggers().length > 0)
				|| desc.getDeckTrigger() != null
				|| (desc.getGameTriggers() != null && desc.getGameTriggers().length > 0);

		if (type == CardType.SPELL && isNullSpell(desc.getSpell()) && !hasAlternateSpellMechanic) {
			findings.add(new LintFinding(
					Severity.ERROR,
					"NULL_SPELL_STUB",
					"Card '" + cardId + "' uses a NullSpell stub in 'spell'; implement the described effect instead of NullSpell."));
		}
		if (desc.getBattlecry() != null && isNullSpell(desc.getBattlecry().getSpell())) {
			findings.add(new LintFinding(
					Severity.ERROR,
					"NULL_SPELL_STUB",
					"Card '" + cardId + "' uses a NullSpell stub in 'battlecry.spell'; implement the described Opener/Battlecry effect."));
		}
		if (isNullSpell(desc.getDeathrattle())) {
			findings.add(new LintFinding(
					Severity.ERROR,
					"NULL_SPELL_STUB",
					"Card '" + cardId + "' uses a NullSpell stub in 'deathrattle'; implement the described Aftermath/Deathrattle effect."));
		}
		checkTriggerNullSpell(cardId, "trigger", desc.getTrigger(), findings);
		checkTriggerNullSpell(cardId, "deckTrigger", desc.getDeckTrigger(), findings);
		checkTriggerArrayNullSpell(cardId, "triggers", desc.getTriggers(), findings);
		checkTriggerArrayNullSpell(cardId, "passiveTriggers", desc.getPassiveTriggers(), findings);
		checkTriggerArrayNullSpell(cardId, "gameTriggers", desc.getGameTriggers(), findings);

		// 2. Missing keyword attributes (on MINION, WEAPON, HERO)
		if (type == CardType.MINION || type == CardType.WEAPON || type == CardType.HERO) {
			for (KeywordRule rule : extractDeclaredKeywords(cleaned)) {
				if (!hasTruthyAttribute(attributes, rule.attribute())) {
					findings.add(new LintFinding(
							Severity.ERROR,
							"MISSING_KEYWORD_ATTRIBUTE",
							"Card '" + cardId + "' declares keyword '" + rule.label()
									+ "' in description but is missing attributes." + rule.attribute().name() + " = true."));
				}
			}
		}

		// 3. Battlecry / Opener alignment
		boolean hasOpenerText = OPENER_HEADER.matcher(cleaned).find();
		boolean hasBattlecryImpl = desc.getBattlecry() != null
				|| (desc.getChooseOneBattlecries() != null && desc.getChooseOneBattlecries().length > 0);
		boolean hasBattlecrySpell = desc.getBattlecry() != null && desc.getBattlecry().getSpell() != null;
		boolean hasChooseOneBattlecries = desc.getChooseOneBattlecries() != null && desc.getChooseOneBattlecries().length > 0;
		boolean hasBattlecryAttr = hasTruthyAttribute(attributes, Attribute.BATTLECRY);

		if (hasOpenerText && !hasBattlecrySpell && !hasChooseOneBattlecries) {
			findings.add(new LintFinding(
					Severity.ERROR,
					"MISSING_BATTLECRY_IMPL",
					"Card '" + cardId + "' description declares 'Opener:'/'Battlecry:' but cardDesc.battlecry is missing or has no spell."));
		}
		if ((hasOpenerText || hasBattlecryImpl) && !hasBattlecryAttr) {
			findings.add(new LintFinding(
					Severity.ERROR,
					"MISSING_BATTLECRY_ATTRIBUTE",
					"Card '" + cardId + "' has an Opener/Battlecry but is missing attributes.BATTLECRY = true."));
		}
		if (hasBattlecryAttr && !hasBattlecryImpl) {
			findings.add(new LintFinding(
					Severity.ERROR,
					"ORPHAN_BATTLECRY_ATTRIBUTE",
					"Card '" + cardId + "' sets attributes.BATTLECRY = true but has no battlecry implementation."));
		}
		if (hasOpenerText && (type == CardType.MINION || type == CardType.WEAPON) && desc.getSpell() != null) {
			findings.add(new LintFinding(
					Severity.ERROR,
					"BATTLECRY_USES_SPELL_SLOT",
					"Card '" + cardId + "' declares 'Opener:'/'Battlecry:' on a " + type.name()
							+ " but populates 'spell' instead of 'battlecry'."));
		}

		// 4. Deathrattle / Aftermath alignment
		boolean hasAftermathText = AFTERMATH_HEADER.matcher(cleaned).find();
		boolean hasDeathrattleImpl = desc.getDeathrattle() != null;
		boolean hasDeathrattleAttr = hasTruthyAttribute(attributes, Attribute.DEATHRATTLES);

		if (hasAftermathText && !hasDeathrattleImpl) {
			findings.add(new LintFinding(
					Severity.ERROR,
					"MISSING_DEATHRATTLE_IMPL",
					"Card '" + cardId + "' description declares 'Aftermath:'/'Deathrattle:' but cardDesc.deathrattle is missing."));
		}
		if ((hasAftermathText || hasDeathrattleImpl) && !hasDeathrattleAttr) {
			findings.add(new LintFinding(
					Severity.ERROR,
					"MISSING_DEATHRATTLE_ATTRIBUTE",
					"Card '" + cardId + "' has an Aftermath/Deathrattle but is missing attributes.DEATHRATTLES = true."));
		}
		if (hasDeathrattleAttr && !hasDeathrattleImpl) {
			findings.add(new LintFinding(
					Severity.ERROR,
					"ORPHAN_DEATHRATTLE_ATTRIBUTE",
					"Card '" + cardId + "' sets attributes.DEATHRATTLES = true but has no deathrattle implementation."));
		}

		return findings;
	}

	private static void checkTriggerNullSpell(String cardId, String slot, @Nullable EnchantmentDesc trigger, List<LintFinding> findings) {
		if (trigger != null && isNullSpell(trigger.getSpell())) {
			findings.add(new LintFinding(
					Severity.ERROR,
					"NULL_SPELL_STUB",
					"Card '" + cardId + "' uses a NullSpell stub in '" + slot + ".spell'; implement the triggered effect."));
		}
	}

	private static void checkTriggerArrayNullSpell(String cardId, String slot, @Nullable EnchantmentDesc[] triggers, List<LintFinding> findings) {
		if (triggers == null) {
			return;
		}
		for (int i = 0; i < triggers.length; i++) {
			checkTriggerNullSpell(cardId, slot + "[" + i + "]", triggers[i], findings);
		}
	}

	private static boolean isNullSpell(@Nullable SpellDesc spell) {
		return spell != null && NullSpell.class.equals(spell.getDescClass());
	}

	private static boolean hasTruthyAttribute(@Nullable AttributeMap attributes, Attribute attribute) {
		if (attributes == null || !attributes.containsKey(attribute)) {
			return false;
		}
		Object value = attributes.get(attribute);
		if (value instanceof Boolean b) {
			return b;
		}
		if (value instanceof Number n) {
			return n.intValue() != 0;
		}
		return value != null;
	}

	private static String stripMarkup(String text) {
		String noHtml = HTML_TAG.matcher(text).replaceAll(" ");
		String noBb = BBCODE_TAG.matcher(noHtml).replaceAll(" ");
		return MULTI_SPACE.matcher(noBb).replaceAll(" ").trim();
	}

	private static List<KeywordRule> extractDeclaredKeywords(String cleanedDescription) {
		if (cleanedDescription.isEmpty()) {
			return List.of();
		}
		Map<Attribute, KeywordRule> matched = new LinkedHashMap<>();
		for (String rawSentence : SENTENCE_SPLIT.split(cleanedDescription)) {
			String sentence = rawSentence.trim();
			if (sentence.isEmpty() || sentence.contains(":") || EFFECT_HEADER.matcher(sentence).find()) {
				continue;
			}
			String[] tokens = TOKEN_SPLIT.split(sentence);
			List<KeywordRule> sentenceRules = new ArrayList<>();
			boolean allKeywords = true;
			for (String rawToken : tokens) {
				String token = rawToken.trim();
				if (token.isEmpty()) {
					continue;
				}
				KeywordRule found = null;
				for (KeywordRule rule : KEYWORD_RULES) {
					if (rule.exactTokenPattern().matcher(token).matches()) {
						found = rule;
						break;
					}
				}
				if (found == null) {
					allKeywords = false;
					break;
				}
				sentenceRules.add(found);
			}
			if (allKeywords && !sentenceRules.isEmpty()) {
				for (KeywordRule rule : sentenceRules) {
					matched.put(rule.attribute(), rule);
				}
			}
		}
		return List.copyOf(matched.values());
	}
}
