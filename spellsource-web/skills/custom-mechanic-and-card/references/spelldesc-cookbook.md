# Composing effects

Use the JSON under `/opt/spellsource-examples/custom-mechanic-and-card/references/` with `run_workspace_python`. Load one example, change the fields for this card and print just the changed part. The links also work on earlier workers.

- [Cinderplate Sentinel](minion_cinderplate_sentinel.json) is a complete minion for the [paired test](rungym-assertions.groovy). Its Opener wraps a targeted damage spell in `battlecry`. Its Aftermath uses the armor spell directly in `deathrattle`. Keep the keyword attributes in sync.
- [Draw and gain Armor](draw-and-armor.json) shows how `MetaSpell` orders two effects and `EitherOrSpell` selects a branch using `ManaMaxedCondition`.
- [Discover a spell](discover.json) uses a `CardFilter`, grants the choice via `ReceiveCardSpell` and excludes the source to prevent recursion.
