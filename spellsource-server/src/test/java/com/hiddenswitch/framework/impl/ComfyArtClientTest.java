package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.Environment;
import com.hiddenswitch.framework.rpc.Hiddenswitch.ServerConfiguration;
import io.vertx.core.json.JsonArray;
import org.junit.jupiter.api.Test;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.net.http.HttpRequest;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ComfyArtClientTest {
	@Test
	void canonicalServerConfigurationDrivesArtStorageComfyAndSteam() throws Exception {
		Path tokenFile = Files.createTempFile("comfy-service-token-", ".txt");
		Files.writeString(tokenFile, "  comfy-bearer-secret-123  \n", StandardCharsets.UTF_8);
		try {
			Environment.setConfiguration(ServerConfiguration.getDefaultInstance());
			assertNull(Environment.resolveS3ArtStorage());
			assertEquals("http://127.0.0.1:8188", ComfyArtClient.baseUri().toString());
			assertEquals("", SteamFriends.webApiKey());

			Environment.setConfiguration(ServerConfiguration.newBuilder()
					.setArtStorage(ServerConfiguration.ArtStorageConfiguration.newBuilder()
							.setEndpointUrl("http://127.0.0.1:9333/")
							.setBucket("custom-art-bucket")
							.setRegion("eu-central-1")
							.setAccessKeyId("ak")
							.setSecretAccessKey("sk")
							.build())
					.setComfy(ServerConfiguration.ComfyConfiguration.newBuilder()
							.setUrl("http://comfy-internal:8188")
							.setServiceTokenFile(tokenFile.toString())
							.build())
					.setSteam(ServerConfiguration.SteamConfiguration.newBuilder()
							.setWebApiKey("steam-key-abc")
							.build())
					.build());

			var s3 = Environment.resolveS3ArtStorage();
			assertNotNull(s3);
			assertEquals("http://127.0.0.1:9333", s3.getConfig().endpointUrl());
			assertEquals("custom-art-bucket", s3.getConfig().bucket());
			assertEquals("eu-central-1", s3.getConfig().region());

			HttpRequest req = ComfyArtClient.request("/api/v1/prompts").GET().build();
			assertEquals("http://comfy-internal:8188/api/v1/prompts", req.uri().toString());
			assertEquals("Bearer comfy-bearer-secret-123", req.headers().firstValue("Authorization").orElse(""));

			assertEquals("steam-key-abc", SteamFriends.webApiKey());
		} finally {
			Environment.setConfiguration(ServerConfiguration.getDefaultInstance());
			Files.deleteIfExists(tokenFile);
		}
	}
	@Test
	void isolatedSpritesGetABackgroundTheFixerCanRemove() {
		var owl = ComfyArtClient.matte("a brass owl", new JsonArray());
		assertEquals("#ff00ff", owl.hex());
		assertTrue(owl.text().contains("flat fuchsia background"));
		assertEquals("#aaff00", ComfyArtClient.matte("a violet crystal", new JsonArray()).hex());
		assertEquals("#aaff00", ComfyArtClient.matte("a crystal", new JsonArray().add("#e040c0")).hex());
	}

	@Test
	void savedArtDoesNotCarryTheWorkflow() throws Exception {
		var plain = new ByteArrayOutputStream();
		ImageIO.write(new BufferedImage(2, 2, BufferedImage.TYPE_INT_ARGB), "png", plain);
		byte[] png = plain.toByteArray(), text = "prompt\0private reference".getBytes(StandardCharsets.ISO_8859_1);
		var tagged = new ByteArrayOutputStream();
		tagged.write(png, 0, 33);
		tagged.write(ByteBuffer.allocate(text.length + 12).putInt(text.length).put("tEXt".getBytes(StandardCharsets.ISO_8859_1)).put(text).putInt(0).array());
		tagged.write(png, 33, png.length - 33);
		assertArrayEquals(png, ComfyArtClient.withoutPngText(tagged.toByteArray()));
	}

	@Test
	void aDescribedBackgroundIsLeftAlone() {
		var named = "an owl on a flat fuchsia background.";
		assertEquals(new ComfyArtClient.Matte(named, "#ff00ff"), ComfyArtClient.matte(named, new JsonArray()));
		var other = "an owl on a flat teal background.";
		assertEquals(new ComfyArtClient.Matte(other, ""), ComfyArtClient.matte(other, new JsonArray()));
	}
}
