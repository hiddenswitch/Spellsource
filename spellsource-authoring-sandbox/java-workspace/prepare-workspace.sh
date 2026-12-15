#!/bin/sh
set -eu
if [ "$#" -ne 2 ]; then
    echo "Usage: sh prepare-workspace.sh PROJECT_DIRECTORY GRADLE_USER_HOME" >&2
    exit 2
fi
volume=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
mkdir -p -- "$1" "$2"
project=$(CDPATH= cd -- "$1" && pwd -P)
private=$(CDPATH= cd -- "$2" && pwd -P)
[ "$project" != "$private" ] || { echo "Project and Gradle home require separate directories." >&2; exit 2; }
revision=$(cat "$volume/revision")

# Lock both destinations for callers using the same project or the same Gradle home.
prepare() {
    flock -x 8
    flock -x 9
    install_project
    install_gradle
}

install_project() {
    marker=$project/.git/spellsource-workspace-revision
    if [ -f "$marker" ]; then
        [ "$(cat "$marker")" = "$revision" ] || { echo "This project already uses another revision." >&2; return 1; }
        return
    fi
    stage=$project/.spellsource-checkout-install
    if [ ! -e "$stage" ] && [ -e "$project/.git" ]; then
        echo "The destination already contains a Git checkout." >&2
        return 1
    fi
    mkdir -p "$stage"
    if [ ! -f "$stage/copied" ]; then
        mkdir -p "$stage/tree"
        cp -af --no-preserve=ownership "$volume/checkout/." "$stage/tree/"
        # Check all paths before publishing this checkout into a mounted emptyDir.
        for entry in "$stage/tree"/* "$stage/tree"/.[!.]* "$stage/tree"/..?*; do
            [ -e "$entry" ] || [ -L "$entry" ] || continue
            destination="$project/${entry##*/}"
            if [ -e "$destination" ] || [ -L "$destination" ]; then
                echo "Existing project file would be replaced: $destination" >&2
                return 1
            fi
        done
        : > "$stage/copied"
    fi
    # Each move is atomic on this volume. After interruption only unmoved entries remain.
    for entry in "$stage/tree"/* "$stage/tree"/.[!.]* "$stage/tree"/..?*; do
        [ -e "$entry" ] || [ -L "$entry" ] || continue
        mv -T -- "$entry" "$project/${entry##*/}"
    done
    printf '\n/.spellsource-prepare.lock\n/.spellsource-checkout-install/\n' >> "$project/.git/info/exclude"
    printf '%s\n' "$revision" > "$stage/revision"
    mv -T "$stage/revision" "$marker"
    rm -f -- "$stage/copied"
    rmdir "$stage/tree" "$stage"
}

install_gradle() {
    marker=$private/.spellsource-gradle-revision
    if [ -f "$marker" ]; then
        [ "$(cat "$marker")" = "$revision" ] || { echo "This Gradle home already uses another revision." >&2; return 1; }
        return
    fi
    stage=$private/.spellsource-gradle-install
    mkdir -p "$stage" "$private/init.d"
    if [ ! -d "$private/workspace-tools" ]; then
        mkdir -p "$stage/tools"
        cp -af --no-preserve=ownership "$volume/tools/." "$stage/tools/"
        mv -T "$stage/tools" "$private/workspace-tools"
    fi
    for distribution in "$volume"/wrapper/dists/*/*; do
        family=$(basename "$(dirname "$distribution")")
        key=$(basename "$distribution")
        d="$private/wrapper/dists/$family/$key"
        mkdir -p "$d"
        for expanded in "$distribution"/gradle-*; do
            [ -d "$expanded" ] || continue
            ln -sfn "$expanded" "$d/${expanded##*/}"
        done
        : > "$d/$family.zip.ok"
    done
    cp "$volume/gradle.properties" "$stage/gradle.properties"
    mv -T "$stage/gradle.properties" "$private/gradle.properties"
    cp "$volume/java-workspace.init.gradle" "$stage/java-workspace.init.gradle"
    mv -T "$stage/java-workspace.init.gradle" "$private/init.d/java-workspace.init.gradle"
    printf '%s\n' "$revision" > "$stage/revision"
    mv -T "$stage/revision" "$marker"
    rmdir "$stage"
}

prepare 8>"$project/.spellsource-prepare.lock" 9>"$private/.spellsource-prepare.lock"
