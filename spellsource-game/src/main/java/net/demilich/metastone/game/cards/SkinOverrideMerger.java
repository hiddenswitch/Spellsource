package net.demilich.metastone.game.cards;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.hiddenswitch.spellsource.rpc.Spellsource;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.stream.Stream;

/**
 * Deterministically merges {@code art.skinOverridesJson} payloads declared on
 * {@link Spellsource.CardTypeMessage.CardType#MISC_CONTENT},
 * {@link Spellsource.CardTypeMessage.CardType#FORMAT}, and active game-rules/setup cards.
 */
public final class SkinOverrideMerger {
	private static final Logger LOGGER = LoggerFactory.getLogger(SkinOverrideMerger.class);
	private static final ObjectMapper MAPPER = new ObjectMapper();
	private static final String[] MERGE_SECTIONS = new String[]{"slots", "sprites", "paths"};

	private SkinOverrideMerger() {
	}

	/**
	 * Collects and merges {@code art.skinOverridesJson} across a stream of cards:
	 * {@code MISC_CONTENT} cards first (sorted by cardId), then {@code FORMAT} cards (sorted by cardId).
	 */
	public static String mergeFromCatalogueCards(Stream<Card> cards) {
		if (cards == null) {
			return "";
		}
		List<Card> miscCards = new ArrayList<>();
		List<Card> formatCards = new ArrayList<>();
		cards.forEach(card -> {
			if (card == null || card.getDesc() == null || card.getDesc().getArt() == null) {
				return;
			}
			var json = card.getDesc().getArt().getSkinOverridesJson();
			if (json == null || json.isBlank()) {
				return;
			}
			var type = card.getCardType();
			if (type == Spellsource.CardTypeMessage.CardType.MISC_CONTENT) {
				miscCards.add(card);
			} else if (type == Spellsource.CardTypeMessage.CardType.FORMAT) {
				formatCards.add(card);
			}
		});

		if (miscCards.isEmpty() && formatCards.isEmpty()) {
			return "";
		}

		miscCards.sort(Comparator.comparing(Card::getCardId));
		formatCards.sort(Comparator.comparing(Card::getCardId));

		List<String> layers = new ArrayList<>(miscCards.size() + formatCards.size());
		for (var card : miscCards) {
			layers.add(card.getDesc().getArt().getSkinOverridesJson());
		}
		for (var card : formatCards) {
			layers.add(card.getDesc().getArt().getSkinOverridesJson());
		}
		return mergeJsonLayers(layers);
	}

	/**
	 * Merges an ordered list of skin override JSON strings where later layers override earlier ones.
	 */
	public static String mergeJsonLayers(List<String> layers) {
		if (layers == null || layers.isEmpty()) {
			return "";
		}
		ObjectNode merged = null;
		for (var raw : layers) {
			if (raw == null || raw.isBlank()) {
				continue;
			}
			try {
				JsonNode node = MAPPER.readTree(raw);
				if (node == null || !node.isObject()) {
					continue;
				}
				if (merged == null) {
					merged = MAPPER.createObjectNode();
				}
				mergeObject(merged, (ObjectNode) node);
			} catch (Exception ex) {
				LOGGER.warn("Ignoring malformed skinOverridesJson layer: {}", ex.getMessage());
			}
		}
		if (merged == null || merged.isEmpty()) {
			return "";
		}
		try {
			return MAPPER.writeValueAsString(merged);
		} catch (Exception ex) {
			LOGGER.warn("Failed to serialize merged skinOverridesJson: {}", ex.getMessage());
			return "";
		}
	}

	private static void mergeObject(ObjectNode target, ObjectNode source) {
		for (var section : MERGE_SECTIONS) {
			JsonNode srcSection = source.get(section);
			if (srcSection != null && srcSection.isObject()) {
				ObjectNode dstSection = target.has(section) && target.get(section).isObject()
						? (ObjectNode) target.get(section)
						: target.putObject(section);
				srcSection.fields().forEachRemaining(entry -> dstSection.set(entry.getKey(), entry.getValue().deepCopy()));
			}
		}
		source.fields().forEachRemaining(entry -> {
			String key = entry.getKey();
			for (var section : MERGE_SECTIONS) {
				if (section.equals(key)) {
					return;
				}
			}
			target.set(key, entry.getValue().deepCopy());
		});
	}
}
