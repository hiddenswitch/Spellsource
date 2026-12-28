package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.Games;
import com.hiddenswitch.framework.graphql.*;
import com.hiddenswitch.spellsource.rpc.Spellsource;
import io.vertx.core.Vertx;
import io.vertx.core.Future;
import io.vertx.core.eventbus.DeliveryOptions;
import io.vertx.core.eventbus.MessageConsumer;
import io.vertx.core.eventbus.ReplyException;
import io.vertx.core.eventbus.ReplyFailure;
import org.reactivestreams.Publisher;
import org.reactivestreams.Subscriber;
import org.reactivestreams.Subscription;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.Collectors;

/**
 * Bridges the game event bus to GraphQL subscriptions and mutations.
 * <p>
 * The game engine communicates via the Vert.x event bus:
 * <ul>
 *   <li>{@code games:reader:{userId}} — client→server messages</li>
 *   <li>{@code games:writer:{userId}} — server→client messages</li>
 * </ul>
 * <p>
 * This bridge converts proto messages to GraphQL types and provides a
 * {@link Publisher} for the {@code gameMessages} subscription.
 */
public final class GraphQLGameBridge {
	private static final Logger LOGGER = LoggerFactory.getLogger(GraphQLGameBridge.class);
	private static final String SUBSCRIBER_READY_ADDRESS_PREFIX = "games:graphql-subscriber:";
	private static final long SUBSCRIBER_READY_TIMEOUT_MILLIS = Games.getDefaultConnectionTime();
	private static final long SUBSCRIBER_READY_RETRY_MILLIS = 50L;

	private GraphQLGameBridge() {
	}

	private static String subscriberAddress(String userId, String connectionId) {
		if (connectionId != null && !connectionId.matches("[a-zA-Z0-9-]{1,64}")) {
			throw new IllegalArgumentException("Invalid connection ID");
		}
		return SUBSCRIBER_READY_ADDRESS_PREFIX + userId + (connectionId == null ? "" : ":" + connectionId);
	}

	/**
	 * Creates a reactive streams Publisher that emits ServerGameMessage for the given user.
	 * Subscribes to the event bus address {@code games:writer:{userId}}.
	 */
	public static Publisher<ServerGameMessage> gameMessagesPublisher(String userId, String connectionId) {
		return new GameMessagePublisher(userId, connectionId);
	}

	/**
	 * Sends a ClientToServerMessage to the game engine via the event bus.
	 */
	public static Future<Void> sendClientMessage(String userId, Spellsource.ClientToServerMessage message) {
		var eventBus = Vertx.currentContext().owner().eventBus();
		var publisher = eventBus.<Spellsource.ClientToServerMessage>publisher(Games.getMessagesFromClientAddress(userId));
		var retryPublisher = new RetryMessageProducer<>(publisher, 10, 1000,
				body -> body.getMessageType() == Spellsource.MessageTypeMessage.MessageType.FIRST_MESSAGE);
		return retryPublisher.write(message).eventually(retryPublisher::close);
	}

	/**
	 * Waits until the authenticated user's {@code gameMessages} subscription has installed
	 * its event-bus consumer. This closes the race where {@code connectToGame} could send
	 * FIRST_MESSAGE and cause the game to emit its initial state before GraphQL had anywhere
	 * to deliver that state.
	 */
	public static Future<Void> awaitGameMessagesSubscriber(String userId, String connectionId) {
		var vertx = Vertx.currentContext().owner();
		return awaitGameMessagesSubscriber(vertx, subscriberAddress(userId, connectionId), System.currentTimeMillis() + SUBSCRIBER_READY_TIMEOUT_MILLIS);
	}

	private static Future<Void> awaitGameMessagesSubscriber(Vertx vertx, String address, long deadline) {
		Future<Void> readinessRequest = vertx.eventBus()
				.<String>request(address, "",
						new DeliveryOptions().setSendTimeout(SUBSCRIBER_READY_RETRY_MILLIS))
				.mapEmpty();
		return readinessRequest.recover(cause -> {
					if (System.currentTimeMillis() < deadline) {
						return Future.<Void>future(promise ->
								vertx.setTimer(SUBSCRIBER_READY_RETRY_MILLIS, ignored ->
										awaitGameMessagesSubscriber(vertx, address, deadline).onComplete(promise)));
					}
					return Future.failedFuture(new IllegalStateException(
							"gameMessages subscription was not ready", cause));
				});
	}

