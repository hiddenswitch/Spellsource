// Use minion_cinderplate_sentinel from the custom-mechanic-and-card cookbook or adapt the fixture to the requested card.
// Option A: Groovy SandboxGroovyTestScript (language: "GROOVY")
// Runs directly inside SandboxGroovyTestScript with all TestBase helpers bound.
runGym { context, player, opponent ->
  def target = playMinionCard(context, opponent, 2, 4)
  def bystander = playMinionCard(context, opponent, 1, 3)
  def sentinel = playMinionCard(context, player, 'minion_cinderplate_sentinel', target)
  assert target.hp == 2 : "Expected the Opener to leave 2 Health, got ${target.hp}"
  assert bystander.hp == 3 : "Opener hit a bystander"

  int baseArmor = player.hero.armor
  destroy(context, sentinel)
  assert player.hero.armor == baseArmor + 4 : "Expected 4 Armor from Aftermath, got ${player.hero.armor - baseArmor}"
  assert !bystander.isDestroyed() : "Aftermath destroyed a bystander"
}

/*
// Option B: Java JUnit 5 Jupiter TestBase (language: "JAVA")
package com.example.draft;

import net.demilich.metastone.game.entities.minions.Minion;
import net.demilich.metastone.tests.util.TestBase;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

public class CustomCardMechanicJavaTest extends TestBase {
  @Test
  public void testAftermathArmorAndScoping() {
    runGym((context, player, opponent) -> {
      Minion target = playMinionCard(context, opponent, 2, 4);
      Minion bystander = playMinionCard(context, opponent, 1, 3);
      Minion sentinel = playMinionCard(context, player, "minion_cinderplate_sentinel", target);
      assertEquals(2, target.getHp(), "Opener must deal 2 damage");
      assertEquals(3, bystander.getHp(), "Opener hit a bystander");
      int baseArmor = player.getHero().getArmor();
      destroy(context, sentinel);
      assertEquals(baseArmor + 4, player.getHero().getArmor(), "Aftermath must grant 4 Armor");
      assertFalse(bystander.isDestroyed(), "Aftermath destroyed a bystander");
    });
  }
}
*/
