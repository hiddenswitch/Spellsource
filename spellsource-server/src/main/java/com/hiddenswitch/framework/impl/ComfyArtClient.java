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
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.*;
import java.util.regex.MatchResult;
import java.util.regex.Pattern;
import java.util.stream.Stream;

final class ComfyArtClient {
	private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

	static URI baseUri() {
		var configured = Environment.getConfiguration().getComfy().getUrl();
		return URI.create((configured == null || configured.isBlank()) ? "http://127.0.0.1:8188" : configured.trim());
	}

	static HttpRequest.Builder request(String path) throws IOException {
		var builder = HttpRequest.newBuilder(baseUri().resolve(path)).timeout(Duration.ofSeconds(30));
		var tokenFile = Environment.getConfiguration().getComfy().getServiceTokenFile();
		if (tokenFile != null && !tokenFile.isBlank()) {
			var token = Files.readString(Path.of(tokenFile.trim())).strip();
			if (token.isEmpty()) throw new IOException("Missing ComfyUI service token");
			builder.header("Authorization", "Bearer " + token);
		}
		return builder;
	}

	private static boolean waitForGateway() throws InterruptedException {
		long deadline = System.currentTimeMillis() + 120_000L;
		while (System.currentTimeMillis() < deadline) {
			Thread.sleep(3_000L);
			try {
				var probe = HttpRequest.newBuilder(baseUri().resolve("/health")).timeout(Duration.ofSeconds(4)).GET().build();
				var res = HTTP.send(probe, HttpResponse.BodyHandlers.discarding());
				if (res.statusCode() == 200) return true;
			} catch (IOException ignored) {
			}
		}
		return false;
	}

	private static <T> HttpResponse<T> sendWithRetry(HttpRequest req, HttpResponse.BodyHandler<T> handler, boolean isPost) throws IOException, InterruptedException {
		int maxRetries = isPost ? 2 : 3;
		for (int attempt = 0; ; attempt++) {
			try {
				var response = HTTP.send(req, handler);
				int code = response.statusCode();
				boolean retryableStatus = isPost ? code == 503 : (code == 502 || code == 503 || code == 504);
				if (!retryableStatus) return response;
				if (attempt >= maxRetries || !waitForGateway()) {
					throw new IOException("Art service unavailable (HTTP " + code + ")");
				}
			} catch (HttpConnectTimeoutException | java.net.ConnectException connectErr) {
				if (attempt >= maxRetries || !waitForGateway()) {
					throw new IOException("Art service unavailable");
				}
			} catch (HttpTimeoutException | java.net.SocketException transientErr) {
				if (isPost || attempt >= maxRetries || !waitForGateway()) {
					throw new IOException("Art service request failed");
				}
			}
		}
	}

	private static final Map<String, String> MATTES = Map.of("highlighter green", "#aaff00", "fuchsia", "#ff00ff");
	private static final Pattern BACKGROUND = Pattern.compile("\\bbackground\\b", Pattern.CASE_INSENSITIVE);
	private static final Pattern PINK = Pattern.compile("pink|magenta|fuchsia|purple|violet|plum", Pattern.CASE_INSENSITIVE);
	private static final Pattern HEX = Pattern.compile("#[0-9a-f]{6}\\b", Pattern.CASE_INSENSITIVE);

	private static JsonObject inputs(JsonObject graph, String node) {
		return graph.getJsonObject(node).getJsonObject("inputs");
	}

	record Matte(String text, String hex) {
	}

