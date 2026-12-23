# Hosted Java workspace

New workspaces mount the pinned public source at `/workspace/spellsource` read-only. The checkout includes Git metadata for a single commit and the two public build dependencies. Private repositories, LFS asset bodies, credentials, developer caches and user uploads stay out of the image. Use `run_workspace_gradle` to create and reuse a writable copy in `/workspace/java-project`. The worker runs offline. Add dependencies to the seed build before using them in a session.

## Refresh the source volume

Use Linux amd64 with Docker, JDK 25, Node and Corepack. Set SANDBOX_IMAGE to the deployed worker image, REVISION to a full public commit and IMAGE to a new registry tag. Run from this directory.

```sh
temp=$(mktemp -d)
bash prepare-material.sh "$REVISION" "$temp/material"
sh assemble-volume.sh "$temp/material" "$temp/image"
docker build -f Dockerfile -t "$IMAGE" "$temp/image"
docker push "$IMAGE"
```

Mount the resulting digest in a disposable worker without user files. Run the following from its shell.

```sh
export GRADLE_RO_DEP_CACHE=/opt/spellsource-java/gradle-ro GRADLE_USER_HOME=/workspace/.gradle
sh /opt/spellsource-java/prepare-workspace.sh /workspace/java-project "$GRADLE_USER_HOME"
export PATH="$GRADLE_USER_HOME/workspace-tools/bin:$PATH"
cd /workspace/java-project
git rev-parse HEAD
sh gradlew --offline --no-daemon --no-configuration-cache --max-workers=2 \
  :spellsource-authoring-sandbox:test --tests '*SandboxRunnerDaemonTest.testCompileCustomSpellExperimentInDisposableClassLoader' \
  :spellsource-cards-git:test --tests '*CoreTests.testYokaiFire'
```

Update both the hosted workspace template in GitOps and the example tenant manifest after verification. Existing claims keep their original revision.
