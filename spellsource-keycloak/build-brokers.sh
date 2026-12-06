#!/usr/bin/env bash
# Build provider files consumed by the Keycloak GitOps kustomization.
set -euo pipefail
output=${1:?Provide the provider output directory}
mkdir -p "$output"
output=$(realpath "$output")
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"

curl -fsSL --retry 3 'https://codeload.github.com/wienni112/keycloak-steam-provider/tar.gz/060f706aabac130e51a5a7dbd95fd5f2bde87a47' -o steam.tar.gz
echo 'ad699d58da4f0ac52aee01246085c8ac2b6006ab663171bf5d4858bdfbdd7f36  steam.tar.gz' | sha256sum -c -
mkdir source
tar -xzf steam.tar.gz --strip-components=1 -C source
mvn -B -ntp -f source/pom.xml verify
# Jar only the provider classes and SPI descriptors. Fix timestamps for reproducible builds.
jar --create --file steam.jar --date=2026-11-08T00:00:00Z --no-manifest -C source/target/classes .
curl -fsSL --retry 3 'https://github.com/klausbetz/apple-identity-provider-keycloak/releases/download/1.18.0/apple-identity-provider-1.18.0.jar' -o apple.jar
echo 'f9ebd7f211dbadf6816b3291aced0f5e9cee2fd136145ce052c57ca84696380c  apple.jar' | sha256sum -c -
install -m 0644 steam.jar apple.jar "$output/"
install -m 0644 source/LICENSE "$output/steam-LICENSE"
curl -fsSL --retry 3 'https://raw.githubusercontent.com/klausbetz/apple-identity-provider-keycloak/1.18.0/LICENSE' -o apple-LICENSE
echo 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4  apple-LICENSE' | sha256sum -c -
install -m 0644 apple-LICENSE "$output/apple-LICENSE"
