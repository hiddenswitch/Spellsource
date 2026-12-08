package com.hiddenswitch.framework;

import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.internal.VertxInternal;
import org.junit.jupiter.api.Test;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;

class KeycloakConcurrencyTests {
	@Test
	void adminTokenContentionLeavesTheRequestContextAvailable() throws Exception {
		var vertx = Vertx.vertx();
		var ctx = ((VertxInternal) vertx).createVirtualThreadContext();
		var releaseRefresh = new CountDownLatch(1);
		var entered = new CountDownLatch(1);
		var tokenManager = new Object();
		var done = new CompletableFuture<Void>();
		var heartbeat = new CompletableFuture<Void>();
		try {
			ctx.runOnContext(ignored -> {
				var refresh = Accounts.executeKeycloak(() -> {
					synchronized (tokenManager) {
						entered.countDown();
						assertTrue(releaseRefresh.await(10, TimeUnit.SECONDS));
						return 1;
					}
				});
				var concurrent = Accounts.executeKeycloak(() -> {
					synchronized (tokenManager) { return 2; }
				});
				Future.all(refresh, concurrent).onComplete(result -> {
					if (result.failed()) done.completeExceptionally(result.cause());
					else if (Vertx.currentContext() != ctx) done.completeExceptionally(new AssertionError("Wrong request context"));
					else done.complete(null);
				});
			});
			assertTrue(entered.await(5, TimeUnit.SECONDS));
			ctx.runOnContext(ignored -> heartbeat.complete(null));
			heartbeat.get(3, TimeUnit.SECONDS);
			releaseRefresh.countDown();
			done.get(5, TimeUnit.SECONDS);
		} finally {
			releaseRefresh.countDown();
			vertx.close().toCompletionStage().toCompletableFuture().get(10, TimeUnit.SECONDS);
		}
	}
}
