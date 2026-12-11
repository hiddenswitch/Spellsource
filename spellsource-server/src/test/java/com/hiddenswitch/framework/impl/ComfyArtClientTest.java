package com.hiddenswitch.framework.impl;

import io.vertx.core.json.JsonArray;
import org.junit.jupiter.api.Test;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ComfyArtClientTest {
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