	/**
	 * Converts a proto ServerToClientMessage to the GraphQL ServerGameMessage type.
	 */
	public static ServerGameMessage toGraphQL(Spellsource.ServerToClientMessage proto) {
		var builder = new ServerGameMessage.Builder()
				.setMessageType(MessageType.valueOf(proto.getMessageType().name()))
				.setId(proto.getId().isEmpty() ? null : proto.getId())
				.setLocalPlayerId(proto.getLocalPlayerId())
				.setIsReplayMessage(proto.getIsReplayMessage());

		if (proto.hasGameState()) {
			builder.setGameState(toGraphQLGameState(proto.getGameState()));
		}

		if (proto.hasActions()) {
			builder.setActions(toGraphQLActions(proto.getActions()));
		}

		if (proto.getStartingCardsCount() > 0) {
			builder.setStartingCards(proto.getStartingCardsList().stream()
					.map(GraphQLGameBridge::protoToGraphqlEntity)
					.collect(Collectors.toList()));
		}

		if (proto.hasEvent()) {
			builder.setEvent(toGraphQLEvent(proto.getEvent()));
		}

		if (proto.hasGameOver()) {
			builder.setGameOver(new GameOver.Builder()
					.setLocalPlayerWon(proto.getGameOver().getLocalPlayerWon())
					.setWinningPlayerId(proto.getGameOver().hasWinningPlayerId() ? proto.getGameOver().getWinningPlayerId() : null)
					.build());
		}

		if (proto.hasEmote()) {
			builder.setEmote(new Emote.Builder()
					.setEntityId(proto.getEmote().getEntityId())
					.setMessage(EmoteType.valueOf(proto.getEmote().getMessage().name()))
					.build());
		}

		if (proto.hasTimers()) {
			builder.setTimers(new Timers.Builder()
					.setMillisRemaining(proto.getTimers().getMillisRemaining())
					.build());
		}

		if (proto.hasChanges() && proto.getChanges().getIdsCount() > 0) {
			builder.setChangedEntityIds(proto.getChanges().getIdsList());
		}

		return builder.build();
	}

	private static GameState toGraphQLGameState(Spellsource.GameState proto) {
		return new GameState.Builder()
				.setEntities(proto.getEntitiesList().stream()
						.map(GraphQLGameBridge::protoToGraphqlEntity)
						.collect(Collectors.toList()))
				.setIsLocalPlayerTurn(proto.getIsLocalPlayerTurn())
				.setTurnNumber(proto.getTurnNumber())
				.setTurnState(proto.getTurnState())
				.setTimestamp(proto.getTimestamp())
				.setPowerHistory(proto.getPowerHistoryList().stream()
						.map(GraphQLGameBridge::toGraphQLEvent)
						.collect(Collectors.toList()))
				.setHasPowerHistory(proto.getHasPowerHistory())
				.setSkinOverridesJson(proto.getSkinOverridesJson().isEmpty() ? null : proto.getSkinOverridesJson())
				.build();
	}

	private static GameActions toGraphQLActions(Spellsource.GameActions proto) {
		return new GameActions.Builder()
				.setAll(proto.getAllList().stream()
						.map(GraphQLGameBridge::toGraphQLSpellAction)
						.collect(Collectors.toList()))
				.setCompatibility(proto.getCompatibilityList())
				.build();
	}

	private static SpellAction toGraphQLSpellAction(Spellsource.SpellAction proto) {
		return new SpellAction.Builder()
				.setAction(proto.getAction())
				.setActionType(ActionType.valueOf(proto.getActionType().name()))
				.setSourceId(proto.getSourceId())
				.setDescription(proto.getDescription())
				.setChoices(proto.getChoicesList().stream()
						.map(GraphQLGameBridge::toGraphQLSpellAction)
						.collect(Collectors.toList()))
				.setEntity(proto.hasEntity() ? protoToGraphqlEntity(proto.getEntity()) : null)
				.setTargetKeyToActions(proto.getTargetKeyToActionsList().stream()
						.map(t -> new TargetActionPair.Builder()
								.setAction(t.getAction())
								.setTarget(t.getTarget())
								.setFriendlyBattlefieldIndex(t.getFriendlyBattlefieldIndex())
								.build())
						.collect(Collectors.toList()))
				.build();
	}

