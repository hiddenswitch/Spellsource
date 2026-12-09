import net.demilich.metastone.tests.util.TestBase
import net.demilich.metastone.game.entities.minions.Minion
import org.testng.Assert
import org.testng.annotations.Test

class CustomCardMechanicTest extends TestBase {
  @Test
  void testSelfDamageTriggerScoping() {
    runGym { context, player, opponent ->
      Minion sentinel = playMinionCard(context, player, "minion_cinderplate_sentinel")
      Minion bystander = playMinionCard(context, player, "minion_bloodfen_raptor")

      int baseArmor = player.hero.armor
      destroy(context, sentinel)
      Assert.assertEquals(player.hero.armor, baseArmor + 4, "Aftermath should grant +4 Armor")
      Assert.assertFalse(bystander.isDestroyed(), "Bystander minion should remain unaffected")
    }
  }
}
