# Installing and releasing Spellsource

Use the **Spellsource packages** workflow on develop with a numeric version such as `1.2.3` for verification. Manual runs upload a build artifact only. Push a matching `packages-1.2.3` tag on a reviewed commit to publish. Pick a new version for each release. Package tags skip the game server release. No private providers, deployments or game clients are published by this job.

Download all assets from the matching GitHub release. Verify them from the download directory. The manifest lists filenames, package coordinates, source commit and hashes.

```sh
version=1.2.3
gh release download "packages-$version" --repo hiddenswitch/Spellsource --dir "$version"
cd "$version"
sha256sum -c SHA256SUMS
python3 -m venv .venv
.venv/bin/pip install ./spellsource-"$version"-*.whl
# Only for machines running the artwork tool server
.venv/bin/pip install ./spellsource_art_mcp-"$version"-*.whl
```

Use the wheels directly with pip. Dependencies may require Git and network access. The isolated authoring worker gets dependencies at image build time. The separate GraphQL command line client lives in [spellsource-cli](../spellsource-cli/README.md).

For Java 25 consumers, use the GitHub Packages Maven repository with a user and package-read token supplied by your build environment. Use the same version for every Spellsource library. Maven metadata resolves transitive dependencies. Downloading one bare JAR omits them.

```groovy
repositories {
    mavenCentral()
    maven {
        url = uri('https://maven.pkg.github.com/hiddenswitch/spellsource')
        credentials {
            username = System.getenv('GITHUB_ACTOR')
            password = System.getenv('GITHUB_TOKEN')
        }
        content { includeGroup 'com.hiddenswitch' }
    }
}
dependencies {
    implementation 'com.hiddenswitch:spellsource-game:1.2.3'
    runtimeOnly 'com.hiddenswitch:spellsource-cards-git:1.2.3'
    testImplementation 'com.hiddenswitch:spellsource-testutils:1.2.3'
}
tasks.withType(JavaExec).configureEach { jvmArgs '--enable-preview' }
tasks.withType(Test).configureEach { jvmArgs '--enable-preview' }
```

Use `spellsource-common` and `spellsource-protos` for shared types and wire messages. The four Vert.x gRPC libraries supply transport dependencies. For a local release rehearsal use a clean checkout, the workflow's two public build dependencies and a Python environment with `build` installed.

```sh
version=1.2.3
revision=$(git rev-parse HEAD)
./gradlew --no-parallel stageJavaPackages :spellsource-cli:build -PdistributionVersion="$version" -PdistributionRevision="$revision"
python tools/package-release.py "$version" "$revision"
(cd "build/distributions/release/$version" && sha256sum -c SHA256SUMS)
```