	/** Gives an isolated sprite a background the fixer can key, unless the prompt already describes one. Matches art-prompt.ts. */
	static Matte matte(String prompt, JsonArray palette) {
		if (BACKGROUND.matcher(prompt).find()) {
			for (var named : MATTES.entrySet()) {
				if (Pattern.compile("\\b" + named.getKey() + "\\b[^.]*\\bbackground\\b", Pattern.CASE_INSENSITIVE).matcher(prompt).find()) {
					return new Matte(prompt, named.getValue());
				}
			}
			return new Matte(prompt, "");
		}
		var colors = Stream.concat(palette.stream().map(String::valueOf), HEX.matcher(prompt).results().map(MatchResult::group));
		boolean pink = PINK.matcher(prompt).find() || colors.filter(color -> color.matches("#[0-9a-fA-F]{6}")).map(Color::decode)
				.anyMatch(color -> color.getRed() > 150 && color.getGreen() < 115 && color.getBlue() > 120);
		String name = pink ? "highlighter green" : "fuchsia";
		return new Matte(prompt + " The sprite stands alone on a flat " + name + " background with empty space on every side.", MATTES.get(name));
	}

	static String submit(JsonObject job) throws Exception {
		JsonObject graph;
		try (var file = Objects.requireNonNull(ComfyArtClient.class.getResourceAsStream("/flux3-workflow.json"))) {
			graph = new JsonObject(new String(file.readAllBytes(), StandardCharsets.UTF_8));
		}
		boolean keyed = "border".equals(job.getString("backgroundSource"));
		Matte matte = keyed ? matte(job.getString("prompt"), job.getJsonArray("paletteHexes", new JsonArray())) : new Matte(job.getString("prompt"), "");
		StringBuilder text = new StringBuilder(matte.text());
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
		inputs(graph, "native").put("scale", job.getInteger("scale")).put("background_source", job.getString("backgroundSource"))
				.put("background_hex", matte.hex());
		var req = request("/api/v1/prompts")
				.header("Prefer", "respond-async").header("Accept", "application/json").header("Content-Type", "application/json")
				.POST(HttpRequest.BodyPublishers.ofString(graph.encode())).build();
		var response = sendWithRetry(req, HttpResponse.BodyHandlers.ofString(), true);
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

	/** ComfyUI writes the whole graph, private reference pictures included, into the text of each PNG. */
	static byte[] withoutPngText(byte[] png) throws IOException {
		var kept = new ByteArrayOutputStream(png.length);
		try (var in = new DataInputStream(new ByteArrayInputStream(png))) {
			kept.write(in.readNBytes(8));
			while (in.available() > 0) {
				int length = in.readInt();
				if (length < 0 || length > in.available() - 8) throw new IOException("Incomplete art image");
				byte[] type = in.readNBytes(4), rest = in.readNBytes(length + 4);
				if (Set.of("tEXt", "zTXt", "iTXt", "eXIf").contains(new String(type, StandardCharsets.ISO_8859_1))) continue;
				kept.write(ByteBuffer.allocate(4).putInt(length).array());
				kept.write(type);
				kept.write(rest);
				if (Arrays.equals(type, new byte[]{'I', 'E', 'N', 'D'})) return kept.toByteArray();
			}
		}
		throw new IOException("Missing PNG end");
	}

	static List<String> results(String id, int count) throws Exception {
		var request = request("/api/v1/prompts/" + id).build();
		var response = sendWithRetry(request, HttpResponse.BodyHandlers.ofString(), false);
		if (response.statusCode() == 204) return null;
		if (response.statusCode() != 200) throw new IOException("Art status returned HTTP " + response.statusCode());
		var files = new JsonObject(response.body()).getJsonObject("save").getJsonArray("images");
		if (files.size() != count) throw new IOException("Incomplete art batch");
		var hashes = new ArrayList<String>();
		for (Object item : files) {
			var file = (JsonObject) item;
			var path = "/view?type=output&filename=" + URLEncoder.encode(file.getString("filename"), StandardCharsets.UTF_8)
					+ "&subfolder=" + URLEncoder.encode(file.getString("subfolder", ""), StandardCharsets.UTF_8);
			var image = sendWithRetry(request(path).build(), HttpResponse.BodyHandlers.ofByteArray(), false);
			if (image.statusCode() != 200) throw new IOException("Art download returned HTTP " + image.statusCode());
			var png = withoutPngText(image.body());
			var hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(png));
			Objects.requireNonNull(Environment.resolveS3ArtStorage()).putArt(hash, png);
			hashes.add(hash);
		}
		return hashes;
	}
}
