#!/usr/bin/env bash
# Build only from an anonymous public checkout. Never package a working tree or developer cache.
set -euo pipefail
revision=${1:?public commit SHA required}
[[ "$revision" =~ ^[a-f0-9]{40}$ ]]
mkdir -p "${2:?new material directory required}"
root=$(realpath "$2")
here=$(cd "$(dirname "$0")" && pwd)
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 GIT_LFS_SKIP_SMUDGE=1
export GRADLE_USER_HOME="$root/gradle-seed"
mkdir "$root/checkout" "$GRADLE_USER_HOME"
cd "$root/checkout"
git init -q
git remote add origin https://github.com/hiddenswitch/Spellsource.git
git fetch --no-tags --depth=1 origin "$revision"
git checkout -q --detach FETCH_HEAD
test "$(git rev-parse HEAD)" = "$revision"
git -c url."https://github.com/".insteadOf=git@github.com: submodule update --depth=1 --init vertx-jooq-fork spellsource-ts-proto/ts-proto
cp -a "$root/checkout" "$root/build-checkout"
cd "$root/build-checkout"
sh gradlew -I "$here/java-workspace.init.gradle" --no-daemon --max-workers=3 --no-configuration-cache \
  :spellsource-authoring-sandbox:test --tests '*SandboxRunnerDaemonTest.testCompileCustomSpellExperimentInDisposableClassLoader' \
  :spellsource-cards-git:test --tests '*CoreTests.testYokaiFire'

# Extract Git using the same distribution and architecture as the runtime.
docker run --rm --entrypoint sh --user 0 -v "$root:/out" \
  -e "OWNER=$(id -u):$(id -g)" "${SANDBOX_IMAGE:?set SANDBOX_IMAGE to the worker image}" -ec '
    cd /tmp
    apt-get update -qq
    apt-get download git
    dpkg-deb -x git_*.deb /tmp/git
    mkdir -p /out/tools/bin /out/tools/libexec /out/tools/share
    cp /tmp/git/usr/bin/git /out/tools/bin/
    cp -a /tmp/git/usr/lib/git-core /out/tools/libexec/
    cp -a /tmp/git/usr/share/git-core /out/tools/share/
    /out/tools/bin/git --version
    chown -R "$OWNER" /out/tools'
