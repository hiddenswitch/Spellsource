package com.hiddenswitch.framework.impl;

import com.hiddenswitch.framework.Environment;
import io.vertx.core.json.JsonArray;
import io.vertx.core.json.JsonObject;

import javax.imageio.ImageIO;
import java.awt.Color;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.*;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.*;

final class ComfyArtClient {
	private static final URI BASE = URI.create(System.getenv().getOrDefault("COMFY_URL", "http://art-comfy-frontend:8188"));
	private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

	private static JsonObject inputs(JsonObject graph, String node) {
		return graph.getJsonObject(node).getJsonObject("inputs");
	}

	static String submit(JsonObject job) throws Exception {
		JsonObject graph;
		try (var file = Objects.requireNonNull(ComfyArtClient.class.getResourceAsStream("/flux3-workflow.json"))) {
			graph = new JsonObject(new String(file.readAllBytes(), StandardCharsets.UTF_8));
		}
		StringBuilder text = new StringBuilder(job.getString("prompt"));
		int count = 0;
		for (var role : List.of("prop", "style")) {
			String hash = job.getString(role.equals("prop") ? "referenceArtHash" : "styleSheetArtHash");
			if (hash == null || hash.isBlank()) continue;
			inputs(graph, "ref" + count).put("value", reference(hash, role.equals("prop")));
			text.append(" Use the ").append(count == 0 ? "first" : "second").append(" image as the ").append(role).append(" reference.");
			count++;
		}
		for (int i = count; i < 2; i++) {
			graph.remove("ref" + i);
			inputs(graph, "references").remove("images.image" + i);
		}
		if (count == 0) {
			graph.remove("references");
			inputs(graph, "sampler").put("positive", new JsonArray().add("positive").add(0))
					.put("negative", new JsonArray().add("zero").add(0));
		}
		inputs(graph, "positive").put("text", text.toString());
		inputs(graph, "latent").put("width", job.getInteger("width")).put("height", job.getInteger("height"))
				.put("batch_size", job.getInteger("batchSize"));
		inputs(graph, "sampler").put("seed", job.getLong("seed"));
		inputs(graph, "native").put("scale", job.getInteger("scale")).put("background_source", job.getString("backgroundSource"));
		var req = HttpRequest.newBuilder(BASE.resolve("/api/v1/prompts")).timeout(Duration.ofSeconds(30))
				.header("Prefer", "respond-async").header("Accept", "application/json").header("Content-Type", "application/json")
				.POST(HttpRequest.BodyPublishers.ofString(graph.encode())).build();
		var response = HTTP.send(req, HttpResponse.BodyHandlers.ofString());
		if (response.statusCode() != 202) throw new IOException("Art submission returned HTTP " + response.statusCode());
		return UUID.fromString(new JsonObject(response.body()).getString("prompt_id")).toString();
	}

	private static String reference(String hash, boolean prop) throws IOException {
		var bytes = Objects.requireNonNull(Environment.resolveS3ArtStorage()).getArt(hash);
		if (bytes == null) throw new IOException("Art reference unavailable");
		try (var stream = ImageIO.createImageInputStream(new ByteArrayInputStream(bytes))) {
			var reader = ImageIO.getImageReadersByFormatName("png").next();
			try {
				reader.setInput(stream);
				int w = reader.getWidth(0), h = reader.getHeight(0);
				if (w > 512 || h > 512) throw new IOException("Oversized reference sprite");
				var image = new BufferedImage(w * 8, h * 8, BufferedImage.TYPE_INT_RGB);
				var graphics = image.createGraphics();
				try {
					graphics.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_NEAREST_NEIGHBOR);
					graphics.drawImage(reader.read(0), 0, 0, w * 8, h * 8, new Color(prop ? 0xff00ff : 0x898589), null);
				} finally { graphics.dispose(); }
				var png = new ByteArrayOutputStream();
				ImageIO.write(image, "PNG", png);
				return "data:image/png;base64," + Base64.getEncoder().encodeToString(png.toByteArray());
			} finally { reader.dispose(); }
		}
	}

	static List<String> results(String id, int count) throws Exception {
		var request = HttpRequest.newBuilder(BASE.resolve("/api/v1/prompts/" + id)).timeout(Duration.ofSeconds(30)).build();
		var response = HTTP.send(request, HttpResponse.BodyHandlers.ofString());
		if (response.statusCode() == 204) return null;
		if (response.statusCode() != 200) throw new IOException("Art status returned HTTP " + response.statusCode());
		var files = new JsonObject(response.body()).getJsonObject("save").getJsonArray("images");
		if (files.size() != count) throw new IOException("Incomplete art batch");
		var hashes = new ArrayList<String>();
		for (Object item : files) {
			var file = (JsonObject) item;
			var path = "/view?type=output&filename=" + URLEncoder.encode(file.getString("filename"), StandardCharsets.UTF_8)
					+ "&subfolder=" + URLEncoder.encode(file.getString("subfolder", ""), StandardCharsets.UTF_8);
			var image = HTTP.send(HttpRequest.newBuilder(BASE.resolve(path)).timeout(Duration.ofSeconds(30)).build(), HttpResponse.BodyHandlers.ofByteArray());
			if (image.statusCode() != 200) throw new IOException("Art download returned HTTP " + image.statusCode());
			var hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(image.body()));
			Objects.requireNonNull(Environment.resolveS3ArtStorage()).putArt(hash, image.body());
			hashes.add(hash);
		}
		return hashes;
	}
}
