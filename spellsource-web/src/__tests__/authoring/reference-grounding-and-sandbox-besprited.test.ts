/**
 * @jest-environment node
 */
import { createHash, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import http from "node:http";
import { context as otelContext, trace as otelTrace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import sharp from "sharp";
import WebSocket from "ws";
import { readAsepriteDocument } from "../../lib/aseprite-codec";
import { getPrompt } from "../../lib/art-prompt";
import { prepareReferencePixels } from "../../lib/art-reference";
import { readOwnedBespritedWidgetGrant } from "../../server/authoring/besprited-widget-grants";
import { ensureBespritedWsUpgradeAttached } from "../../server/authoring/besprited-ws-proxy";
import { getServerConfig } from "../../server/config";
import { setKeycloakJwksForTests } from "../../server/keycloak-token-exchange";
import {
  resetActiveSandboxAsepriteSessions,
  SpellsourceToolCore,
} from "../../server/authoring/core/tool-core";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../../server/authoring/k8s-sandbox-client";
import { AuthoringQuotaManager } from "../../server/authoring/quotas";
import {
  retrieveGroundedReferences,
  searchSpellsourceCorpusMetadata,
} from "../../server/authoring/reference-art-grounding";
import {
  buildAsepriteFromPngBytes,
  closeAllLocalBespritedSessions,
  hasLocalBespritedWorkerBinary,
  relaySandboxBespritedOtelSpans,
} from "../../server/authoring/sandbox-besprited-client";
import { allocateArtVariationBadges } from "../../server/authoring/stream-buffer";
import {
  ENDUSER_ID_ATTR,
  SanitizingSpanProcessor,
  stampActiveSpanAndBaggage,
} from "../../server/telemetry/tracing";

jest.setTimeout(60_000);

const offlineFetch = (async () => {
  throw new Error("ECONNREFUSED offline local test");
}) as unknown as typeof fetch;

async function makeSolidPng(width: number, height: number, rgba: { r: number; g: number; b: number; alpha: number }) {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: rgba,
    },
  })
    .png()
    .toBuffer();
}

