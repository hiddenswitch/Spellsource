---
name: author-card-code
description: Implement and verify a scripted SpellHost handler when a card needs custom code. Diagnose compiler errors and failing game-engine tests.
---

Start with the requested behavior on one card. Check the active revision and existing handlers. For earlier work, use `search_workshop_artifacts` and pass the matching `messageId`, `toolCallId` and `artifactId` to `read_workshop_artifact`. If the rules leave a material choice open, ask one focused question, such as whether a counter survives returning to hand. Use the designer’s existing names and IDs.

## Choose the implementation

Use `search_spellsource` at the default `compiler` revision to find a similar card, implementation and test. Read exact signatures with `read_spellsource_source` using the returned `commit` and `path`. Set `start` to the relevant line number. Use `develop` for newer documents and examples. If existing effects cover the rules, use `custom-mechanic-and-card` for declarative composition. For animation alone use `spellsource-art`.

## Compile a scripted card

Read `references/SpellHost.java`. The host passes frame-local entity handles starting at 1. Never retain a handle between handler invocations or substitute an engine entity ID. A typical handler is `public static void onCast(SpellHost api, int playerId, int sourceId, int targetId, int value)` in Java or Groovy. AssemblyScript uses `export function onCast(api: SpellHost, playerId: i32, sourceId: i32, targetId: i32, value: i32): i32` with an integer return.

Call `compile_card_script` with `language` (`groovy`, `java` or `assemblyscript`), `moduleId` and `source`. Use `persistToProject: false` for a compile-only experiment. For a saved handler, supply the existing `cardKey`, `entryPoint`, `bindSlot` (`auto`, `spell`, `battlecry` or `deathrattle`) and `persistToProject: true`. Use `none` to preserve a manually wired slot. Keep any prior exported handlers when replacing a module. Inspect the diagnostics and repair the source.

For persistent counters use `api.ensureEnchantment(playerId, hostHandle, tag, eventType, "moduleId/onTrigger")`, `api.addEnchantmentCounter(enchHandle, key, delta)` and `api.getEnchantmentCounter(hostHandle, tag, key)`. For example, `rule:extra_hand_cards` on `api.playerEntity(playerId)` changes hand capacity. Reuse this mechanism for custom state without adding enum values.

## Test the mechanic in the engine

- Use `execute_sandbox_check` with `groovyOrJavaTest` containing `testKey`, `language` (`GROOVY` or `JAVA`) and `source`. Set `commitToProject: true` inside that object for a lasting regression test. A temporary `customSpellExperiment` needs its own implementation and test source.
- Prefer Groovy `runGym { context, player, opponent -> ... }` with the bound `TestBase` helpers `playMinionCard`, `playCard`, `receiveCard`, `putOnTopOfDeck`, `destroy` and `useHeroPower`. Java tests extend `TestBase` and use JUnit 5 `@Test`. See `references/rungym-assertions.groovy`.
- Set the relevant state explicitly. Assert the intended result and a boundary case with clear failure messages. Use source lookup for schemas and signatures. Avoid reflection, print probes or deliberate test exceptions.
- Iterate with `fuzzGames: 0`, then run the default five smoke games. Check the test results separately from compilation and report the actual status and saved revision.

For a requested playtest, use `live-playtest-and-rebalance` to prepare the Play button with `manage_game_session`. The match starts when the designer presses Play. Leave publication to the designer.

## Optional workspace work

Use `run_workspace_python` for design briefs, CSVs and JSON. Read the upload paths supplied with the turn. Save reusable derived files in `/workspace/artifacts`, using distinct filenames for independent work, and return their paths for subsequent tool calls. These are private working files. Publishing a card or sharing a project is a separate operation.

In hosted workspaces, read the public checkout at `/workspace/spellsource`. The first `run_workspace_gradle` call prepares a private writable copy at `/workspace/java-project`. Use `tasks: ["help"]` if you need the copy before editing. Run project-qualified tasks offline with an optional test filter and keep the build-log path. If the Java volume is unavailable, use `search_spellsource`, `compile_card_script` and `execute_sandbox_check`.
