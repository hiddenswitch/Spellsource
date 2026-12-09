// Option A: Groovy SandboxGroovyTestScript (language: "GROOVY")
// Runs directly inside SandboxGroovyTestScript with all TestBase helpers bound.
runGym { context, player, opponent ->
  def sentinel = playMinionCard(context, player, 'minion_cinderplate_sentinel')
  def bystander = playMinionCard(context, player, 'minion_bloodfen_raptor')

  int baseArmor = player.hero.armor
  destroy(context, sentinel)
  assert player.hero.armor == baseArmor + 4
  assert !bystander.isDestroyed()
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
      Minion sentinel = playMinionCard(context, player, "minion_cinderplate_sentinel");
      Minion bystander = playMinionCard(context, player, "minion_bloodfen_raptor");
      int baseArmor = player.getHero().getArmor();
      destroy(context, sentinel);
      assertEquals(baseArmor + 4, player.getHero().getArmor());
      assertFalse(bystander.isDestroyed());
    });
  }
}
*/
