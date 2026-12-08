package com.hiddenswitch.framework.impl;

import io.vertx.core.Future;
import io.vertx.core.Promise;
import io.vertx.core.Vertx;
import io.vertx.core.eventbus.MessageProducer;
import io.vertx.core.eventbus.ReplyException;
import io.vertx.core.eventbus.ReplyFailure;
import io.vertx.junit5.VertxExtension;
import io.vertx.junit5.VertxTestContext;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;

import static org.mockito.Mockito.*;

@ExtendWith(VertxExtension.class)
class RetryMessageProducerTests {
	@Test
	@SuppressWarnings("unchecked")
	void aSuccessfulRetryAdvancesOnlyOneQueuedWrite(Vertx vertx, VertxTestContext test) {
		vertx.runOnContext(ignored -> {
			MessageProducer<String> transport = mock(MessageProducer.class);
			var secondDelivery = Promise.<Void>promise();
			when(transport.write("first")).thenReturn(
					Future.failedFuture(new ReplyException(ReplyFailure.NO_HANDLERS, -1, "handler registering")),
					Future.succeededFuture());
			when(transport.write("second")).thenReturn(secondDelivery.future());
			when(transport.write("third")).thenReturn(Future.succeededFuture());
			when(transport.close()).thenReturn(Future.succeededFuture());
			var producer = new RetryMessageProducer<>(transport, 1, 1);
			var first = producer.write("first");
			var second = producer.write("second");
			var third = producer.write("third");
			first.onSuccess(v -> vertx.runOnContext(next -> test.verify(() -> {
				verify(transport).write("second");
				verify(transport, never()).write("third");
				secondDelivery.complete();
			})));
			Future.all(first, second, third).eventually(producer::close).onComplete(test.succeedingThenComplete());
		});
	}
}
