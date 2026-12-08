import { java } from "./java";

/**
 * @deprecated Legacy in-process JVM gameplay test bridge has been retired for multi-tenant safety.
 * Authoring validation and JUnit/Groovy `TestBase.runGym` execution now run inside isolated
 * per-project Kubernetes sandboxes via `KubernetesAuthoringSandboxClient`
 * (`src/server/authoring/k8s-sandbox-client.ts`).
 */
export default class SpellsourceTesting {
  static runGym(heroclass1: string | null = null, heroclass2: string | null = null) {
    const TestMain = java.import("com.hiddenswitch.spellsource.gameplaytest.TestMain");
    return TestMain.runGym(heroclass1, heroclass2);
  }

  static addCard(json: string) {
    const TestMain = java.import("com.hiddenswitch.spellsource.gameplaytest.TestMain");
    return TestMain.addCard(json);
  }

  static spell(json: string, context: unknown, source: unknown = null, target: unknown = null) {
    const TestMain = java.import("com.hiddenswitch.spellsource.gameplaytest.TestMain");
    TestMain.spellEffect(json, context, source, target);
  }

  static condition(json: string, context: unknown, source: unknown = null, target: unknown = null) {
    const TestMain = java.import("com.hiddenswitch.spellsource.gameplaytest.TestMain");
    return TestMain.evalCondition(json, context, source, target);
  }

  static value(json: string, context: unknown, source: unknown = null, target: unknown = null) {
    const TestMain = java.import("com.hiddenswitch.spellsource.gameplaytest.TestMain");
    return TestMain.evalValue(json, context, source, target);
  }

  static target(
    entityReference: string | number,
    context: unknown,
    player: unknown = null,
    source: unknown = null
  ) {
    const TestMain = java.import("com.hiddenswitch.spellsource.gameplaytest.TestMain");
    let resolvedPlayer = player;
    if (resolvedPlayer) {
      resolvedPlayer = TestMain.player(resolvedPlayer, context);
    }
    return TestMain.singleEntity(entityReference.toString(), context, resolvedPlayer, source);
  }

  static playCard(
    context: unknown,
    player: unknown,
    card: string | number,
    target: string | number | null = null
  ) {
    const TestMain = java.import("com.hiddenswitch.spellsource.gameplaytest.TestMain");
    let resolvedPlayer = player;
    if (resolvedPlayer) {
      resolvedPlayer = TestMain.player(resolvedPlayer, context);
    }
    if (typeof card === "number") {
      const resolvedCard = TestMain.singleEntity(
        card.toString(),
        context,
        resolvedPlayer,
        resolvedPlayer
      );
      if (!target) {
        TestMain.cardRef(context, resolvedPlayer, resolvedCard);
      } else {
        const resolvedTarget = TestMain.singleEntity(
          target.toString(),
          context,
          resolvedPlayer,
          resolvedPlayer
        );
        TestMain.cardRefTarget(context, resolvedPlayer, resolvedCard, resolvedTarget);
      }
    } else {
      if (!target) {
        TestMain.card(context, resolvedPlayer, card);
      } else {
        const resolvedTarget = TestMain.singleEntity(
          target.toString(),
          context,
          resolvedPlayer,
          resolvedPlayer
        );
        TestMain.cardTarget(context, resolvedPlayer, card, resolvedTarget);
      }
    }
  }

  static playMinion(
    context: unknown,
    player: unknown,
    card: string | number,
    target: string | number | null = null
  ) {
    const TestMain = java.import("com.hiddenswitch.spellsource.gameplaytest.TestMain");
    let resolvedPlayer = player;
    if (resolvedPlayer) {
      resolvedPlayer = TestMain.player(resolvedPlayer, context);
    }
    if (typeof card === "number") {
      const resolvedCard = TestMain.singleEntity(
        card.toString(),
        context,
        resolvedPlayer,
        resolvedPlayer
      );
      if (!target) {
        return TestMain.minionCardRef(context, resolvedPlayer, resolvedCard);
      } else {
        const resolvedTarget = TestMain.singleEntity(
          target.toString(),
          context,
          resolvedPlayer,
          resolvedPlayer
        );
        return TestMain.minionCardRefTarget(context, resolvedPlayer, resolvedCard, resolvedTarget);
      }
    } else {
      if (!target) {
        return TestMain.minionCard(context, resolvedPlayer, card);
      } else {
        const resolvedTarget = TestMain.singleEntity(
          target.toString(),
          context,
          resolvedPlayer,
          resolvedPlayer
        );
        return TestMain.minionCardTarget(context, resolvedPlayer, card, resolvedTarget);
      }
    }
  }

  static receiveCard(context: unknown, player: unknown, cardid: string) {
    const TestMain = java.import("com.hiddenswitch.spellsource.gameplaytest.TestMain");
    let resolvedPlayer = player;
    if (resolvedPlayer) {
      resolvedPlayer = TestMain.player(resolvedPlayer, context);
    }
    return TestMain.receive(context, resolvedPlayer, cardid);
  }
}