	private static GameEvent toGraphQLEvent(Spellsource.GameEvent proto) {
		return new GameEvent.Builder()
				.setEventType(GameEventType.valueOf(proto.getEventType().name()))
				.setId(proto.getId())
				.setDescription(proto.getDescription())
				.setIsPowerHistory(proto.getIsPowerHistory())
				.setIsSourcePlayerLocal(proto.getIsSourcePlayerLocal())
				.setIsTargetPlayerLocal(proto.getIsTargetPlayerLocal())
				.setSource(proto.hasSource() ? protoToGraphqlEntity(proto.getSource()) : null)
				.setTarget(proto.hasTarget() ? protoToGraphqlEntity(proto.getTarget()) : null)
				.setTargets(proto.getTargetsList().stream()
						.map(GraphQLGameBridge::protoToGraphqlEntity)
						.collect(Collectors.toList()))
				.setValue(proto.hasValue() ? proto.getValue() : null)
				.setCardEvent(proto.hasCardEvent() ? new CardEvent.Builder()
						.setCard(proto.getCardEvent().hasCard() ? protoToGraphqlEntity(proto.getCardEvent().getCard()) : null)
						.setShowLocal(proto.getCardEvent().getShowLocal())
						.build() : null)
				.setPerformedGameAction(proto.hasPerformedGameAction() ? new PerformedGameActionEvent.Builder()
						.setActionType(ActionType.valueOf(proto.getPerformedGameAction().getActionType().name()))
						.build() : null)
				.setEntityTouched(proto.getEntityTouched() != 0 ? proto.getEntityTouched() : null)
				.setEntityUntouched(proto.getEntityUntouched() != 0 ? proto.getEntityUntouched() : null)
				.build();
	}

	public static Entity protoToGraphqlEntity(Spellsource.Entity proto) {
		return new Entity.Builder()
				.setId(proto.getId())
				.setName(proto.getName())
				.setDescription(proto.getDescription())
				.setCardId(proto.getCardId())
				.setCardType(CardType.valueOf(proto.getCardType().name()))
				.setEntityType(EntityType.valueOf(proto.getEntityType().name()))
				.setRarity(Rarity.valueOf(proto.getRarity().name()))
				.setLocation(proto.hasLocation() ? new EntityLocation.Builder()
						.setIndex(proto.getLocation().getIndex())
						.setZone(Zone.valueOf(proto.getLocation().getZone().name()))
						.setPlayer(proto.getLocation().getPlayer())
						.build() : null)
				.setArt(proto.hasArt() ? protoToGraphqlArt(proto.getArt()) : null)
				.setOwner(proto.getOwner())
				.setBoardPosition(proto.getBoardPosition())
				.setAttack(proto.hasAttack() ? proto.getAttack() : null)
				.setBaseAttack(proto.hasBaseAttack() ? proto.getBaseAttack() : null)
				.setHp(proto.hasHp() ? proto.getHp() : null)
				.setBaseHp(proto.hasBaseHp() ? proto.getBaseHp() : null)
				.setMaxHp(proto.hasMaxHp() ? proto.getMaxHp() : null)
				.setArmor(proto.hasArmor() ? proto.getArmor() : null)
				.setManaCost(proto.hasManaCost() ? proto.getManaCost() : null)
				.setBaseManaCost(proto.hasBaseManaCost() ? proto.getBaseManaCost() : null)
				.setDurability(proto.hasDurability() ? proto.getDurability() : null)
				.setSpellDamage(proto.hasSpellDamage() ? proto.getSpellDamage() : null)
				.setOverload(proto.hasOverload() ? proto.getOverload() : null)
				.setExtraAttack(proto.hasExtraAttack() ? proto.getExtraAttack() : null)
				.setMana(proto.getMana())
				.setMaxMana(proto.getMaxMana())
				.setLockedMana(proto.getLockedMana())
				.setBattlecry(proto.getBattlecry())
				.setCannotAttack(proto.getCannotAttack())
				.setCharge(proto.getCharge())
				.setChooseOne(proto.getChooseOne())
				.setCollectible(proto.getCollectible())
				.setCombo(proto.getCombo())
				.setConditionMet(proto.getConditionMet())
				.setDeathrattles(proto.getDeathrattles())
				.setDeflect(proto.getDeflect())
				.setDestroyed(proto.getDestroyed())
				.setDiscarded(proto.getDiscarded())
				.setDivineShield(proto.getDivineShield())
				.setEnraged(proto.getEnraged())
				.setFrozen(proto.getFrozen())
				.setGameStarted(proto.getGameStarted())
				.setGold(proto.getGold())
				.setHostsTrigger(proto.getHostsTrigger())
				.setImmune(proto.getImmune())
				.setIsStartingTurn(proto.getIsStartingTurn())
				.setLifesteal(proto.getLifesteal())
				.setPermanent(proto.getPermanent())
				.setPlayable(proto.getPlayable())
				.setPoisonous(proto.getPoisonous())
				.setRoasted(proto.getRoasted())
				.setRush(proto.getRush())
				.setSilenced(proto.getSilenced())
				.setStealth(proto.getStealth())
				.setSummoningSickness(proto.getSummoningSickness())
				.setTaunt(proto.getTaunt())
				.setUncensored(proto.getUncensored())
				.setUnderAura(proto.getUnderAura())
				.setUntargetableBySpells(proto.getUntargetableBySpells())
				.setWindfury(proto.getWindfury())
				.setCharges(proto.hasCharges() ? proto.getCharges() : null)
				.setCountUntilCast(proto.hasCountUntilCast() ? proto.getCountUntilCast() : null)
				.setFires(proto.hasFires() ? proto.getFires() : null)
				.setHost(proto.getHost())
				.setHeroClasses(proto.getHeroClassesList())
				.setCardSet(proto.getCardSet())
				.setCardSets(proto.getCardSetsList())
				.setEnchantmentType(proto.getEnchantmentType())
				.setTribes(proto.getTribesList())
				.setNote(proto.getNote())
				.setTooltips(proto.getTooltipsList().stream()
						.map(t -> new Tooltip.Builder().setText(t.getText()).setKeywords(t.getKeywordsList()).build())
						.collect(Collectors.toList()))
				.build();
	}

