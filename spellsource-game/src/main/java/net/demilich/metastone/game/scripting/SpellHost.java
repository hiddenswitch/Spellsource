package net.demilich.metastone.game.scripting;

/**
 * Runtime-agnostic capability facade exposed to untrusted card scripts across all supported
 * authoring &amp; execution backends (closed-world verified Java 25 / {@code @CompileStatic} Groovy 4
 * bytecode and AssemblyScript {@code asc} &rarr; Chicory WebAssembly JVM-Bytecode AOT).
 * <p>
 * To prevent host-object / {@code GameLogic} exploitation (type confusion, forged entity IDs,
 * stale references across re-entrant trigger mutations, or unrevealed deck probing), every
 * entity reference crossing this interface is an opaque, frame-relative capability handle
 * ({@code >= 1}) minted by {@link ScopedSpellHost} rather than a raw engine {@code Entity} or
 * global {@code Entity.getId()}.
 */
public interface SpellHost {

	int playerEntity(int playerId);

	int enemyHero(int playerId);

	int ownerOf(int entityHandle);

	int hp(int entityHandle);

	int attack(int entityHandle);

	boolean isDestroyed(int entityHandle);

	String sourceCardId(int entityHandle);

	int[] battlefieldMinions(int playerId);

	int[] handCards(int playerId);

	int[] deckCards(int playerId);

	int[] aliveAdjacentMinions(int actorHandle);

	int computeSpellDamage(int playerId, int sourceHandle, int baseDamage);

	void dealMagicalDamage(int playerId, int targetHandle, int amount, int sourceHandle);

	void markAsDestroyed(int actorHandle, int sourceHandle);

	void removeCard(int cardHandle);

	void drawCards(int playerId, int count);

	void castChildDamageSpell(int playerId, int sourceHandle, int targetHandle, int damage);

	int randomInt(int bound);

	int ensureEnchantment(int playerId, int hostHandle, String tag, String eventType, String scriptUri);

	int addEnchantmentCounter(int enchantmentOrHostHandle, String key, int delta);

	int getEnchantmentCounter(int hostHandle, String tag, String key);
}
