---
name: author-card-code
description: Implement or repair a scripted SpellHost handler and verify the saved binding. Diagnose compiler errors and failing engine tests.
---

# Scripted card rules

Use the files under `/opt/spellsource-examples/author-card-code/references/` directly in workspace Python. The linked examples remain available on earlier workers.

## Locate the failure

Reproduce the turn with the current revision. Check the targeting prompt, rule descriptor, bound module, entry point and test fixture. Fix the layer that fails. Use `custom-mechanic-and-card` when an existing effect can express the rule. A working hit with a missing animation belongs in `spellsource-art`.

Find a working handler and test with `search_spellsource` at the default `compiler` revision. Pass its `commit` and `path` to `read_spellsource_source` with `start` at the relevant line. Use `develop` for newer documentation and examples. To recover earlier work, pass `messageId`, `toolCallId` and `artifactId` from `search_workshop_artifacts` to `read_workshop_artifact`.

## Compile and bind

The [SpellHost API](references/SpellHost.java) uses entity handles starting at 1 that last for one invocation. Never store a handle across calls or substitute an engine ID.

- Java and Groovy can use `public static void onCast(SpellHost api, int playerId, int sourceId, int targetId, int value)`.
- AssemblyScript uses `export function onCast(api: SpellHost, playerId: i32, sourceId: i32, targetId: i32, value: i32): i32` with an integer return.
- For persistent state use `api.ensureEnchantment(playerId, hostHandle, tag, eventType, "moduleId/onTrigger")`, `api.addEnchantmentCounter(enchHandle, key, delta)` and `api.getEnchantmentCounter(hostHandle, tag, key)`. For example, `rule:extra_hand_cards` on `api.playerEntity(playerId)` changes hand capacity.

Call `compile_card_script` with `language` (`groovy`, `java` or `assemblyscript`), `moduleId` and `source`. Use `persistToProject: false` for a compile-only experiment. For a saved handler, supply the existing `cardKey`, `entryPoint`, `bindSlot` (`auto`, `spell`, `battlecry` or `deathrattle`) and `persistToProject: true`. Use `none` for a manually wired slot. Preserve other exports when replacing a module.

## Exercise the binding

Call `execute_sandbox_check` on the saved card. Adapt the [two-cast test](references/rungym-assertions.groovy) to the handler’s contract. For a counter, test its initial value, advancement, payoff and reset on the intended host. Use `groovyOrJavaTest` with `testKey`, `language` (`GROOVY` or `JAVA`), `source` and optional `commitToProject: true`. Java tests extend `TestBase` and use Jupiter `@Test`. A temporary `customSpellExperiment` needs both implementation and test source. Check assertions separately from compilation. Use source lookup for signatures and keep reflection and diagnostic probes out of tests.

## Inspect the workspace when needed

Read uploads with `run_workspace_python`. Keep derived files in distinct paths under `/workspace/artifacts`. In hosted workspaces the read-only checkout is `/workspace/spellsource`. The first `run_workspace_gradle` prepares a private writable copy at `/workspace/java-project`. Use `tasks: ["help"]` to prepare it before editing. Run project-qualified tasks offline with an optional test filter. If the volume is unavailable, use source search, compilation and sandbox checks.