	public static Art protoToGraphqlArt(Spellsource.Art proto) {
		if (proto == null) {
			return null;
		}
		return new Art.Builder()
				.setBody(proto.hasBody() ? new ArtFont.Builder()
						.setVertex(proto.getBody().hasVertex() ? protoToGraphqlColor(proto.getBody().getVertex()) : null)
						.build() : null)
				.setHighlight(proto.hasHighlight() ? protoToGraphqlColor(proto.getHighlight()) : null)
				.setLoop(proto.hasLoop() && !proto.getLoop().getNamed().isEmpty()
						? new ArtPrefab.Builder().setNamed(proto.getLoop().getNamed()).build() : null)
				.setMissile(proto.hasMissile() && !proto.getMissile().getNamed().isEmpty()
						? new ArtPrefab.Builder().setNamed(proto.getMissile().getNamed()).build() : null)
				.setOnCast(proto.hasOnCast() && !proto.getOnCast().getNamed().isEmpty()
						? new ArtPrefab.Builder().setNamed(proto.getOnCast().getNamed()).build() : null)
				.setOnHit(proto.hasOnHit() && !proto.getOnHit().getNamed().isEmpty()
						? new ArtPrefab.Builder().setNamed(proto.getOnHit().getNamed()).build() : null)
				.setPrimary(proto.hasPrimary() ? protoToGraphqlColor(proto.getPrimary()) : null)
				.setSecondary(proto.hasSecondary() ? protoToGraphqlColor(proto.getSecondary()) : null)
				.setShadow(proto.hasShadow() ? protoToGraphqlColor(proto.getShadow()) : null)
				.setSpell(proto.hasSpell() && !proto.getSpell().getNamed().isEmpty()
						? new ArtPrefab.Builder().setNamed(proto.getSpell().getNamed()).build() : null)
				.setSprite(proto.hasSprite() ? protoToGraphqlSprite(proto.getSprite()) : null)
				.setSpriteShadow(proto.hasSpriteShadow() ? protoToGraphqlSprite(proto.getSpriteShadow()) : null)
				.setStatusIcon(proto.getStatusIcon().isEmpty() ? null : proto.getStatusIcon())
				.setParticleHierarchyJson(proto.getParticleHierarchyJson().isEmpty() ? null : proto.getParticleHierarchyJson())
				.setCardSprite(proto.hasCardSprite() ? protoToGraphqlSprite(proto.getCardSprite()) : null)
				.setBattlefieldSprite(proto.hasBattlefieldSprite() ? protoToGraphqlSprite(proto.getBattlefieldSprite()) : null)
				.setCardLayoutJson(proto.getCardLayoutJson().isEmpty() ? null : proto.getCardLayoutJson())
				.setStatusVisualJson(proto.getStatusVisualJson().isEmpty() ? null : proto.getStatusVisualJson())
				.setVfxProgramJson(proto.getVfxProgramJson().isEmpty() ? null : proto.getVfxProgramJson())
				.setSkinOverridesJson(proto.getSkinOverridesJson().isEmpty() ? null : proto.getSkinOverridesJson())
				.build();
	}

