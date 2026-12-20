package com.hiddenswitch.framework.tests;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.impl.ModelConversions;
import com.hiddenswitch.framework.rpc.Hiddenswitch;
import com.hiddenswitch.protos.Serialization;
import io.vertx.core.Vertx;
import io.vertx.core.VertxOptions;
import io.vertx.core.json.jackson.DatabindCodec;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Disabled;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import uk.org.webcompere.systemstubs.environment.EnvironmentVariables;
import uk.org.webcompere.systemstubs.jupiter.SystemStubsExtension;

import java.util.Map;

import static com.hiddenswitch.protos.Serialization.configureSerialization;
import static org.junit.jupiter.api.Assertions.*;

@ExtendWith(SystemStubsExtension.class)
public class ConfigurationTests {

	@Test
	@Disabled("OpenTracingOptions removed in Vert.x 5")
	public void testCreatesTracer() {
		var vertxOptions = new VertxOptions(Environment.vertxOptions());
		var vertx = Vertx.vertx(vertxOptions);
	}

	@Test
	public void testConfigurationLoadsFromEnvironment(EnvironmentVariables variables) {
		configureSerialization();
		variables.set("FAILS_XXX_YYY", "fails");
		var configuration = Hiddenswitch.ServerConfiguration.newBuilder()
				.setApplication(Hiddenswitch.ServerConfiguration.ApplicationConfiguration.newBuilder().setUseBroadcaster(false).build())
				.build();
		var map = ModelConversions.fromStringMap(configuration, "fails", "_", System.getenv());
		// nothing should happen, should just not be red
		variables.set("spellsource_application_useBroadcaster", "true");
		variables.set("spellsource_redis_hostPortUser_port", "10000");
		var result = ModelConversions.fromStringMap(configuration, "spellsource", "_", System.getenv());
		assertTrue(result.getApplication().getUseBroadcaster());
		assertEquals(10000, result.getRedis().getHostPortUser().getPort());
		assertFalse(result.hasGrpcConfiguration());
	}

	@Test
	public void testDecodesToProtobuf() throws JsonProcessingException {
		Serialization.configureSerialization();
		var yaml = "pg:\n" +
				"  host: \"postgres-postgresql-ha-pgpool.default.svc.cluster.local\"\n" +
				"  user: \"spellsource\"\n" +
				"  password: \"password\"\n" +
				"keycloak:\n" +
				"  # keycloak port is 8080 by default on bitnami images, and we override it to 9090\n" +
				"  authUrl: \"http://keycloak.default.svc.cluster.local:9090/auth/admin\"\n" +
				"  adminUsername: \"admin\"\n" +
				"  adminPassword: \"password\"\n" +
				"redis:\n" +
				"  uri: \"redis://redis-master.default.svc.cluster.local:6379\"";

		var json = DatabindCodec.mapper().writeValueAsString(Environment.defaultConfiguration());
		var configMap = Serialization.yamlMapper().readValue(yaml, Map.class);
		var config1 = Serialization.yamlMapper().readValue(yaml, Hiddenswitch.ServerConfiguration.class);
		var config2 = DatabindCodec.mapper().convertValue(configMap, Hiddenswitch.ServerConfiguration.class);
		Assertions.assertEquals("http://keycloak.default.svc.cluster.local:9090/auth/admin", ((Map) configMap.get("keycloak")).get("authUrl"));
		for (var config : new Hiddenswitch.ServerConfiguration[]{config1, config2}) {
			Assertions.assertEquals("http://keycloak.default.svc.cluster.local:9090/auth/admin", config.getKeycloak().getAuthUrl());
		}
	}

	@Test
	public void testCanonicalSubconfigurationsYamlAndDefaults() throws JsonProcessingException {
		Serialization.configureSerialization();
		var defaults = Environment.defaultConfiguration();
		assertEquals("us-east-1", defaults.getArtStorage().getRegion());
		assertEquals("", defaults.getArtStorage().getBucket());
		assertEquals("http://127.0.0.1:8188", defaults.getComfy().getUrl());
		assertEquals("", defaults.getComfy().getServiceTokenFile());
		assertEquals("spellsource-server", defaults.getTelemetry().getServiceName());
		assertEquals("", defaults.getTelemetry().getOtlpEndpoint());

		var yaml = """
				artStorage:
				  endpointUrl: "http://seaweedfs:8333/"
				  bucket: "spellsource-art-prod"
				  region: "us-west-2"
				  accessKeyId: "ak-test"
				  secretAccessKey: "sk-test"
				  localCacheDir: "/tmp/spellsource-art-cache"
				comfy:
				  url: "http://art-comfy-frontend:8188"
				  serviceTokenFile: "/var/run/secrets/comfy/token"
				steam:
				  webApiKey: "steam-secret-key"
				telemetry:
				  otlpEndpoint: "http://otel-collector:4318"
				  serviceName: "spellsource-server-canary"
				""";

		var parsed = Serialization.yamlMapper().readValue(yaml, Hiddenswitch.ServerConfiguration.class);
		assertEquals("http://seaweedfs:8333/", parsed.getArtStorage().getEndpointUrl());
		assertEquals("spellsource-art-prod", parsed.getArtStorage().getBucket());
		assertEquals("us-west-2", parsed.getArtStorage().getRegion());
		assertEquals("ak-test", parsed.getArtStorage().getAccessKeyId());
		assertEquals("sk-test", parsed.getArtStorage().getSecretAccessKey());
		assertEquals("/tmp/spellsource-art-cache", parsed.getArtStorage().getLocalCacheDir());
		assertEquals("http://art-comfy-frontend:8188", parsed.getComfy().getUrl());
		assertEquals("/var/run/secrets/comfy/token", parsed.getComfy().getServiceTokenFile());
		assertEquals("steam-secret-key", parsed.getSteam().getWebApiKey());
		assertEquals("http://otel-collector:4318", parsed.getTelemetry().getOtlpEndpoint());
		assertEquals("spellsource-server-canary", parsed.getTelemetry().getServiceName());
	}
}
