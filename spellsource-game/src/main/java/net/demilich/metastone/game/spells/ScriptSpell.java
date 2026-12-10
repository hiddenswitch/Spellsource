package net.demilich.metastone.game.spells;

import net.demilich.metastone.game.GameContext;
import net.demilich.metastone.game.Player;
import net.demilich.metastone.game.entities.Entity;
import net.demilich.metastone.game.scripting.CardScriptRegistry;
import net.demilich.metastone.game.scripting.CompiledCardModule;
import net.demilich.metastone.game.scripting.ScopedSpellHost;
import net.demilich.metastone.game.scripting.SpellBudget;
import net.demilich.metastone.game.spells.desc.SpellArg;
import net.demilich.metastone.game.spells.desc.SpellDesc;
import net.demilich.metastone.game.spells.trigger.Trigger;
import net.demilich.metastone.game.targeting.EntityReference;

/**
 * Runtime-agnostic {@link Spell} that dispatches a logical script URI
 * (e.g. {@code "custom.legendaries/onRollingFireballCast"}) through {@link CardScriptRegistry}
 * behind a hardened {@link ScopedSpellHost} capability membrane and unified {@link SpellBudget}.
 * <p>
 * Card JSON definitions, {@link net.demilich.metastone.game.spells.trigger.ScriptEnchantment}, and
 * {@code GameStateValueBehaviour} have zero coupling to whether the underlying module was compiled
 * from Java 25, {@code @CompileStatic} Groovy 4, or AssemblyScript ({@code asc} &rarr; Chicory Wasm AOT).
 */
public class ScriptSpell extends Spell {

	public static SpellDesc create(String scriptUri) {
		return create(scriptUri, 0);
	}

	public static SpellDesc create(String scriptUri, int value) {
		SpellDesc desc = new SpellDesc(ScriptSpell.class);
		desc.put(SpellArg.DESCRIPTION, scriptUri);
		desc.put(SpellArg.VALUE, value);
		return desc;
	}

	public static SpellDesc createTriggerDispatch(String scriptUri, int enchantmentRawId) {
		SpellDesc desc = new SpellDesc(ScriptSpell.class);
		desc.put(SpellArg.DESCRIPTION, scriptUri);
		desc.put(SpellArg.TARGET, EntityReference.EVENT_TARGET);
		desc.put(SpellArg.SECONDARY_VALUE, enchantmentRawId);
		desc.put(SpellArg.VALUE, 0);
		return desc;
	}

	@Override
	protected void onCast(GameContext context, Player player, SpellDesc desc, Entity source, Entity target) {
		String scriptUri = desc.getString(SpellArg.DESCRIPTION);
		CardScriptRegistry.ParsedScriptUri parsed = CardScriptRegistry.ParsedScriptUri.parse(scriptUri);
		int value = desc.getInt(SpellArg.VALUE, 0);

		Entity effectiveTarget = target;
		if (effectiveTarget == null && !context.getEventTargetStack().isEmpty()) {
			EntityReference eventRef = context.getEventTargetStack().peek();
			if (eventRef != null && !eventRef.equals(EntityReference.NONE)) {
				effectiveTarget = context.tryFind(eventRef);
			}
		}

		Entity effectiveSource = source;
		if (desc.containsKey(SpellArg.SECONDARY_VALUE)) {
			int enchId = desc.getInt(SpellArg.SECONDARY_VALUE, -1);
			for (Trigger t : context.getTriggers()) {
				if (t instanceof Entity te && te.getId() == enchId) {
					effectiveSource = te;
					break;
				}
			}
		}

		CardScriptRegistry registry = context.getCardCatalogue().scriptRegistry();
		CompiledCardModule module = registry.requireModule(parsed.moduleId());

		// Reuse active SpellBudget across synchronous re-entrant trigger cascades so nested
		// enchantments/child spells share one unified Soroban CPU/memory/depth budget.
		SpellBudget existingBudget = SpellBudget.currentOrNull();
		boolean ownsRootBudget = existingBudget == null;
		SpellBudget budget = ownsRootBudget ? SpellBudget.createDefault() : existingBudget;
		if (ownsRootBudget) {
			SpellBudget.setCurrent(budget);
		}

		budget.enterFrame();
		try {
			ScopedSpellHost scopedHost = new ScopedSpellHost(context, budget, parsed.moduleId());
			int sourceHandle = scopedHost.mintHandle(effectiveSource);
			int targetHandle = scopedHost.mintHandle(effectiveTarget);
			registry.recordInvocation(parsed.moduleId());
			module.invoke(scopedHost, budget, parsed.entryPoint(), player.getId(), sourceHandle, targetHandle, value);
		} finally {
			budget.exitFrame();
			if (ownsRootBudget) {
				SpellBudget.setCurrent(null);
			}
		}
	}
}
