# Additional Workshop catalogues

A deployment administrator imports a validated data bundle into PostgreSQL. The ordinary Collection, matchmaking catalogue and published cards stay independent. A Workshop playtest opts in with both `scenario.catalogueKey` and `scenario.formatName`. The selected release is pinned to playable content. Replacing the active version affects future games. Pinned snapshots keep the prior version, so retain its rows and compatible mechanics.

## Prepare a release

Use JDK 25 and a trusted card resource provider with its dependencies. The exporter executes the provider in a separate JVM, so only use reviewed code. The server must never put this full JAR on its classpath. Keep provider data, operator manifests and exported bundles in private storage.

Create a manifest with a lowercase `catalogueKey`, a `formats` object mapping each format name to its set ID array (or null to retain the provider defaults), and a `scenarios` array. Include one complete Workshop scenario per format, with the matching formatName, seed, two players, class IDs, current and maximum HP and mana, handCardIds and deckCardIds. Test at least one distinctive card from each library. Use a saved revision when playing.

```sh
./gradlew :spellsource-server:exportCatalogue \
  -PcatalogueProvider="$PROVIDER_JAR" -PcatalogueSpec="$SPEC" -PcatalogueOutput="$BUNDLE"
```

This creates a complete immutable base including shared rule definitions. Format membership limits the initial hand and deck. Scenario tests may deliberately use small decks and preplaced tokens. They do not certify tournament deck legality.

## Deploy

When custom Java components are required, build the mechanics-only classifier using `:spellsource-cards-private:mechanicsJar` in the trusted build environment. Check that it contains classes and descriptors only. Mount the reviewed JAR read-only under `/opt/spellsource-components/` through private GitOps. Optional callbacks are registered under `META-INF/services/optional-game-logic` and invoked only on optional games. All named packs in a deployment share these hooks. Keep them compatible with every active version.

After migration V53, set the administrative libpq connection via PGSERVICE and run `tools/install-catalogue.sh "$BUNDLE"`. Identical payloads reuse the release. Reinstall a known-good bundle to roll back. The command also accepts `--sql` to stream directly to a trusted `psql -X -v ON_ERROR_STOP=1` process. Never log that stream.

Verify the authenticated `authoringCatalogueCards` query using the selected key, format, query and limit. Verify a fresh match and a pinned replay, plus an ordinary search without the selection. The query returns a bounded list of card summaries, not provider source. An unknown key or format fails closed.