	private static ArtSprite protoToGraphqlSprite(Spellsource.Sprite sprite) {
		if (sprite == null) {
			return null;
		}
		boolean hasMetadata = sprite.getOverrideFlip() || sprite.getFlipX() || sprite.getFlipY()
				|| sprite.getPivot() != Spellsource.Sprite.SpritePivot.BOTTOM;
		if (sprite.getNamed().isEmpty() && !hasMetadata) {
			return null;
		}
		return new ArtSprite.Builder()
				.setNamed(sprite.getNamed().isEmpty() ? null : sprite.getNamed())
				.setPivot(sprite.getPivot().name())
				.setFlipX(sprite.getFlipX())
				.setFlipY(sprite.getFlipY())
				.setOverrideFlip(sprite.getOverrideFlip())
				.build();
	}

	public static ArtColor protoToGraphqlColor(Spellsource.Color proto) {
		return new ArtColor.Builder()
				.setR(proto.getR())
				.setG(proto.getG())
				.setB(proto.getB())
				.setA(proto.getA())
				.build();
	}

	public static CardRecord protoToGraphqlCardRecord(Spellsource.CardRecord cr) {
		return new CardRecord.Builder()
				.setId(cr.getId())
				.setCardId(cr.getEntity().getCardId())
				.setUserId(cr.getUserId())
				.setCount(cr.getCount())
				.setCollectionIds(cr.getCollectionIdsList())
				.setEntity(protoToGraphqlEntity(cr.getEntity()))
				.build();
	}

	public static InventoryCollection protoToGraphqlCollection(Spellsource.InventoryCollection coll) {
		return new InventoryCollection.Builder()
				.setId(coll.getId())
				.setName(coll.getName())
				.setHeroClass(coll.getHeroClass())
				.setFormat(coll.getFormat())
				.setDeckType(DeckType.valueOf(coll.getDeckType().name()))
				.setCollectionType(CollectionType.valueOf(coll.getType().name()))
				.setUserId(coll.getUserId())
				.setIsStandardDeck(coll.getIsStandardDeck())
				.setInventory(coll.getInventoryList().stream()
						.map(GraphQLGameBridge::protoToGraphqlCardRecord)
						.collect(Collectors.toList()))
				.setPlayerEntityAttributes(coll.getPlayerEntityAttributesList().stream()
						.map(a -> new AttributeValueTuple.Builder()
								.setAttribute(PlayerEntityAttribute.valueOf(a.getAttribute().name()))
								.setStringValue(a.getStringValue())
								.build())
						.collect(Collectors.toList()))
				.setValidationReport(coll.hasValidationReport()
						? new ValidationReport.Builder()
								.setValid(coll.getValidationReport().getValid())
								.setErrors(coll.getValidationReport().getErrorsList())
								.build()
						: null)
				.build();
	}

	public static DecksGetResponse protoToGraphqlDeck(Spellsource.DecksGetResponse proto) {
		return new DecksGetResponse.Builder()
				.setCollection(protoToGraphqlCollection(proto.getCollection()))
				.setInventoryIdsSize(proto.getInventoryIdsSize())
				.build();
	}

	/**
	 * A reactive streams Publisher that bridges the Vert.x event bus consumer
	 * to the graphql-java subscription mechanism.
	 */
	private static class GameMessagePublisher implements Publisher<ServerGameMessage> {
		private final String userId;
		private final String connectionId;

		GameMessagePublisher(String userId, String connectionId) {
			this.userId = userId;
			this.connectionId = connectionId;
		}

		@Override
		public void subscribe(Subscriber<? super ServerGameMessage> subscriber) {
			var vertx = Vertx.currentContext().owner();
			var eventBus = vertx.eventBus();
			var address = Games.getMessagesFromServerAddress(userId);
			var consumer = eventBus.<Spellsource.ServerToClientMessage>consumer(address);
			var readinessConsumer = eventBus.<String>consumer(subscriberAddress(userId, connectionId));
			readinessConsumer.handler(request -> consumer.completion()
					.onSuccess(ignored -> request.reply("ready")));

			subscriber.onSubscribe(new Subscription() {
				@Override
				public void request(long n) {
				}

				@Override
				public void cancel() {
					consumer.unregister();
					readinessConsumer.unregister();
				}
			});

			consumer.handler(message -> subscriber.onNext(toGraphQL(message.body())));
			consumer.exceptionHandler(subscriber::onError);
		}
	}
}
