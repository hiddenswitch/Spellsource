package net.demilich.metastone.game.scripting;

import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;
import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.actions.GameAction;
import net.demilich.metastone.game.cards.Card;
import net.demilich.metastone.game.entities.Actor;
import net.demilich.metastone.game.entities.Entity;
import net.demilich.metastone.game.entities.EntityLocation;
import net.demilich.metastone.game.entities.minions.Minion;
import net.demilich.metastone.game.logic.GameLogicPlugin;
import net.demilich.metastone.game.spells.desc.SpellDesc;
import net.demilich.metastone.game.targeting.TargetSelection;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import java.util.Collection;
import java.util.Collections;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Project-scoped {@link GameLogicPlugin} backed by a verified, sandboxed {@link CompiledCardModule}
 * registered in the match's {@link CardScriptRegistry}.
 * <p>
 * Allows Workshop authors to bundle custom game lifecycle mechanics (e.g. {@code onTurnStart},
 * {@code onMinionSummoned}, {@code onAfterDamage}) with their project's {@code scriptModule}
 * without modifying core {@code spellsource-game}. Execution runs strictly behind
 * {@link ScopedSpellHost} and {@link SpellBudget} (reusing active budgets across re-entrant
 * cascades so recursive lifecycle triggers are deterministically bounded).
 * <p>
 * Instances are immutable and stateless; each match resolves its own {@link CompiledCardModule}
 * through {@code context.getCardCatalogue().scriptRegistry()}.
 */
public final class ScriptedGameLogicPlugin implements GameLogicPlugin {

	public enum Hook {
		ON_GAME_START("onGameStart"),
		ON_TURN_START("onTurnStart"),
		ON_TURN_END("onTurnEnd"),
		ON_CARD_PLAYED_FROM_HAND("onCardPlayedFromHand"),
		ON_MINION_SUMMONED("onMinionSummoned"),
		ON_AFTER_DAMAGE("onAfterDamage"),
		ON_MINION_DEATH_RESOLVED("onMinionDeathResolved"),
		ON_ENCHANTMENT_ADDED("onEnchantmentAdded"),
		ON_SPELL_CASTED("onSpellCasted"),
		ON_SECRET_REVEALED("onSecretRevealed");

		private static final Map<String, Hook> BY_NAME;

		static {
			Map<String, Hook> map = new LinkedHashMap<>();
			for (Hook h : values()) {
				map.put(h.hookName, h);
			}
			BY_NAME = Collections.unmodifiableMap(map);
		}

		private final String hookName;

		Hook(String hookName) {
			this.hookName = hookName;
		}

		public String hookName() {
			return hookName;
		}

		public static @Nullable Hook fromHookName(@Nullable String name) {
			return name == null ? null : BY_NAME.get(name.trim());
		}
	}

	private final String moduleId;
	private final EnumMap<Hook, String> hooks;

	public ScriptedGameLogicPlugin(@NotNull String moduleId, @NotNull Map<Hook, String> hooks) {
		this.moduleId = Objects.requireNonNull(moduleId, "moduleId");
		if (moduleId.isBlank()) {
			throw new IllegalArgumentException("moduleId must not be blank");
		}
		this.hooks = new EnumMap<>(Hook.class);
		for (var entry : Objects.requireNonNull(hooks, "hooks").entrySet()) {
			if (entry.getKey() != null && entry.getValue() != null && !entry.getValue().isBlank()) {
				this.hooks.put(entry.getKey(), entry.getValue().trim());
			}
		}
		if (this.hooks.isEmpty()) {
			throw new IllegalArgumentException("ScriptedGameLogicPlugin requires at least one lifecycle hook");
		}
	}

	public static @Nullable ScriptedGameLogicPlugin fromHookNames(
			@NotNull String moduleId,
			@Nullable Collection<String> hookNames
	) {
		if (hookNames == null || hookNames.isEmpty()) {
			return null;
		}
		EnumMap<Hook, String> resolved = new EnumMap<>(Hook.class);
		for (String name : hookNames) {
			Hook hook = Hook.fromHookName(name);
			if (hook != null) {
				resolved.put(hook, hook.hookName());
			}
		}
		return resolved.isEmpty() ? null : new ScriptedGameLogicPlugin(moduleId, resolved);
	}

	public static @Nullable ScriptedGameLogicPlugin fromHookMap(
			@NotNull String moduleId,
			@Nullable Map<String, String> hookMap
	) {
		if (hookMap == null || hookMap.isEmpty()) {
			return null;
		}
		EnumMap<Hook, String> resolved = new EnumMap<>(Hook.class);
		for (var entry : hookMap.entrySet()) {
			Hook hook = Hook.fromHookName(entry.getKey());
			if (hook == null) {
				throw new IllegalArgumentException("Unknown GameLogicPlugin lifecycle hook: " + entry.getKey());
			}
			String entryPoint = entry.getValue();
			if (entryPoint == null || entryPoint.isBlank()) {
				entryPoint = hook.hookName();
			}
			resolved.put(hook, entryPoint.trim());
		}
		return resolved.isEmpty() ? null : new ScriptedGameLogicPlugin(moduleId, resolved);
	}

