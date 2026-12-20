import { java } from "./java";

type TestMainBridge = Record<string, (...args: unknown[]) => unknown>;

function loadTestMain(): TestMainBridge {
  return java.import("com.hiddenswitch.spellsource.gameplaytest.TestMain") as TestMainBridge;
}

function resolvePlayerEntity(
  testMain: TestMainBridge,
  player: unknown,
  context: unknown
): unknown {
  return player ? testMain.player(player, context) : player;
}

function invokePlay(
  kind: "card" | "minionCard",
  context: unknown,
  player: unknown,
  card: string | number,
  target: string | number | null
): unknown {
  const testMain = loadTestMain();
  const resolvedPlayer = resolvePlayerEntity(testMain, player, context);
  const resolvedTarget = target
    ? testMain.singleEntity(target.toString(), context, resolvedPlayer, resolvedPlayer)
    : null;

  if (typeof card === "number") {
    const resolvedCard = testMain.singleEntity(
      card.toString(),
      context,
      resolvedPlayer,
      resolvedPlayer
    );
    return resolvedTarget
      ? testMain[`${kind}RefTarget`](context, resolvedPlayer, resolvedCard, resolvedTarget)
      : testMain[`${kind}Ref`](context, resolvedPlayer, resolvedCard);
  }

  return resolvedTarget
    ? testMain[`${kind}Target`](context, resolvedPlayer, card, resolvedTarget)
    : testMain[kind](context, resolvedPlayer, card);
}

/**
 * @deprecated Legacy in-process JVM gameplay test bridge has been retired for multi-tenant safety.
 * Authoring validation and JUnit/Groovy `TestBase.runGym` execution now run inside isolated
 * per-project Kubernetes sandboxes via `KubernetesAuthoringSandboxClient`
 * (`src/server/authoring/k8s-sandbox-client.ts`).
 */
export default class SpellsourceTesting {
  static runGym(heroclass1: string | null = null, heroclass2: string | null = null) {
    return loadTestMain().runGym(heroclass1, heroclass2);
  }

  static addCard(json: string) {
    return loadTestMain().addCard(json);
  }

  static spell(json: string, context: unknown, source: unknown = null, target: unknown = null) {
    loadTestMain().spellEffect(json, context, source, target);
  }

  static condition(json: string, context: unknown, source: unknown = null, target: unknown = null) {
    return loadTestMain().evalCondition(json, context, source, target);
  }

  static value(json: string, context: unknown, source: unknown = null, target: unknown = null) {
    return loadTestMain().evalValue(json, context, source, target);
  }

  static target(
    entityReference: string | number,
    context: unknown,
    player: unknown = null,
    source: unknown = null
  ) {
    const testMain = loadTestMain();
    const resolvedPlayer = resolvePlayerEntity(testMain, player, context);
    return testMain.singleEntity(entityReference.toString(), context, resolvedPlayer, source);
  }

  static playCard(
    context: unknown,
    player: unknown,
    card: string | number,
    target: string | number | null = null
  ) {
    invokePlay("card", context, player, card, target);
  }

  static playMinion(
    context: unknown,
    player: unknown,
    card: string | number,
    target: string | number | null = null
  ) {
    return invokePlay("minionCard", context, player, card, target);
  }

  static receiveCard(context: unknown, player: unknown, cardid: string) {
    const testMain = loadTestMain();
    const resolvedPlayer = resolvePlayerEntity(testMain, player, context);
    return testMain.receive(context, resolvedPlayer, cardid);
  }
}
