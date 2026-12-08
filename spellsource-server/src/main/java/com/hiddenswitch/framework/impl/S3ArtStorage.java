package com.hiddenswitch.framework.impl;

import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Dependency-free SeaweedFS / AWS S3 SigV4 client for content-addressed card art
 * ({@code s3://<bucket>/sha256/<sha256>.png}), with optional local disk cache fallback.
 */
public final class S3ArtStorage {
	private static final Logger LOGGER = LoggerFactory.getLogger(S3ArtStorage.class);
	private static final Pattern SHA256_HEX = Pattern.compile("^[0-9a-f]{64}$");
	private static final String EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
	private static final DateTimeFormatter AMZ_DATE_FMT = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC);
	private static final DateTimeFormatter DATE_STAMP_FMT = DateTimeFormatter.ofPattern("yyyyMMdd").withZone(ZoneOffset.UTC);

	public record Config(
			@NotNull String endpointUrl,
			@NotNull String bucket,
			@NotNull String region,
			@Nullable String accessKeyId,
			@Nullable String secretAccessKey,
			@Nullable Path localCacheDir
	) {
		public static @Nullable Config fromEnv(@NotNull Map<String, String> env) {
			var bucket = firstNonBlank(env.get("S3_ART_BUCKET"), env.get("AWS_BUCKET_NAME"));
			var endpoint = firstNonBlank(env.get("S3_ENDPOINT_URL"), env.get("AWS_ENDPOINT_URL"));
			var region = firstNonBlank(env.get("AWS_REGION"), env.get("AWS_DEFAULT_REGION"), "us-east-1");
			var cacheDirStr = firstNonBlank(env.get("SPELLSOURCE_ART_CACHE_DIR"));
			var localCache = cacheDirStr != null ? Path.of(cacheDirStr) : null;

			if (bucket == null && endpoint == null) {
				return null;
			}
			if (bucket == null) {
				bucket = "spellsource-art";
			}
			if (endpoint == null) {
				endpoint = "https://s3." + region + ".amazonaws.com";
			}
			while (endpoint.endsWith("/")) {
				endpoint = endpoint.substring(0, endpoint.length() - 1);
			}
			var accessKey = firstNonBlank(env.get("AWS_ACCESS_KEY_ID"), env.get("S3_ACCESS_KEY"));
			var secretKey = firstNonBlank(env.get("AWS_SECRET_ACCESS_KEY"), env.get("S3_SECRET_KEY"));
			return new Config(endpoint, bucket, region, accessKey, secretKey, localCache);
		}

		private static @Nullable String firstNonBlank(String... candidates) {
			for (var c : candidates) {
				if (c != null && !c.isBlank()) {
					return c.trim();
				}
			}
			return null;
		}
	}

	private final Config config;
	private final HttpClient httpClient;

	public S3ArtStorage(@NotNull Config config) {
		this.config = config;
		this.httpClient = HttpClient.newBuilder()
				.connectTimeout(Duration.ofSeconds(5))
				.followRedirects(HttpClient.Redirect.NORMAL)
				.build();
	}

	public Config getConfig() {
		return config;
	}

	public static boolean isValidSha256(@Nullable String hash) {
		return hash != null && SHA256_HEX.matcher(hash.toLowerCase(Locale.ROOT)).matches();
	}

	public void putArt(@NotNull String sha256, byte @NotNull [] pngBytes) throws IOException, InterruptedException {
		var normalized = sha256.toLowerCase(Locale.ROOT);
		if (!isValidSha256(normalized)) {
			throw new IllegalArgumentException("Invalid sha256 art hash: " + sha256);
		}
		writeLocalCache(normalized, pngBytes);

		var path = "/" + config.bucket() + "/sha256/" + normalized + ".png";
		var uri = URI.create(config.endpointUrl() + path);
		var payloadHash = sha256Hex(pngBytes);
		var builder = HttpRequest.newBuilder(uri)
				.timeout(Duration.ofSeconds(15))
				.header("Content-Type", "image/png")
				.PUT(HttpRequest.BodyPublishers.ofByteArray(pngBytes));

		signRequest(builder, "PUT", uri, path, payloadHash, "image/png");
		var response = httpClient.send(builder.build(), HttpResponse.BodyHandlers.ofString());
		if (response.statusCode() < 200 || response.statusCode() >= 300) {
			throw new IOException("S3 PUT " + path + " failed with HTTP " + response.statusCode() + ": " + response.body());
		}
	}

	public byte @Nullable [] getArt(@NotNull String sha256) {
		var normalized = sha256.toLowerCase(Locale.ROOT);
		if (!isValidSha256(normalized)) {
			return null;
		}
		var diskHit = readLocalCache(normalized);
		if (diskHit != null) {
			return diskHit;
		}

		var path = "/" + config.bucket() + "/sha256/" + normalized + ".png";
		var uri = URI.create(config.endpointUrl() + path);
		try {
			var builder = HttpRequest.newBuilder(uri)
					.timeout(Duration.ofSeconds(10))
					.GET();
			signRequest(builder, "GET", uri, path, EMPTY_SHA256, null);
			var response = httpClient.send(builder.build(), HttpResponse.BodyHandlers.ofByteArray());
			if (response.statusCode() == 200) {
				var body = response.body();
				if (body != null && body.length > 0) {
					writeLocalCache(normalized, body);
					return body;
				}
			} else if (response.statusCode() != 404) {
				LOGGER.warn("S3 GET {} returned unexpected status {}", path, response.statusCode());
			}
		} catch (Exception e) {
			LOGGER.warn("S3 read-through failed for {}", path, e);
		}
		return null;
	}

	private void writeLocalCache(String sha256, byte[] bytes) {
		var dir = config.localCacheDir();
		if (dir == null) {
			return;
		}
		try {
			Files.createDirectories(dir);
			var tmp = dir.resolve(sha256 + ".png.tmp");
			var target = dir.resolve(sha256 + ".png");
			Files.write(tmp, bytes);
			Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
		} catch (Exception e) {
			LOGGER.debug("Local art disk cache write skipped for {}: {}", sha256, e.getMessage());
		}
	}

	private byte @Nullable [] readLocalCache(String sha256) {
		var dir = config.localCacheDir();
		if (dir == null) {
			return null;
		}
		var target = dir.resolve(sha256 + ".png");
		if (!Files.isRegularFile(target)) {
			return null;
		}
		try {
			return Files.readAllBytes(target);
		} catch (IOException e) {
			return null;
		}
	}

	private void signRequest(
			HttpRequest.Builder builder,
			String method,
			URI uri,
			String canonicalUri,
			String payloadHash,
			@Nullable String contentType
	) {
		var now = Instant.now();
		var amzDate = AMZ_DATE_FMT.format(now);
		var dateStamp = DATE_STAMP_FMT.format(now);
		var host = uri.getPort() > 0 ? uri.getHost() + ":" + uri.getPort() : uri.getHost();

		builder.header("x-amz-date", amzDate);
		builder.header("x-amz-content-sha256", payloadHash);

		if (config.accessKeyId() == null || config.secretAccessKey() == null) {
			return;
		}

		String canonicalHeaders;
		String signedHeaders;
		if (contentType != null) {
			canonicalHeaders = "content-type:" + contentType + "\n"
					+ "host:" + host + "\n"
					+ "x-amz-content-sha256:" + payloadHash + "\n"
					+ "x-amz-date:" + amzDate + "\n";
			signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
		} else {
			canonicalHeaders = "host:" + host + "\n"
					+ "x-amz-content-sha256:" + payloadHash + "\n"
					+ "x-amz-date:" + amzDate + "\n";
			signedHeaders = "host;x-amz-content-sha256;x-amz-date";
		}

		var canonicalRequest = method + "\n"
				+ canonicalUri + "\n"
				+ "\n"
				+ canonicalHeaders + "\n"
				+ signedHeaders + "\n"
				+ payloadHash;

		var credentialScope = dateStamp + "/" + config.region() + "/s3/aws4_request";
		var stringToSign = "AWS4-HMAC-SHA256\n"
				+ amzDate + "\n"
				+ credentialScope + "\n"
				+ sha256Hex(canonicalRequest.getBytes(StandardCharsets.UTF_8));

		var signingKey = getSignatureKey(config.secretAccessKey(), dateStamp, config.region(), "s3");
		var signature = HexFormat.of().formatHex(hmacSha256(signingKey, stringToSign));

		var authHeader = "AWS4-HMAC-SHA256 Credential=" + config.accessKeyId() + "/" + credentialScope
				+ ", SignedHeaders=" + signedHeaders
				+ ", Signature=" + signature;
		builder.header("Authorization", authHeader);
	}

	private static byte[] getSignatureKey(String key, String dateStamp, String regionName, String serviceName) {
		byte[] kSecret = ("AWS4" + key).getBytes(StandardCharsets.UTF_8);
		byte[] kDate = hmacSha256(kSecret, dateStamp);
		byte[] kRegion = hmacSha256(kDate, regionName);
		byte[] kService = hmacSha256(kRegion, serviceName);
		return hmacSha256(kService, "aws4_request");
	}

	private static byte[] hmacSha256(byte[] key, String data) {
		try {
			var mac = Mac.getInstance("HmacSHA256");
			mac.init(new SecretKeySpec(key, "HmacSHA256"));
			return mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
		} catch (Exception e) {
			throw new IllegalStateException("HmacSHA256 unavailable", e);
		}
	}

	private static String sha256Hex(byte[] bytes) {
		try {
			var md = MessageDigest.getInstance("SHA-256");
			return HexFormat.of().formatHex(md.digest(bytes));
		} catch (Exception e) {
			throw new IllegalStateException("SHA-256 unavailable", e);
		}
	}
}