describe("Automatic Reference Art Grounding & Zero-Token Sandbox Besprited v0.4.0 8x Workflow", () => {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    spanProcessors: [new SanitizingSpanProcessor(new SimpleSpanProcessor(exporter))],
  });

  const contextManager = new AsyncLocalStorageContextManager();

  beforeAll(() => {
    otelContext.setGlobalContextManager(contextManager.enable());
    otelTrace.setGlobalTracerProvider(provider);
  });

  afterEach(async () => {
    resetActiveSandboxAsepriteSessions();
    exporter.reset();
  });

  afterAll(async () => {
    await closeAllLocalBespritedSessions();
    await provider.shutdown();
    contextManager.disable();
  });

  test("Searches 693-sprite Spellsource corpus, retrieves SSRF-checked dual references, and conditions ReferenceMultiLatent ref0+ref1 cleanly", async () => {
    const hits = searchSpellsourceCorpusMetadata("armored knight sword", {
      view: "front-facing",
      limit: 5,
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].sprite.sha256).toMatch(/^[0-9a-f]{64}$/);

    // Large real-world photographic prop reference (800x600) + native 64x64 pixel-art style sprite
    const photoPng = await makeSolidPng(800, 600, { r: 180, g: 90, b: 40, alpha: 1 });
    const spritePng = await makeSolidPng(64, 64, { r: 33, g: 33, b: 92, alpha: 1 });

    const mockWebFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("https://commons.wikimedia.org/w/api.php")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "101": {
                  title: "File:Fiddler_Crab_Study.jpg",
                  index: 1,
                  imageinfo: [
                    {
                      thumburl: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/crab.png",
                      mime: "image/png",
                      width: 800,
                      height: 600,
                      extmetadata: {
                        LicenseShortName: { value: "CC BY-SA 4.0" },
                        Artist: { value: "<b>Marine Biologist</b>" },
                      },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.startsWith("https://api.openverse.org/")) {
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/crab.png") {
        return new Response(photoPng, {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const grounded = await retrieveGroundedReferences(
      { userSub: "designer-grounding-1" },
      {
        query: "fiddler crab",
        source: "both",
        view: "front-facing",
        limit: 2,
        fetchImpl: mockWebFetch,
        loadSpellsourceBytes: async () => spritePng,
        storePrivateFn: async () => ({
          sha256: "a".repeat(64),
          artUrl: `/api/authoring/uploads/designer-grounding-1/${"a".repeat(64)}-crab.png`,
        }),
      }
    );

    expect(grounded).toHaveLength(2);
    expect(grounded[0].source).toBe("wikimedia");
    expect(grounded[0].role).toBe("prop");
    expect(grounded[0].isPixelSprite).toBe(false);
    expect(grounded[0].attribution).toBe("Marine Biologist");
    expect(grounded[1].source).toBe("spellsource");
    expect(grounded[1].role).toBe("style");
    expect(grounded[1].isPixelSprite).toBe(true);

    // Verify prepareReferencePixels does NOT throw or 8x-blow-up 800x600 photographs, while 8x-upscaling 64x64 sprites
    const propRef = await prepareReferencePixels(grounded[0].bytes, "prop", {
      isPixelSprite: grounded[0].isPixelSprite,
    });
    const styleRef = await prepareReferencePixels(grounded[1].bytes, "style", {
      isPixelSprite: grounded[1].isPixelSprite,
    });
    const propDecoded = await sharp(
      Buffer.from(propRef.url.split(",")[1], "base64")
    ).metadata();
    const styleDecoded = await sharp(
      Buffer.from(styleRef.url.split(",")[1], "base64")
    ).metadata();
    expect(propDecoded.width).toBe(800);
    expect(propDecoded.height).toBe(600);
    expect(styleDecoded.width).toBe(512);
    expect(styleDecoded.height).toBe(512);

    const comfyGraph = getPrompt(
      {
        positiveText: "64x64-pixel sprite of a brass fiddler crab guardian",
        negativeText: "",
        seed: 42,
        batchSize: 2,
      },
      [propRef, styleRef]
    );
    expect(comfyGraph.positive.class_type).toBe("TextEncodeQwenImageEditPlus");
    expect(comfyGraph.positive.inputs.prompt).toContain(
      "Use the first image as the prop reference. Use the second image as the style reference."
    );
    expect(comfyGraph.positive.inputs.image1).toEqual(["ref0", 0]);
    expect(comfyGraph.positive.inputs.image2).toEqual(["ref1", 0]);
    expect(comfyGraph.ref0.inputs.value).toBe(propRef.url);
    expect(comfyGraph.ref1.inputs.value).toBe(styleRef.url);

    // Verify SSRF redirect to non-allowlisted domain is rejected
    const ssrfRedirectFetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://169.254.169.254/latest/meta-data/" },
      })) as unknown as typeof fetch;
    const rejected = await retrieveGroundedReferences(
      { userSub: "designer-grounding-1" },
      {
        query: "fiddler crab",
        source: "web",
        limit: 1,
        fetchImpl: ssrfRedirectFetch,
        storePrivateFn: async () => ({ sha256: "b".repeat(64), artUrl: "/unused.png" }),
      }
    );
    expect(rejected).toHaveLength(0);
  });

  test("Zero-token-burn Aseprite import + live Besprited MCP v0.4.0 8x workflow + sealed widget grant + OTel inline child span relay", async () => {
    // Create a 32x16 2-frame sprite sheet PNG (two 16x16 frames)
    const twoFramePng = await sharp({
      create: {
        width: 32,
        height: 16,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        {
          input: await makeSolidPng(8, 8, { r: 33, g: 33, b: 92, alpha: 1 }),
          left: 4,
          top: 4,
        },
        {
          input: await makeSolidPng(8, 8, { r: 224, g: 122, b: 95, alpha: 1 }),
          left: 20,
          top: 4,
        },
      ])
      .png()
      .toBuffer();

    const converted = await buildAsepriteFromPngBytes(twoFramePng, {
      layerPreset: "derek_yu",
      gridCols: 2,
      gridRows: 1,
      frameDurationMs: 100,
      tagName: "idle",
    });
    expect(converted.width).toBe(16);
    expect(converted.height).toBe(16);
    expect(converted.frameCount).toBe(2);
    expect(converted.layerNames).toEqual([
      "Generated base",
      "Fill",
      "Shading",
      "Outline",
      "Interior outlines",
      "Notes",
    ]);
    const parsedDoc = readAsepriteDocument(converted.asepriteBytes);
    expect(parsedDoc.frames).toHaveLength(2);
    expect(parsedDoc.slices[0]?.keys[0]?.pivot).toBeDefined();

    // Now test the full SpellsourceToolCore -> Sandbox/Local Besprited MCP v0.4.0 loop + OTel span relay!
    const gql = new AuthoringGraphQLDataClient(
      { userSub: "besprited-designer-1", accessToken: "" },
      { fetchImpl: offlineFetch }
    );
    const proj = await gql.createProject({
      title: "Besprited 8x Refinement Project",
      scope: "SINGLE_CARD",
    });
    const thread = await gql.ensureChatThread(proj.id);
    const singleSpritePng = await sharp({
      create: {
        width: 16,
        height: 16,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        {
          input: await makeSolidPng(6, 6, { r: 33, g: 33, b: 92, alpha: 1 }),
          left: 5,
          top: 5,
        },
      ])
      .png()
      .toBuffer();
    const spriteSha = createHash("sha256").update(singleSpritePng).digest("hex");
    let genCtx = allocateArtVariationBadges(thread.generationContextJson, [
      {
        sha256: spriteSha,
        artUrl: `/art/${spriteSha}.png`,
        cardKey: "minion_brass_owl",
        prompt: "brass owl guardian",
        seed: 7,
        modelUri: "models:/flux3-pixel/56",
        createdAt: "2026-12-20T00:00:00Z",
      },
    ]).nextContext;

    const s3Module = require("../../lib/s3-storage") as {
      readContentAddressedArt: (hash: string) => Promise<{ status: string; body: Buffer }>;
    };
    const origReadArt = s3Module.readContentAddressedArt;
    s3Module.readContentAddressedArt = async () => ({ status: "ok", body: singleSpritePng });

    const relayedBatches: Array<Record<string, unknown>> = [];
    try {
      const sandboxClient = new KubernetesAuthoringSandboxClient({
        userSub: "besprited-designer-1",
        projectId: proj.id,
      });

      // If running on a CI host without Ubuntu 26.04 native libs on the host OS, drive the Kubernetes sandbox RPC path;
      // when local besprited-document-server is installed, run the real native Besprited worker + Python document service!
      if (!hasLocalBespritedWorkerBinary()) {
        const preview8xPng = (
          await makeSolidPng(128, 128, { r: 33, g: 33, b: 92, alpha: 1 })
        ).toString("base64");
        jest.spyOn(sandboxClient, "isKubernetesMode").mockReturnValue(true);
        jest.spyOn(sandboxClient, "callInPodBespritedMcp").mockImplementation(async (payload) => {
          const tool = String(payload.toolName);
          const meta = (payload._meta as { traceparent?: string }) ?? {};
          const tid = meta.traceparent?.split("-")[1] ?? "11111111111111111111111111111111";
          const otelSpans = [
            {
              traceId: tid,
              spanId: "4aea62955697b77f",
              name: `besprited.mcp.${tool.replace(/^besprited_/, "")}`,
              startTimeUnixNano: "1797832229100484886",
              endTimeUnixNano: "1797832229370841806",
            },
          ];
          if (tool === "besprited_connect_widget") {
            return {
              ok: true,
              result: {
                structuredContent: {
                  backend: "http://127.0.0.1:48871",
                  wsPath: "/documents",
                  document: "doc-owl-1",
                  token: "secret-pod-widget-token",
                  name: "minion_brass_owl.aseprite",
                  filePath: "/workspace/artifacts/minion_brass_owl.aseprite",
                  readOnly: false,
                },
                content: [{ type: "text", text: "Issued widget grant." }],
                _meta: { otelSpans },
              },
            };
          }
          if (tool === "besprited_lua") {
            return {
              ok: true,
              result: {
                structuredContent: {
                  revision: 3,
                  stdout: "Lua 5.4",
                  changedPixels: 4,
                  zoom: 8,
                },
                content: [
                  { type: "text", text: "Composite 8×" },
                  { type: "image", mimeType: "image/png", data: preview8xPng },
                  { type: "text", text: "Changed composite pixels 8× (magenta)" },
                  { type: "image", mimeType: "image/png", data: preview8xPng },
                ],
                _meta: { otelSpans },
              },
            };
          }
          if (tool === "besprited_preview_patch") {
            return {
              ok: true,
              result: {
                structuredContent: { previewId: "preview_mock_1", changedPixelCount: 2 },
                content: [
                  { type: "text", text: "Previewed 2 pixels (preview_mock_1)." },
                  { type: "image", mimeType: "image/png", data: preview8xPng },
                ],
                _meta: { otelSpans },
              },
            };
          }
          return {
            ok: true,
            result: {
              structuredContent: { ok: true, revision: 1 },
              content: [
                { type: "text", text: `Completed ${tool}.` },
                ...(tool === "besprited_capture_region" || tool === "besprited_audit_outlines"
                  ? [{ type: "image", mimeType: "image/png", data: preview8xPng }]
                  : []),
              ],
              _meta: { otelSpans },
            },
          };
        });
      }

      const core = new SpellsourceToolCore({
        userSub: "besprited-designer-1",
        projectId: proj.id,
        threadId: thread.id,
        gqlClient: gql,
        sandboxClient,
        quotaManager: new AuthoringQuotaManager({}, { forceInMemory: true }),
        getHeadState: async () => ({
          headRevisionId: proj.headRevisionId,
          cardsMap: {},
          testsMap: {},
          generationContext: genCtx,
        }),
        onGenerationContextUpdated: async (next) => {
          genCtx = next;
        },
      });

      const tracer = otelTrace.getTracer("test-besprited-otel");
      await tracer.startActiveSpan("workshop.turn", async (rootSpan) => {
        const rootTraceId = rootSpan.spanContext().traceId;
        const ctxWithBaggage = stampActiveSpanAndBaggage({
          [ENDUSER_ID_ATTR]: "besprited-designer-1",
          "spellsource.project_id": proj.id,
          "spellsource.thread_id": thread.id,
          "spellsource.message_id": "msg-test-42",
        });

        await otelContext.with(ctxWithBaggage, async () => {
          // (2)-(5): Zero-token import of A1 into .aseprite + start Besprited backend + connect widget!
          const opened = await core.editAsepriteAsset({
            cardKey: "minion_brass_owl",
            operation: "besprited_open",
            opArguments: {
              source: "A1",
              layerPreset: "derek_yu",
              connectWidget: true,
            },
          });
          expect(opened.structured.kind).toBe("data-bespritedWidget");
          const widgetSession = opened.structured.widgetSession as {
            widgetSessionId: string;
            wsPath: string;
            token?: string;
          };
          expect(widgetSession.widgetSessionId).toMatch(/^bwg_[0-9a-f]{32}$/);
          // Raw bearer token MUST NEVER leak into LLM structured output!
          expect(widgetSession.token).toBeUndefined();
          expect(JSON.stringify(opened)).not.toContain('"token"');

          // Verify cross-thread badge resolution ("AX1" generated in thread 1, resolved in sibling thread 2 of same project!)
          await gql.updateChatThread({
            threadId: thread.id,
            generationContextJson: {
              ...genCtx,
              badges: {
                ...genCtx.badges,
                AX1: {
                  ...genCtx.badges.A1,
                  badge: "AX1",
                },
              },
            },
          });
          const siblingThread = await gql.createChatThread({
            projectId: proj.id,
            title: "Sibling Alley Lookout Thread",
          });
          const siblingCore = new SpellsourceToolCore({
            userSub: "besprited-designer-1",
            projectId: proj.id,
            threadId: siblingThread.id,
            gqlClient: gql,
            sandboxClient,
            quotaManager: new AuthoringQuotaManager({}, { forceInMemory: true }),
            getHeadState: async () => ({
              headRevisionId: proj.headRevisionId,
              cardsMap: {},
              testsMap: {},
              // Active thread 2 has empty badges! Must resolve AX1 from thread 1 via listChatThreads(projectId)
              generationContext: { nextSeriesIndex: 0, badges: {} },
            }),
            onGenerationContextUpdated: async () => undefined,
          });
          const crossThreadOpened = await siblingCore.editAsepriteAsset({
            cardKey: "minion_alley_lookout",
            operation: "besprited_open",
            opArguments: {
              source: "AX1",
              layerPreset: "derek_yu",
              connectWidget: false,
            },
          });
          expect(crossThreadOpened.structured.kind).toBe("data-bespritedMcp");
          expect(crossThreadOpened.summaryText.length).toBeGreaterThan(0);

          // Owner can unseal widget grant; another user cannot
          const ownerGrant = await readOwnedBespritedWidgetGrant(
            widgetSession.widgetSessionId,
            "besprited-designer-1"
          );
          expect(ownerGrant?.token).toBeTruthy();
          const intruderGrant = await readOwnedBespritedWidgetGrant(
            widgetSession.widgetSessionId,
            "other-user"
          );
          expect(intruderGrant).toBeNull();

          // Verify raw HTTP Upgrade -> besprited-ws-proxy using a real RS256 Keycloak-exchanged JWT (`aud: "besprited"`) verified against JWKS!
          if (hasLocalBespritedWorkerBinary() && ownerGrant) {
            const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
            const jwk = publicKey.export({ format: "jwk" });
            setKeycloakJwksForTests({
              keys: [{ ...jwk, kid: "kc-besprited-rs256", kty: "RSA", use: "sig", alg: "RS256" }],
            });
            const signTestJwt = (claims: Record<string, unknown>) => {
              const hdr = Buffer.from(
                JSON.stringify({ alg: "RS256", typ: "JWT", kid: "kc-besprited-rs256" })
              ).toString("base64url");
              const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
              const sig = cryptoSign("RSA-SHA256", Buffer.from(`${hdr}.${body}`), privateKey).toString(
                "base64url"
              );
              return `${hdr}.${body}.${sig}`;
            };
            const nowSec = Math.floor(Date.now() / 1000);
            const validExchangedJwt = signTestJwt({
              iss: getServerConfig().auth.issuer,
              sub: "besprited-designer-1",
              aud: "besprited",
              exp: nowSec + 300,
            });
            const wrongAudJwt = signTestJwt({
              iss: getServerConfig().auth.issuer,
              sub: "besprited-designer-1",
              aud: "comfyui",
              exp: nowSec + 300,
            });

            const testServer = http.createServer((_req, res) => res.end("ok"));
            ensureBespritedWsUpgradeAttached(testServer);
            await new Promise<void>((resolve) => testServer.listen(0, "127.0.0.1", () => resolve()));
            const port = (testServer.address() as { port: number }).port;
            try {
              // Wrong audience ("comfyui" instead of "besprited") MUST fail WS upgrade with 401!
              const rejectedStatus = await new Promise<number>((resolve, reject) => {
                const badWs = new WebSocket(
                  `ws://127.0.0.1:${port}/api/authoring/besprited-ws?session=${encodeURIComponent(
                    widgetSession.widgetSessionId
                  )}&access_token=${encodeURIComponent(wrongAudJwt)}`,
                  ["besprited.v1"]
                );
                badWs.on("unexpected-response", (_req, res) => {
                  resolve(res.statusCode ?? 0);
                });
                badWs.on("open", () => {
                  badWs.close();
                  reject(new Error("Expected wrong-audience JWT WS upgrade to be rejected"));
                });
                badWs.on("error", () => undefined);
              });
              expect(rejectedStatus).toBe(401);

              const joinedFrame = await new Promise<{ type: string; revision: number }>((resolve, reject) => {
                const ws = new WebSocket(
                  `ws://127.0.0.1:${port}/api/authoring/besprited-ws?session=${encodeURIComponent(
                    widgetSession.widgetSessionId
                  )}&access_token=${encodeURIComponent(validExchangedJwt)}`,
                  ["besprited.v1"]
                );
                ws.on("open", () => {
                  ws.send(
                    JSON.stringify({
                      version: 1,
                      document: ownerGrant.document,
                      token: ownerGrant.token,
                      verified: true,
                      headless: false,
                    })
                  );
                });
                ws.on("message", (data, isBinary) => {
                  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
                  if (isBinary) {
                    const hdrLen = buf.readUInt32BE(0);
                    const meta = JSON.parse(buf.subarray(4, 4 + hdrLen).toString("utf8"));
                    ws.close();
                    resolve(meta);
                  } else {
                    const meta = JSON.parse(buf.toString("utf8"));
                    ws.close();
                    resolve(meta);
                  }
                });
                ws.on("error", reject);
              });
              expect(joinedFrame.type).toBe("joined");
            } finally {
              setKeycloakJwksForTests(null);
              testServer.close();
            }
          }

          // (6a): Inspect at 8x nearest-neighbor scale (16x16 sprite -> >= 128x128 PNG!)
          const cap8x = await core.editAsepriteAsset({
            cardKey: "minion_brass_owl",
            operation: "besprited_capture_region",
            opArguments: { zoom: 8 },
          });
          expect(cap8x.media?.length).toBeGreaterThanOrEqual(1);
          expect(cap8x.media![0].width).toBeGreaterThanOrEqual(128);
          expect(cap8x.media![0].height).toBeGreaterThanOrEqual(128);

          // (6b): Audit outlines at 8x
          const audit = await core.editAsepriteAsset({
            cardKey: "minion_brass_owl",
            operation: "besprited_audit_outlines",
            opArguments: { targetLayer: "Generated base", zoom: 8 },
          });
          expect(audit.summaryText.length).toBeGreaterThan(0);

          // (6c): Preview patch at 8x (BEFORE | AFTER | DIFF) -> apply via previewId -> undo -> redo -> save!
          const preview = await core.editAsepriteAsset({
            cardKey: "minion_brass_owl",
            operation: "besprited_preview_patch",
            opArguments: {
              layerPath: "Outline",
              pixels: [
                { x: 5, y: 4, rgba: [33, 33, 92, 255] },
                { x: 6, y: 4, rgba: [255, 230, 153, 255] },
              ],
            },
          });
          expect(preview.media?.length).toBeGreaterThanOrEqual(1);
          const previewResult = preview.structured.result as { previewId?: string } | undefined;
          const previewIdFromText = preview.summaryText.match(/preview_[a-zA-Z0-9_-]+|[0-9a-f-]{16,}/)?.[0];
          const previewId = previewResult?.previewId ?? previewIdFromText;
          expect(previewId).toBeTruthy();

          const painted = await core.editAsepriteAsset({
            cardKey: "minion_brass_owl",
            operation: "besprited_paint",
            opArguments: { previewId },
          });
          expect(painted.structured.kind).toBe("data-bespritedMcp");

          await core.editAsepriteAsset({
            cardKey: "minion_brass_owl",
            operation: "besprited_undo",
            opArguments: {},
          });
          await core.editAsepriteAsset({
            cardKey: "minion_brass_owl",
            operation: "besprited_redo",
            opArguments: {},
          });
          const luaEdited = await core.editAsepriteAsset({
            cardKey: "minion_brass_owl",
            operation: "besprited_lua",
            opArguments: {
              source:
                "local im = app.activeImage; for x = 4, 7 do im:drawPixel(x, 3, Color(33, 33, 92, 255)) end; print(_VERSION)",
              save: true,
            },
          });
          expect(luaEdited.structured.kind).toBe("data-bespritedMcp");
          expect(luaEdited.media?.length).toBeGreaterThanOrEqual(2);
          expect(luaEdited.media![0].width).toBeGreaterThanOrEqual(128);
          await core.editAsepriteAsset({
            cardKey: "minion_brass_owl",
            operation: "besprited_save",
            opArguments: {},
          });

          // Verify 128x128 sprites render in full at 1024x1024 (8x) across open, preview_patch, paint, and lua WITHOUT chunking 8x slices!
          const created128 = await core.editAsepriteAsset({
            cardKey: "minion_colossus_128",
            operation: "besprited_create",
            opArguments: {
              width: 128,
              height: 128,
              frames: 1,
              layerPreset: "derek_yu",
              connectWidget: false,
            },
          });
          expect(created128.media?.[0]?.width).toBe(1024);
          expect(created128.media?.[0]?.height).toBe(1024);

          const preview128 = await core.editAsepriteAsset({
            cardKey: "minion_colossus_128",
            operation: "besprited_preview_patch",
            opArguments: {
              layerPath: "Outline",
              pixels: [
                { x: 10, y: 10, rgba: [33, 33, 92, 255] },
                { x: 11, y: 10, rgba: [33, 33, 92, 255] },
              ],
            },
          });
          // Full unchunked 1024x1024 composite + 1024x1024 magenta diff (NOT a tiny cropped slice!)
          expect(preview128.media?.length).toBe(2);
          expect(preview128.media![0].width).toBe(1024);
          expect(preview128.media![0].height).toBe(1024);
          expect(preview128.media![1].width).toBe(1024);
          expect(preview128.media![1].height).toBe(1024);

          const lua128 = await core.editAsepriteAsset({
            cardKey: "minion_colossus_128",
            operation: "besprited_lua",
            opArguments: {
              source:
                "local im = app.activeImage; for x = 40, 88 do im:drawPixel(x, 64, Color(33, 33, 92, 255)) end",
            },
          });
          expect(lua128.media![0].width).toBe(1024);
          expect(lua128.media![0].height).toBe(1024);
          expect(lua128.media![1].width).toBe(1024);
          expect(lua128.media![1].height).toBe(1024);
        });

        rootSpan.end();

        // Verify spellsource-web emitted sandbox.besprited.mcp spans with matching rootTraceId AND besprited.child_span_count > 0!
        const finished = exporter.getFinishedSpans();
        const bespritedClientSpans = finished.filter((s) => s.name === "sandbox.besprited.mcp");
        expect(bespritedClientSpans.length).toBeGreaterThanOrEqual(6);
        for (const sp of bespritedClientSpans) {
          expect(sp.spanContext().traceId).toBe(rootTraceId);
          expect(sp.attributes[ENDUSER_ID_ATTR]).toBe("besprited-designer-1");
          expect(sp.attributes["spellsource.project_id"]).toBe(proj.id);
          expect(Number(sp.attributes["besprited.child_span_count"] ?? 0)).toBeGreaterThan(0);
        }
      });

      // Verify relaySandboxBespritedOtelSpans forwards OTLP resourceSpans under service.name="besprited-mcp"
      const count = await relaySandboxBespritedOtelSpans(
        [
          {
            traceId: "11111111111111111111111111111111",
            spanId: "2222222222222222",
            name: "besprited.mcp.paint",
            startTimeUnixNano: "1797832229100484886",
            endTimeUnixNano: "1797832229370841806",
          },
        ],
        {
          endpointOverride: "http://otlp-collector.local/v1/traces",
          fetchImpl: (async (_url, init) => {
            relayedBatches.push(JSON.parse(String(init?.body)));
            return new Response("{}", { status: 200 });
          }) as typeof fetch,
        }
      );
      expect(count).toBe(1);
      expect(relayedBatches).toHaveLength(1);
      expect(JSON.stringify(relayedBatches[0])).toContain('"besprited-mcp"');
    } finally {
      s3Module.readContentAddressedArt = origReadArt;
    }
  });

  it("includes Interior outlines in derek_yu preset, normalizes edits/runs/6-tuples/zoom, and simulates shorthand batch rgba previews", async () => {
    const { buildBlankLayeredAsepriteBytes } = await import(
      "../../server/authoring/sandbox-besprited-client"
    );
    const { normalizeBespritedPaintOrPreviewArgs } = await import(
      "../../server/authoring/core/tool-core"
    );
    const { simulatePreviewPatchCompositeRgba } = await import(
      "../../server/authoring/besprited-diff-webp"
    );
    const { readAsepriteDocument } = await import("../../lib/aseprite-codec");

    const blank = buildBlankLayeredAsepriteBytes({
      width: 64,
      height: 64,
      frames: 1,
      layerPreset: "derek_yu",
    });
    expect(blank.layerNames).toEqual([
      "Sketch",
      "Fill",
      "Shading",
      "Outline",
      "Interior outlines",
      "Notes",
    ]);

    const previewArgs: Record<string, unknown> = {
      rect: { x: 0, y: 0, width: 64, height: 64 },
      zoom: 8,
      edits: [
        {
          layerPath: "Interior outlines",
          rgba: [33, 33, 92, 255],
          pixels: [[18, 9], [19, 10]],
        },
      ],
    };
    normalizeBespritedPaintOrPreviewArgs("besprited_preview_patch", previewArgs);
    expect(previewArgs.edits).toBeUndefined();
    expect(previewArgs.rect).toBeUndefined();
    expect(Array.isArray(previewArgs.batches)).toBe(true);

    const paintArgs: Record<string, unknown> = {
      zoom: 8,
      layerPath: "Outline",
      runs: [
        { x: 10, y: 12, length: 3, rgba: [33, 33, 92, 255] },
        { x: 11, y: 12, length: 1, rgba: [255, 240, 180, 255] },
      ],
      pixels: [
        [14, 12, 33, 33, 92, 255],
        [14, 12, 100, 120, 140, 255],
      ],
    };
    normalizeBespritedPaintOrPreviewArgs("besprited_paint", paintArgs);
    expect(paintArgs.zoom).toBeUndefined();
    expect(paintArgs.runs).toBeUndefined();
    expect(paintArgs.pixels).toEqual([
      { x: 14, y: 12, rgba: [100, 120, 140, 255] },
      { x: 10, y: 12, rgba: [33, 33, 92, 255] },
      { x: 11, y: 12, rgba: [255, 240, 180, 255] },
      { x: 12, y: 12, rgba: [33, 33, 92, 255] },
    ]);

    // Cross-batch same-layer deduplication (last batch wins, preventing worker "Duplicate pixel" errors)
    const multiBatchArgs: Record<string, unknown> = {
      zoom: 8,
      batches: [
        { layerPath: "Lookout Seams", rgba: [57, 65, 96, 255], pixels: [[22, 20], [23, 20], [24, 20]] },
        { layerPath: "Lookout Seams", rgba: [106, 132, 154, 255], pixels: [[22, 20], [23, 20]] },
        { layerPath: "Lookout Contour", rgba: [33, 33, 92, 255], pixels: [[22, 20]] },
      ],
    };
    normalizeBespritedPaintOrPreviewArgs("besprited_preview_patch", multiBatchArgs);
    expect(multiBatchArgs.batches).toEqual([
      { layerPath: "Lookout Seams", rgba: [57, 65, 96, 255], pixels: [[24, 20]] },
      { layerPath: "Lookout Seams", rgba: [106, 132, 154, 255], pixels: [[22, 20], [23, 20]] },
      { layerPath: "Lookout Contour", rgba: [33, 33, 92, 255], pixels: [[22, 20]] },
    ]);

    const doc = readAsepriteDocument(blank.asepriteBytes);
    const sim = simulatePreviewPatchCompositeRgba(doc, previewArgs);
    expect(sim.orderedPixels).toEqual([
      { x: 18, y: 9 },
      { x: 19, y: 10 },
    ]);
    const off = (9 * 64 + 18) * 4;
    expect([sim.afterRgba[off], sim.afterRgba[off + 1], sim.afterRgba[off + 2], sim.afterRgba[off + 3]]).toEqual([
      33, 33, 92, 255,
    ]);
  });

  it("routes besprited_capture to sandbox Besprited after pod restart, supports besprited_import_layer, and strips extra keys on previewId paint", async () => {
    const { normalizeBespritedPaintOrPreviewArgs } = await import(
      "../../server/authoring/core/tool-core"
    );
    const {
      applyImportLayerToAsepriteDocument,
      BESPRITED_LUA_MAX_PARAM_BYTES,
      buildBespritedImportLayerLuaPayload,
      buildBlankLayeredAsepriteBytes,
    } = await import(
      "../../server/authoring/sandbox-besprited-client"
    );
    const { readAsepriteDocument } = await import("../../lib/aseprite-codec");

    // Large high-color background import exceeds Besprited Lua param cap -> direct .aseprite codec import
    const bgWidth = 160;
    const bgHeight = 96;
    const noiseRgba = Buffer.alloc(bgWidth * bgHeight * 4);
    for (let i = 0; i < bgWidth * bgHeight; i++) {
      noiseRgba[i * 4] = (i * 37) & 255;
      noiseRgba[i * 4 + 1] = (i * 73) & 255;
      noiseRgba[i * 4 + 2] = (i * 113) & 255;
      noiseRgba[i * 4 + 3] = 255;
    }
    const noisePng = await sharp(noiseRgba, {
      raw: { width: bgWidth, height: bgHeight, channels: 4 },
    })
      .png()
      .toBuffer();
    const bigLuaPayload = await buildBespritedImportLayerLuaPayload(noisePng, {
      layerName: "Saloon flat — backstage",
      mode: "new_layer",
      x: 26,
      y: 104,
      targetWidth: 512,
      targetHeight: 288,
    });
    expect(JSON.stringify(bigLuaPayload.params).length).toBeGreaterThan(
      BESPRITED_LUA_MAX_PARAM_BYTES
    );
    const baseBg = buildBlankLayeredAsepriteBytes({ width: 512, height: 288, frames: 1 });
    const importedBg = await applyImportLayerToAsepriteDocument(baseBg.asepriteBytes, noisePng, {
      layerName: "Saloon flat — backstage",
      mode: "new_layer",
      x: 26,
      y: 104,
      targetWidth: 512,
      targetHeight: 288,
    });
    const decodedBg = readAsepriteDocument(importedBg.asepriteBytes);
    const addedLayerIdx = decodedBg.layers.findIndex((l) => l.name === "Saloon flat — backstage");
    expect(addedLayerIdx).toBeGreaterThanOrEqual(0);
    const addedCel = decodedBg.frames[0].cels.find((c) => c.layerIndex === addedLayerIdx);
    expect(addedCel?.x).toBe(26);
    expect(addedCel?.y).toBe(104);
    expect(addedCel?.width).toBe(bgWidth);
    expect(addedCel?.height).toBe(bgHeight);

    // Reviewed paint with previewId strips extraneous keys like deduplicate
    const reviewedPaint: Record<string, unknown> = {
      previewId: "preview-abc",
      expectedRevision: 1,
      deduplicate: "last",
      zoom: 8,
    };
    normalizeBespritedPaintOrPreviewArgs("besprited_paint", reviewedPaint);
    expect(reviewedPaint).toEqual({ previewId: "preview-abc", expectedRevision: 1 });

    // Lossless RLE Lua payload for besprited_import_layer (auto nearest-neighbor downscale 512x512 -> 64x64)
    const png8x = await sharp({
      create: { width: 512, height: 512, channels: 4, background: { r: 33, g: 33, b: 92, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const luaPayload = await buildBespritedImportLayerLuaPayload(png8x, {
      layerName: "Generated base",
      mode: "replace_layer",
      targetWidth: 64,
      targetHeight: 64,
    });
    expect(luaPayload.width).toBe(64);
    expect(luaPayload.height).toBe(64);
    expect(luaPayload.colorCount).toBe(1);
    expect(luaPayload.params.palette).toBe("21215cff");
    expect(luaPayload.params.rle).toBe("4096:1");

    const calls: Array<{ tool: string; filePath?: string; layerName?: string }> = [];
    const png1x1 = await sharp({
      create: { width: 8, height: 8, channels: 4, background: { r: 33, g: 33, b: 92, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const core = new SpellsourceToolCore({
      userSub: "restart-user",
      projectId: "restart-project",
      threadId: "restart-thread",
      gqlClient: {} as any,
      sandboxClient: {
        isKubernetesMode: () => true,
        callInPodBespritedMcp: jest.fn(async (params: any) => {
          const tool = params.toolName ?? params.tool ?? params.action;
          const filePath = params.workspaceFilePath ?? params.filePath;
          if (tool) {
            calls.push({
              tool,
              filePath,
              ...(params.toolArguments?.params?.layerName
                ? { layerName: params.toolArguments.params.layerName }
                : {}),
            });
          }
          if (tool === "besprited_status") {
            return {
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      open: true,
                      filePath: "/workspace/artifacts/alley_lookout_crouch_left.aseprite",
                    }),
                  },
                ],
                structuredContent: {
                  open: true,
                  filePath: "/workspace/artifacts/alley_lookout_crouch_left.aseprite",
                },
              },
              otelSpans: [],
            };
          }
          return {
            result: {
              content: [
                { type: "text", text: "8x composite" },
                { type: "image", mimeType: "image/png", data: png1x1.toString("base64") },
              ],
              structuredContent: { ok: true },
            },
            otelSpans: [],
          };
        }),
      } as any,
      quotaManager: {} as any,
      getHeadState: async () => ({
        headRevisionId: "rev-head",
        cardsMap: {},
        testsMap: {},
        generationContext: {
          nextSeriesIndex: 1,
          badges: {
            E2: {
              badge: "E2",
              sha256: "a".repeat(64),
              artUrl: "/api/authoring/uploads?owner=restart-user&name=e2.png",
              cardKey: "minion_alley_lookout",
              prompt: "alley lookout",
              seed: 1,
              modelUri: "flux3-pixel",
              createdAt: new Date().toISOString(),
            },
          },
        },
      }),
      onGenerationContextUpdated: jest.fn(),
    });

    // Cold pod: no prior besprited_open in activeSandboxAsepriteByCard!
    await core.editAsepriteAsset({
      cardKey: "minion_alley_lookout",
      operation: "besprited_status",
      opArguments: { connectWidget: false },
    });
    const cap = await core.editAsepriteAsset({
      cardKey: "minion_alley_lookout",
      operation: "besprited_capture",
      opArguments: { zoom: 8, connectWidget: false },
    });
    expect(calls.slice(0, 2)).toEqual([
      {
        tool: "besprited_status",
        filePath: "/workspace/artifacts/minion_alley_lookout.aseprite",
      },
      {
        tool: "besprited_capture",
        filePath: "/workspace/artifacts/alley_lookout_crouch_left.aseprite",
      },
    ]);
    expect(cap.structured).toMatchObject({
      kind: "data-bespritedMcp",
      operation: "besprited_capture",
      workspacePath: "/workspace/artifacts/alley_lookout_crouch_left.aseprite",
    });

    // art_ase_export_unity_sheet automatically resolves missing `path` from active sandbox file / filePath + camelCase args
    const artCalls: Array<{ toolName: string; arguments: Record<string, unknown> }> = [];
    const exportCore = new SpellsourceToolCore({
      userSub: "restart-user",
      projectId: "restart-project",
      threadId: "restart-thread",
      gqlClient: {} as any,
      sandboxClient: {
        isKubernetesMode: () => true,
        callInPodArtMcpTool: jest.fn(async (call: any) => {
          artCalls.push(call);
          return {
            name: "alley_lookout_crouch_left",
            frameCount: 1,
            inlineSpriteSheetSpec: {
              name: "alley_lookout_crouch_left",
              base64Png: png1x1.toString("base64"),
              gridCols: 1,
              gridRows: 1,
              pixelsPerUnit: 50,
            },
          };
        }),
      } as any,
      quotaManager: {} as any,
      getHeadState: async () => ({
        headRevisionId: "rev-head",
        cardsMap: {},
        testsMap: {},
        generationContext: { nextSeriesIndex: 0, badges: {} },
      }),
      onGenerationContextUpdated: jest.fn(),
    });
    const exported = await exportCore.editAsepriteAsset({
      cardKey: "minion_alley_lookout",
      operation: "art_ase_export_unity_sheet",
      opArguments: { gridCols: 2, ppu: 50 },
    });
    expect(artCalls).toHaveLength(1);
    expect(artCalls[0].arguments).toMatchObject({
      path: "/workspace/artifacts/alley_lookout_crouch_left.aseprite",
      workspace_root: "/workspace",
      grid_cols: 2,
      pixels_per_unit: 50,
    });
    expect(exported.media?.[0]?.mimeType).toBe("image/png");
  });

  test("besprited_open handles /workspace/artifacts/...png paths, besprited_save returns native 1x artHash, and upsert_cards accepts workspace PNG paths", async () => {
    const { parseWorkspaceArtPath } = await import("../../server/authoring/art-proposals");
    const { sanitizeSandboxAsepriteFilename } = await import(
      "../../server/authoring/sandbox-besprited-client"
    );
    const userFiles = await import("../../server/authoring/user-files");
    const s3Storage = await import("../../lib/s3-storage");
    const sharp = (await import("sharp")).default;

    expect(parseWorkspaceArtPath("sandbox:/workspace/artifacts/Webslinger-V/spell_spider_sense.png")).toEqual({
      kind: "artifact",
      relativePath: "Webslinger-V/spell_spider_sense.png",
    });
    expect(sanitizeSandboxAsepriteFilename("/workspace/artifacts/Webslinger-V/spell_spider_sense.png")).toBe(
      "spell_spider_sense.aseprite"
    );

    const png4x4 = await sharp({
      create: { width: 4, height: 4, channels: 4, background: { r: 220, g: 40, b: 60, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const artifacts = new Map<string, { bytes: Buffer; mediaType: string }>([
      ["Webslinger-V/spell_spider_sense.png", { bytes: png4x4, mediaType: "image/png" }],
    ]);
    const uploads = new Map<string, { bytes: Buffer; mediaType: string }>();

    const storeSpy = jest.spyOn(userFiles, "userUploadStore").mockImplementation(
      () =>
        ({
          put: async (fileName: string, content: Buffer) => {
            const hash = (await import("node:crypto"))
              .createHash("sha256")
              .update(content)
              .digest("hex");
            const safe = fileName.replace(/[^a-zA-Z0-9._-]+/g, "-");
            const name = `${hash}-${safe}`;
            uploads.set(name, { bytes: content, mediaType: "image/png" });
            return { name, mediaType: "image/png" };
          },
          get: async (name: string) => {
            const found = uploads.get(name);
            if (!found) throw new Error("missing upload");
            return found;
          },
          putNamedArtifact: async (exactName: string, bytes: Buffer, mediaType: string) => {
            artifacts.set(exactName, { bytes, mediaType });
            return { name: exactName, workspacePath: `/workspace/artifacts/${exactName}` };
          },
          getArtifact: async (exactName: string) => {
            const found = artifacts.get(exactName);
            if (!found) throw new Error(`missing artifact ${exactName}`);
            return found;
          },
          close: () => undefined,
        }) as any
    );
    const s3Spy = jest
      .spyOn(s3Storage, "storeContentAddressedArt")
      .mockResolvedValue({ key: "sha256/mock.png", sha256: "mock" } as any);

    const animationStore = jest.spyOn(s3Storage,"storeContentAddressedAseprite")
      .mockImplementation(async bytes => {
        const hash = createHash("sha256").update(bytes).digest("hex");
        return {sha256: hash, artUrl: `/art/${hash}.aseprite`, s3Key: `sha256/${hash}.aseprite`};
      });

    try {
      const mcpCalls: any[] = [];
      const core = new SpellsourceToolCore({
        userSub: "11111111-1111-4111-8111-111111111111",
        accessToken: "test-token",
        projectId: "proj-spider",
        threadId: "thread-spider",
        gqlClient: {
          publishedProjectCardKeys: async () => new Set(),
          listChatThreads: async () => [],
          commitProjectPatch: jest.fn(async (input: any) => ({
            ok: true,
            revision: {
              id: "rev-2",
              revisionNumber: 2,
              cardsMap: input.proposedCardsMap,
            },
          })),
        } as any,
        sandboxClient: {
          isKubernetesMode: () => true,
          callInPodBespritedMcp: jest.fn(async (req: any) => {
            mcpCalls.push(req);
            return {
              result: {
                content: [{ type: "text", text: `ok:${req.toolName}` }],
              },
            };
          }),
        } as any,
        quotaManager: {} as any,
        getHeadState: async () => ({
          ownerSub: "artist",
          headRevisionId: "rev-1",
          cardsMap: {
            spell_spider_sense: {
              cardKey: "spell_spider_sense",
              cardDesc: {
                id: "spell_spider_sense",
                name: "Spider-Sense",
                type: "SPELL",
                baseManaCost: 1,
                heroClass: "ANY",
                rarity: "COMMON",
                description: "Draw a card.",
                fileFormatVersion: 1,
              },
            } as any,
          },
          testsMap: {},
          generationContext: { nextSeriesIndex: 0, badges: {} },
        }),
        onGenerationContextUpdated: jest.fn(),
      });

      // 1. Opening a /workspace/artifacts/...png converts & seeds .aseprite cleanly
      const opened = await core.editAsepriteAsset({
        cardKey: "spell_spider_sense",
        operation: "besprited_open",
        opArguments: {
          filePath: "/workspace/artifacts/Webslinger-V/spell_spider_sense.png",
          exportPng: true,
          connectWidget: false,
        },
      });
      expect(mcpCalls[0].arguments.filePath).toBe("/workspace/artifacts/spell_spider_sense.aseprite");
      expect(mcpCalls[0].arguments.exportPng).toBeUndefined();
      expect(typeof mcpCalls[0].seedAsepriteBase64).toBe("string");
      expect((opened.structured as any).artHash).toMatch(/^[0-9a-f]{64}$/);
      expect((opened.structured as any).artUrl).toContain("/api/authoring/uploads?");

      // 2. Only the final save applies the native 1x PNG to this draft.
      expect(core.ctx.gqlClient.commitProjectPatch).not.toHaveBeenCalled();
      const saved = await core.editAsepriteAsset({
        cardKey: "spell_spider_sense",
        operation: "besprited_save",
        opArguments: { filePath: "/workspace/artifacts/spell_spider_sense.aseprite" },
      });
      expect((saved.structured as any).artHash).toMatch(/^[0-9a-f]{64}$/);
      expect(saved.structured).toMatchObject({revisionId:"rev-2", applied:[{cardKey:"spell_spider_sense", artSlot:"sprite"}]});
      expect(core.ctx.gqlClient.commitProjectPatch).toHaveBeenCalledWith(expect.objectContaining({
        proposedCardsMap:{spell_spider_sense:expect.objectContaining({artHash:saved.structured.artHash})},
      }));

      // An animation keeps the editable document and uses the animated asset at play time.
      const bytes = (await import("node:fs")).readFileSync("skills/spellsource-art/assets/spell_arcane_missile.aseprite");
      const animationHash = createHash("sha256").update(bytes).digest("hex");
      artifacts.set("spell_spider_sense.aseprite", {bytes, mediaType:"application/octet-stream"});
      const animated = await core.editAsepriteAsset({
        cardKey:"spell_spider_sense", operation:"besprited_save",
        opArguments:{filePath:"/workspace/artifacts/spell_spider_sense.aseprite"},
      });
      expect(animationStore).toHaveBeenCalledWith(bytes);
      const path = `/art/${animationHash}.aseprite`;
      expect(animated.structured.applied).toMatchObject([{source:path}]);
      expect(core.ctx.gqlClient.commitProjectPatch).toHaveBeenLastCalledWith(expect.objectContaining({
        proposedCardsMap:{spell_spider_sense:expect.objectContaining({
          artHash: animationHash, asepriteBase64:bytes.toString("base64"),
          cardDesc: expect.objectContaining({art: {sprite:{named:path}}}),
        })},
      }));

      // 3. upsert_cards directly assigns /workspace/artifacts/...png without "Artwork unavailable"
      const assigned = await core.upsertCards({
        summary: "Assign audited Spider-Sense PNG",
        cards: [
          {
            cardKey: "spell_spider_sense",
            assignBadgeOrArtHash: "/workspace/artifacts/Webslinger-V/spell_spider_sense.png",
          },
        ],
      });
      expect((assigned.structured as any).status).toBe("COMMITTED");
      expect(s3Spy).toHaveBeenCalled();
    } finally {
      animationStore.mockRestore();
      storeSpy.mockRestore();
      s3Spy.mockRestore();
    }
  });

  test("build_spell_vfx previewOnly renders real sandbox Unity filmstrip + metrics without committing a revision", async () => {
    const userFiles = await import("../../server/authoring/user-files");
    const sharp = (await import("sharp")).default;
    const fakeFilmstrip = await sharp({
      create: { width: 1024, height: 416, channels: 4, background: { r: 21, g: 24, b: 40, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const fakeWebp = await sharp({
      create: { width: 256, height: 192, channels: 4, background: { r: 21, g: 24, b: 40, alpha: 1 } },
    })
      .webp({ lossless: true })
      .toBuffer();

    const storeSpy = jest.spyOn(userFiles, "userUploadStore").mockImplementation(
      () =>
        ({
          put: async (fileName: string) => ({
            name: `${"d".repeat(64)}-${fileName}`,
            mediaType: fileName.endsWith(".webp") ? "image/webp" : "image/png",
          }),
          close: () => undefined,
        }) as any
    );

    const commitSpy = jest.fn();
    const renderVfxSpy = jest.fn(async () => ({
      ok: true,
      renderer: "unity-headless",
      width: 1024,
      height: 416,
      panelWidth: 256,
      panelHeight: 192,
      filmstripBase64Png: fakeFilmstrip.toString("base64"),
      animatedWebpBase64: fakeWebp.toString("base64"),
      metrics: {
        effectToActorSizeRatio: 0.88,
        texelToScreenRatio: 1.0,
        peakActiveParticles: 22,
        peakOccupiedPixels: 420,
        peakOccupiedPixelPct: 0.85,
        visibleFrames: 6,
        visibleFlightFrames: 4,
        apparentVelocityPxPerSec: 205,
        totalFlightTravelPx: 148,
        afterEndOccupiedPixels: 0,
        warnings: [],
      },
    }));

    try {
      const core = new SpellsourceToolCore({
        userSub: "11111111-1111-4111-8111-111111111111",
        accessToken: "tok",
        projectId: "proj-vfx",
        threadId: "thread-vfx",
        gqlClient: { commitProjectPatch: commitSpy } as any,
        sandboxClient: {
          isKubernetesMode: () => true,
          callInPodArtMcpTool: jest.fn(async () => ({
            embeddedAsepriteCount: 1,
            particleHierarchySpec: {
              schemaVersion: "1.0",
              effectCategory: "SpellVfx",
              root: { name: "spell_frost_bolt", children: [] },
              inlineTextures: [],
            },
            particleHierarchyJson: JSON.stringify({
              schemaVersion: "1.0",
              effectCategory: "SpellVfx",
              root: { name: "spell_frost_bolt", children: [] },
              inlineTextures: [],
            }),
          })),
          renderInPodVfxFilmstrip: renderVfxSpy,
        } as any,
        quotaManager: {} as any,
        getHeadState: async () => ({
          headRevisionId: "rev-1",
          cardsMap: {
            spell_frost_bolt: {
              cardKey: "spell_frost_bolt",
              cardDesc: {
                id: "spell_frost_bolt",
                name: "Frost Bolt",
                type: "SPELL",
                baseManaCost: 2,
                heroClass: "ANY",
                rarity: "COMMON",
                description: "Deal 3 damage.",
                fileFormatVersion: 1,
              },
            } as any,
          },
          testsMap: {},
          generationContext: { nextSeriesIndex: 0, badges: {} },
        }),
        onGenerationContextUpdated: jest.fn(),
      });

      const out = await core.buildSpellVfx({
        cardKey: "spell_frost_bolt",
        effectCategory: "PROJECTILE",
        durationSeconds: 0.8,
        colorStopsHex: ["#21215c", "#5996cd", "#e6ffff"],
        previewOnly: true,
      });

      expect(commitSpy).not.toHaveBeenCalled();
      expect(renderVfxSpy).toHaveBeenCalledTimes(1);
      expect((out.structured as any).kind).toBe("data-vfxPreview");
      expect((out.structured as any).vfxPreview.renderer).toBe("unity-headless");
      expect((out.structured as any).vfxPreview.metrics.visibleFlightFrames).toBe(4);
      expect((out.structured as any).vfxPreview.animatedUrl).toContain("spell_frost_bolt-vfx-preview.webp");
      expect(out.media?.[0]?.kind).toBe("vfx_preview");
      expect(out.media?.[0]?.width).toBe(1024);
    } finally {
      storeSpy.mockRestore();
    }
  });
});
