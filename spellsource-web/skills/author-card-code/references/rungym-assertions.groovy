// Establish the behavior of two separate casts with the catalogue spell Bang!.
// Substitute the bound spell key and expected results to exercise a new handler.
// A second invocation must resolve its own target even if the first target survives.
runGym { context, player, opponent ->
  def first = playMinionCard(context, opponent, 1, 5)
  def second = playMinionCard(context, opponent, 2, 4)
  def spellKey = 'spell_bang'

  playCard(context, player, spellKey, first)
  assert first.hp == 3 : "First cast missed the chosen unit"
  assert second.hp == 4 : "First cast hit an unrelated unit"

  playCard(context, player, spellKey, second)
  assert first.hp == 3 : "Second cast reused the old target"
  assert second.hp == 2 : "Second cast missed its new target"
}
