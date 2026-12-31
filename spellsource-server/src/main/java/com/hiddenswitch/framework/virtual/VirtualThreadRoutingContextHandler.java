package com.hiddenswitch.framework.virtual;

import com.hiddenswitch.diagnostics.Tracing;
import io.vertx.core.Handler;
import io.vertx.ext.auth.User;
import io.vertx.ext.web.RoutingContext;

public class VirtualThreadRoutingContextHandler {
	private static final ThreadLocal<RoutingContext> context = new ThreadLocal<>();
	private static final ThreadLocal<User> userOverride = new ThreadLocal<>();
	private static final java.util.regex.Pattern GRAPHQL_OP_PATTERN =
			java.util.regex.Pattern.compile("^\\s*(?:mutation|query|subscription)\\s+([A-Za-z0-9_]+)");

	public static Handler<RoutingContext> create(Handler<RoutingContext> toDecorate) {
		return ctx -> {
			if (!Thread.currentThread().isVirtual()) {
				throw new IllegalStateException();
			}
			userOverride.remove();
			context.set(ctx);
			if (ctx == null) {
				try {
					toDecorate.handle(null);
				} finally {
					context.remove();
				}
				return;
			}
			var parent = Tracing.extractFromHeaders(ctx.request().headers());
			var operationName = extractOperationName(ctx);
			var span = Tracing.tracing().buildSpan(operationName).asChildOf(parent).start();
			ctx.addEndHandler(v -> {
				if (context.get() == ctx) {
					context.remove();
				}
				userOverride.remove();
				span.finish();
			});
			try (var ignored = Tracing.tracing().activateSpan(span)) {
				toDecorate.handle(ctx);
			}
		};
	}

	private static String extractOperationName(RoutingContext ctx) {
		var bodyJson = ctx.body().asJsonObject();
		if (bodyJson != null) {
			var opName = bodyJson.getString("operationName");
			if (opName != null && !opName.isBlank()) {
				return "GraphQL/" + opName;
			}
			var matcher = GRAPHQL_OP_PATTERN.matcher(java.util.Objects.requireNonNullElse(bodyJson.getString("query"), ""));
			if (matcher.find()) {
				return "GraphQL/" + matcher.group(1);
			}
		}
		return "GraphQL/request";
	}

	public static RoutingContext current() {
		return context.get();
	}

	/**
	 * Set an authenticated user for contexts where there is no RoutingContext
	 * (e.g. WebSocket subscription handlers). Cleared with {@link #clearUser()}.
	 */
	public static void setUser(User user) {
		userOverride.set(user);
	}

	public static void clearUser() {
		userOverride.remove();
	}

	public static void clearContext() {
		context.remove();
	}

	/**
	 * Returns the authenticated user, checking the user override first (for WebSocket
	 * contexts) then falling back to the routing context user.
	 */
	public static User user() {
		var override = userOverride.get();
		if (override != null) {
			return override;
		}
		var ctx = context.get();
		return ctx != null ? ctx.user() : null;
	}
}
