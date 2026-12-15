# Parked Java workspace image

The native editor release shipped independently. This directory preserves a local prototype for an optional authoring workspace volume. The source revision is `ba2590c3fe1048a29419bea464dc07db9d333a75` from the public Spellsource repository. The prototype initialized the two public CI submodules, `vertx-jooq-fork` and `spellsource-ts-proto/ts-proto`, with an anonymous shallow fetch. Private submodule contents were excluded.

The local material directory is `/tmp/spell-java-volume-material`. Its `checkout` is the clean public source, `build-checkout` was the writable warm build, `gradle-seed` is a fresh Gradle home populated only by the public build, and `tools` contains the Git 2.47.3 package from the sandbox's Debian distribution. `assemble-volume.sh MATERIAL OUTPUT` assembled these into an empty `image` directory. The assembly copies the dedicated Gradle dependency cache, the clean wrapper distribution and the two native Java/protobuf generators. The delivered mount layout uses `/opt/spellsource-java/{checkout,gradle-ro,wrapper,tools}`.

With the source mounted read-only, the actual authoring sandbox's UID 1000 ran the setup twice concurrently, retained a private draft on a subsequent setup, and read the correct commit using Git from `/workspace/spellsource`. Temurin 25.0.5.1 and Gradle 9.8.2 then compiled and passed a custom-spell compiler test and a card engine test in a network-disabled container limited to 2 CPUs and 2 GiB. The final test invocation reused the private Gradle home from the failed first run after correcting the protobuf init script. Its output is in `/tmp/spell-java-oci-offline2.log`.

```sh
export GRADLE_RO_DEP_CACHE=/opt/spellsource-java/gradle-ro
export GRADLE_USER_HOME=/workspace/.gradle
sh /opt/spellsource-java/prepare-workspace.sh /workspace/java-project "$GRADLE_USER_HOME"
export PATH="$GRADLE_USER_HOME/workspace-tools/bin:$PATH"
git -C /workspace/spellsource rev-parse HEAD
cd /workspace/java-project
./gradlew --offline --no-daemon :spellsource-authoring-sandbox:test \
  --tests '*SandboxRunnerDaemonTest.testCompileCustomSpellExperimentInDisposableClassLoader' \
  :spellsource-cards-git:test --tests '*CoreTests.testYokaiFire'
```

The unpacked volume measured 842 MiB. After testing, the writable project used 473 MiB and the private Gradle home used 633 MiB. Direct execution from a separate read-only, noexec Docker volume was confirmed to fail as intended. A fresh end-to-end test using that noexec mount, publication of an OCI digest, and Kubernetes integration remain pending. The image was never published or deployed. The private Git tool directory belongs to the sandbox user and should only be used within that execution boundary.
