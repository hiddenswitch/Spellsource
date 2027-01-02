# Authoring sandbox

One non-root, offline worker serves a designer's coding workspace. Keep the signed-in user's files under the workspace mounts. Start VFX work in a new subdirectory of `/workspace/artifacts/vfx/`. There is no need to recreate a workspace, activate a virtual environment or install a package during an authoring session.

| Work | Entry point | Ownership |
| --- | --- | --- |
| Cards, Java and Groovy match tests | `execute_sandbox_check`, `compile_card_script` | The Java daemon owns its Unix socket and preloaded catalogue. |
| Offline builds | `run_workspace_gradle` | The [Java volume](java-workspace/HANDOFF.md) supplies the read-only checkout. Gradle owns `/workspace/java-project`, `/workspace/.gradle` and its artifact logs. |
| Analysis, Aseprite and pixel work | `run_workspace_python` | Use `sys.executable` to inherit the Python art packages in a child. The [Python tools](python/README.md) also work independently of Unity. |
| Live sprite documents | `edit_aseprite_asset` | Besprited resolves filenames at the artifact root and maintains its own open document and journal. Save before switching documents. |
| 3D venue and responsive layout | `run_workspace_python` with `runtime: "blender"` | [Blockout to Play](../spellsource-web/skills/spellsource-art/references/battlefield-layout.md) covers Blender, the Krea 2 s4 preset and Luau. [Layout v1](battlefield/CONTRACT.md) defines the Unity handoff. |
| Spell and status effects | `spellsource-vfx`, then `build_spell_vfx` | The [agent playbook](../spellsource-web/skills/spellsource-art/references/luau-playbook.md) covers source edits, inspection, validation and attachment. |
| Card layouts, badge effects and tray icons | `spellsource-vfx validate --card-layout`, then `hand` | [Badge Relay](../spellsource-web/skills/spellsource-art/references/luau-playbook.md#animate-a-card-or-stat) shows the five actor sockets. The offline compiler and `upsert_cards` share the same Luau checks. |

## File and process boundaries

* The default bounded Python runner keeps system commands first, followed by the workspace tools. Only `spellsource-vfx` is added at the end of this search path. The CLI uses the sandbox art interpreter in isolation. Node loads a private bundle, and the Luau compiler path and PulseAudio settings apply only to the relevant subprocesses. The direct renderer entry point remains `/usr/local/bin/spellsource-vfx`.
* `init` refuses a populated directory. Keep `study.json`, `study.py`, Luau files, Aseprite sources and `control.json` as inputs. A rerun replaces `effect.json`, `coverage.json`, `cels.png`, `lint.json` and, on full renders, files under `review/`. Copy a review you want to retain before the next run. Use only outputs from a completed pass.
* The default Python call has a 15-second deadline, 12/14-second soft/hard CPU limits, a 32 MiB per-file limit and 16 KiB of text output. Use `--check` to skip Unity. Ask for up to two artifact PNGs via `inspectPng` after a successful run. Print concise metrics. Keep source data and image bytes in the workspace.
* Only the Blender runner selects `/opt/battlefield/venv/bin/python` and adds the Blender CLI and MCP commands after existing tools. It has a 75-second wall deadline, 90/95 seconds of CPU per process, the same 32 MiB file limit and 16 KiB of text output. Its silent audio configuration prevents a 64 MiB PulseAudio allocation. Each Blender Lab stdio session uses a fresh loopback port in the offline pod. A session ends with its caller. Keep durable edits in the workspace.
* The local Unity player also serves hand-card renders. It idles out after 120 seconds by default. The CLI can restart the local player once for a disconnected render. Configured remote endpoints and server-reported errors are never retried by this path.

## Maintenance

The Docker build takes the renderer from `UNITY_RENDERER_IMAGE` and the corresponding save validator, native CLI and reference art from the digest-pinned `LUAU_TOOLS_IMAGE`. When those inputs change, verify the web compiler and study sources against the intended checkout. Only the small bundle, required native libraries and art enter the worker. Keep the sandbox jar, Besprited release and Java source volume pinned independently.

For a Blender-only image refresh, build the module Dockerfile with `--build-arg WORKSPACE_BASE=<digest-pinned pre-Blender workspace image>` to preserve the Java, Besprited, VFX and Unity layers. A normal build assembles those layers from source. Run the opt-in Docker test in `workspace-python.test.ts` with `SPELLSOURCE_BLENDER_IMAGE` set to the candidate image.

From the repository root, run `./gradlew :spellsource-authoring-sandbox:test :spellsource-authoring-sandbox:shadowJar` and `bash scripts/lint-release`. Build the worker with the module as its context and one current shadow jar in `build/libs/`. Run the Python suite with a built native CLI, web dependencies and `SPELLSOURCE_UNITY_RENDERER_BIN` configured. The web tests in `src/__tests__/authoring/workspace-python.test.ts` and `workspace-gradle.test.ts` exercise the bounded runners.

Before changing the image pin, compare the old and new entrypoint, user, environment and non-VFX binaries. In a disposable worker, check a Java and Groovy match, an existing Besprited document, Python imports and normal command resolution, then run and rerun all four VFX studies including `badge-relay`. Check that the original document and unrelated files survive. Update the tenant example, hosted template and web runtime image together. Existing claims retain their worker until normal expiry.

## Board and example refresh

The [Unity export procedure](battlefield/CONTRACT.md#unity-scene-captures)
produces fourteen full boards, one sparse capture and the two editable starters under
`/opt/battlefield/tools`. `run_workspace_python` can copy the starter files
directly, and its Blender runtime exposes `battlefield.unity_views()`,
`battlefield.from_unity(...)` and `battlefield.shot(...)`.

Run `./gradlew :spellsource-authoring-sandbox:authoringExamples` from the
repository root. Then build the independently versioned data image with
`docker build -f spellsource-authoring-sandbox/Dockerfile.kit -t "$KIT" spellsource-authoring-sandbox`.
Publish and pin its digest as the `authoring-kit` image volume. Mount subpaths
`battlefield` at `/opt/battlefield/tools` and `examples` at
`/opt/spellsource-examples`, both read-only. The host image contains the
interpreters, import paths and executable bridge. A kit refresh only changes
the volume digest. Existing claims pick up new content at normal renewal.
For a local test, extract the two directories into one folder and set
`SPELLSOURCE_KIT_PATH` along with `SPELLSOURCE_BLENDER_IMAGE` for the
workspace-python test. Keep runnable files under
`spellsource-web/skills/<skill>/references`. The build makes these available
at `/opt/spellsource-examples/<skill>/references`, along with sample cels
under `assets` and complete game cards under `/opt/spellsource-examples/catalogue`.
The web skill links remain a fallback for workspaces using earlier images.
