# Authoring sandbox

One non-root, offline worker serves a designer's coding workspace. Keep the signed-in user's files under the workspace mounts. Start VFX work in a new subdirectory of `/workspace/artifacts/vfx/`. There is no need to recreate a workspace, activate a virtual environment or install a package during an authoring session.

| Work | Entry point | Ownership |
| --- | --- | --- |
| Cards, Java and Groovy match tests | `execute_sandbox_check`, `compile_card_script` | The Java daemon owns its Unix socket and preloaded catalogue. |
| Offline builds | `run_workspace_gradle` | The [Java volume](java-workspace/HANDOFF.md) supplies the read-only checkout. Gradle owns `/workspace/java-project`, `/workspace/.gradle` and its artifact logs. |
| Analysis, Aseprite and pixel work | `run_workspace_python` | Use `sys.executable` to inherit the Python art packages in a child. The [Python tools](python/README.md) also work independently of Unity. |
| Live sprite documents | `edit_aseprite_asset` | Besprited resolves filenames at the artifact root and maintains its own open document and journal. Save before switching documents. |
| Spell and status effects | `spellsource-vfx`, then `build_spell_vfx` | The [agent playbook](../spellsource-web/skills/spellsource-art/references/luau-playbook.md) covers source edits, inspection, validation and attachment. |

## File and process boundaries

* The bounded Python runner keeps system commands first, followed by the workspace tools. Only `spellsource-vfx` is added at the end of this search path. The CLI uses the sandbox art interpreter in isolation. Node loads a private bundle, and the Luau compiler path and PulseAudio settings apply only to the relevant subprocesses. The direct renderer entry point remains `/usr/local/bin/spellsource-vfx`.
* `init` refuses a populated directory. Keep `study.json`, `study.py`, Luau files, Aseprite sources and `control.json` as inputs. A rerun replaces `effect.json`, `coverage.json`, `cels.png`, `lint.json` and, on full renders, files under `review/`. Copy a review you want to retain before the next run. Use only outputs from a completed pass.
* The Python call has a 15-second deadline, 12/14-second soft/hard CPU limits, a 32 MiB per-file limit and 16 KiB of text output. Use `--check` to skip Unity. Ask for up to two artifact PNGs via `inspectPng` after a successful run. Print concise metrics. Keep source data and image bytes in the workspace.
* The local Unity player also serves hand-card renders. It idles out after 120 seconds by default. The CLI can restart the local player once for a disconnected render. Configured remote endpoints and server-reported errors are never retried by this path.

## Maintenance

The Docker build takes the renderer from `UNITY_RENDERER_IMAGE` and the corresponding save validator, native CLI and reference art from the digest-pinned `LUAU_TOOLS_IMAGE`. When those inputs change, verify the web compiler and study sources against the intended checkout. Only the small bundle, required native libraries and art enter the worker. Keep the sandbox jar, Besprited release and Java source volume pinned independently.

From the repository root, run `./gradlew :spellsource-authoring-sandbox:test :spellsource-authoring-sandbox:shadowJar` and `bash scripts/lint-release`. Build the worker with the module as its context and one current shadow jar in `build/libs/`. Run the Python suite with a built native CLI, web dependencies and `SPELLSOURCE_UNITY_RENDERER_BIN` configured. The web tests in `src/__tests__/authoring/workspace-python.test.ts` and `workspace-gradle.test.ts` exercise the bounded runners.

Before changing the image pin, compare the old and new entrypoint, user, environment and non-VFX binaries. In a disposable worker, check a Java and Groovy match, an existing Besprited document, Python imports and normal command resolution, then run and rerun all three VFX studies. Check that the original document and unrelated files survive. Update the tenant example, hosted template and web runtime image together. Existing claims retain their worker until normal expiry.