	/**
	 * Parses an optional {@code lifecycleHooks} declaration from a {@code scriptModule} JSON envelope.
	 * Supports either a JSON array of hook names (e.g. {@code ["onTurnStart", "onMinionSummoned"]})
	 * or a JSON object mapping hook names to entry-point names (e.g. {@code {"onTurnStart": "handleTurnStart"}}).
	 */
	public static @Nullable ScriptedGameLogicPlugin fromEnvelope(
			@NotNull String moduleId,
			@Nullable JsonObject envelope
	) {
		if (envelope == null) {
			return null;
		}
		Object raw = envelope.getValue("lifecycleHooks");
		if (raw == null) {
			return null;
		}
		if (raw instanceof JsonArray arr) {
			EnumMap<Hook, String> resolved = new EnumMap<>(Hook.class);
			for (int i = 0; i < arr.size(); i++) {
				String hookName = arr.getString(i);
				Hook hook = Hook.fromHookName(hookName);
				if (hook == null) {
					throw new IllegalArgumentException("Unknown GameLogicPlugin lifecycle hook: " + hookName);
				}
				resolved.put(hook, hook.hookName());
			}
			return resolved.isEmpty() ? null : new ScriptedGameLogicPlugin(moduleId, resolved);
		}
		if (raw instanceof JsonObject obj) {
			Map<String, String> map = new LinkedHashMap<>();
			for (String key : obj.fieldNames()) {
				map.put(key, obj.getString(key));
			}
			return fromHookMap(moduleId, map);
		}
		throw new IllegalArgumentException("lifecycleHooks must be a JSON array or object on module " + moduleId);
	}

	public String moduleId() {
		return moduleId;
	}

	public Map<Hook, String> hooks() {
		return Collections.unmodifiableMap(hooks);
	}

	@Override
	public void onGameStart(GameContext context, Player player) {
		invokeHook(Hook.ON_GAME_START, context, player, player, player.getHero(), 0);
	}

	@Override
	public void onTurnStart(GameContext context, Player player) {
		invokeHook(Hook.ON_TURN_START, context, player, player, player.getHero(), context.getTurn());
	}

	@Override
	public void onTurnEnd(GameContext context, Player player) {
		invokeHook(Hook.ON_TURN_END, context, player, player, player.getHero(), context.getTurn());
	}

	@Override
	public void onCardPlayedFromHand(GameContext context, Player player, Card card, int handIndex, int handSize) {
		invokeHook(Hook.ON_CARD_PLAYED_FROM_HAND, context, player, card, player, handIndex);
	}

	@Override
	public void onMinionSummoned(GameContext context, Player player, Minion minion, Entity source, boolean resolveOpener) {
		invokeHook(Hook.ON_MINION_SUMMONED, context, player, source, minion, resolveOpener ? 1 : 0);
	}

	@Override
	public void onAfterDamage(GameContext context, Player player, Actor target, int damageDealt, Entity source, boolean startedDestroyed) {
		invokeHook(Hook.ON_AFTER_DAMAGE, context, player, source, target, damageDealt);
	}

	@Override
	public void onMinionDeathResolved(GameContext context, Player owner, Actor target, EntityLocation previousLocation) {
		int index = previousLocation != null ? previousLocation.getIndex() : -1;
		invokeHook(Hook.ON_MINION_DEATH_RESOLVED, context, owner, target, owner, index);
	}

	@Override
	public void onEnchantmentAdded(GameContext context, Player player, Entity effectSource, Card enchantmentSource, Entity host) {
		invokeHook(Hook.ON_ENCHANTMENT_ADDED, context, player, enchantmentSource, host, 0);
	}

	@Override
	public void onSpellCasted(GameContext context, Player player, Entity source, SpellDesc spellDesc, List<Entity> targets, TargetSelection targetSelection, GameAction sourceAction, boolean childSpell) {
		Entity primaryTarget = (targets != null && !targets.isEmpty()) ? targets.get(0) : null;
		invokeHook(Hook.ON_SPELL_CASTED, context, player, source, primaryTarget, childSpell ? 1 : 0);
	}

	@Override
	public void onSecretRevealed(GameContext context, Player player, Card secretCard) {
		invokeHook(Hook.ON_SECRET_REVEALED, context, player, secretCard, player, 0);
	}

	private void invokeHook(
			Hook hook,
			GameContext context,
			Player player,
			@Nullable Entity source,
			@Nullable Entity target,
			int value
	) {
		String entryPoint = hooks.get(hook);
		if (entryPoint == null || context == null || player == null) {
			return;
		}
		CardScriptRegistry registry = context.getCardCatalogue().scriptRegistry();
		CompiledCardModule module = registry.requireModule(moduleId);

		SpellBudget existingBudget = SpellBudget.currentOrNull();
		boolean ownsRootBudget = existingBudget == null;
		SpellBudget budget = ownsRootBudget ? SpellBudget.createDefault() : existingBudget;
		if (ownsRootBudget) {
			SpellBudget.setCurrent(budget);
		}

		budget.enterFrame();
		try {
			ScopedSpellHost scopedHost = new ScopedSpellHost(context, budget, moduleId);
			int sourceHandle = scopedHost.mintHandle(source);
			int targetHandle = scopedHost.mintHandle(target);
			registry.recordInvocation(moduleId);
			module.invoke(scopedHost, budget, entryPoint, player.getId(), sourceHandle, targetHandle, value);
		} finally {
			budget.exitFrame();
			if (ownsRootBudget) {
				SpellBudget.setCurrent(null);
			}
		}
	}
}
