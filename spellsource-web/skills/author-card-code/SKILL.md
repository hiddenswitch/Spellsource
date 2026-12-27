---
name: author-card-code
description: Implement a card mechanic from a designer's request, compile it, exercise it in the game engine, and repair failing behavior.
---

For a card, module or snapshot from an earlier conversation, search_workshop_artifacts finds the saved revision in the designer’s history. Pass its exact messageId, toolCallId and artifactId to read_workshop_artifact before using it.

Inspect the active project and its current revision. Use search_spellsource to find an engine implementation, a similar published card, and an example test at the compiler revision. Use revision `develop` for newly indexed documentation and examples. Use read_spellsource_source with its returned commit, path and line number to check exact types and signatures before writing source. Find a similar card and check the actual handler contract in references/SpellHost.java. Reuse existing effects for declarative mechanics. Write the implementation yourself when the mechanic needs code. Preserve the designer's other cards and handlers.

Use compile_card_script to compile and bind the exported handler on the target card. Examine the compiler diagnostics and fix the source. A successful compile only verifies the artifact. Use `execute_sandbox_check` to execute a deterministic `runGym` scenario against the card. For a custom spell experiment, supply both the experimental implementation and its test. For a lasting regression test, set `groovyOrJavaTest.commitToProject: true`. For custom keywords or enchantments, author a `MISC_CONTENT` card with `tooltips` and always set explicit `"name"` and `"description"` on player-visible attribute-modifying enchantments.

### Test Authoring Rules (`execute_sandbox_check` / `runGym`)
- **Never use tests as reflection probes**: Do NOT write throwaway JUnit/Groovy tests that inspect protobuf descriptors, call `println`, or deliberately `throw` exceptions to learn engine/proto schemas. Use `search_spellsource` + `read_spellsource_source` (e.g. `spellsource-protos/src/main/proto/spellsource.proto`) to read exact schemas and signatures directly.
- **Prefer Groovy `runGym { context, player, opponent -> ... }` scripts** (see `references/rungym-assertions.groovy`) where all `TestBase` helpers (`playMinionCard`, `playCard`, `receiveCard`, `putOnTopOfDeck`, `destroy`, `useHeroPower`) are pre-bound without JUnit class boilerplate, OR use a proper Java `extends TestBase` JUnit 5 `@Test` class.
- **Always write clear assertion failure messages**: e.g. `assert target.hp == 2 : "Expected 2 HP after Snap the Web, got ${target.hp}"`.
- **Assert both positive behavior and negative scoping**: set explicit board/hand/deck state (`player.mana = 10`, `playMinionCard`, `putOnTopOfDeck`), exercise the mechanic, and verify both the intended effect and that unaffected bystanders/heroes stay untouched.
- **Fast iteration vs. full sign-off**: Pass `fuzzGames: 0` while iterating on a targeted `runGym` test; run with default smoke fuzzing (`fuzzGames: 5`) before final sign-off.

Report the actual result and saved revision. When the designer asks to play, call manage_game_session with operation start_match and the requested scenario. The session result renders as a playable reply. Leave publication to the designer.

Use `run_workspace_python` for design briefs, CSVs and JSON. Read the upload paths supplied with the turn. Save reusable derived files in `/workspace/artifacts`, using distinct filenames for independent work, and return their paths for subsequent tool calls. These are private working files. Publishing a card or sharing a project is a separate operation.

New hosted workspaces expose the full read-only public source checkout at `/workspace/spellsource`; read source files there directly. To edit and run Java with Gradle, first call `run_workspace_gradle` with `tasks: ["help"]` to prepare the private copy at `/workspace/java-project` (if the offline Java workspace volume is not mounted in the pod, use `search_spellsource`, `compile_card_script`, and `execute_sandbox_check`). Edit `/workspace/java-project`, run the appropriate project task and optional test filter, and keep the returned build-log path. Gradle runs offline against the shared dependency cache. Save work you want to reuse in `/workspace/artifacts`.
