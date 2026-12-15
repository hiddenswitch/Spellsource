#!/bin/sh
set -eu
material=$1
output=$2
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
mkdir -p "$output/gradle-ro" "$output/wrapper/dists" "$output/tools"
# This directory contains a new anonymous public fetch, never a developer working tree.
cp -a "$material/checkout" "$output/checkout"
git -C "$output/checkout" rev-parse HEAD > "$output/revision"
cp -a "$material/gradle-seed/caches/modules-2" "$output/gradle-ro/"
find "$output/gradle-ro" -type f \( -name '*.lock' -o -name gc.properties \) -delete
cp -a "$material/gradle-seed/wrapper/dists/gradle-9.8.2-bin" "$output/wrapper/dists/"
find "$output/wrapper" -type f \( -name '*.lck' -o -name '*.ok' \) -delete
cp -a --no-preserve=ownership "$material/tools/." "$output/tools/"
mv "$output/tools/bin/git" "$output/tools/bin/git.real"
install -m 0755 "$here/git" "$output/tools/bin/git"
for tool in protoc protoc-gen-grpc-java; do
    case "$tool" in
        protoc) artifact='com.google.protobuf/protoc/4.36.2/*/protoc-4.36.2-linux-x86_64.exe';;
        protoc-gen-grpc-java) artifact='io.grpc/protoc-gen-grpc-java/1.85.1/*/protoc-gen-grpc-java-1.85.1-linux-x86_64.exe';;
    esac
    # The wildcard is the Gradle content-addressed module directory.
    set -- "$output"/gradle-ro/modules-2/files-2.1/$artifact
    [ "$#" -eq 1 ] && [ -f "$1" ]
    install -m 0755 "$1" "$output/tools/bin/$tool"
done
install -m 0644 "$here/prepare-workspace.sh" "$here/gradle.properties" "$here/java-workspace.init.gradle" "$output/"
