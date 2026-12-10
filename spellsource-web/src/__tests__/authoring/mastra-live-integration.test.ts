/**
 * @jest-environment node
 *
 * Real end-to-end integration tests (zero mocks for K8s sandbox, PodFilesystem,
 * SandboxRunnerDaemon JVM, skill activation, and Mastra Agent.stream LLM loop):
 * 1. Mints a narrow TokenRequest for `ServiceAccount/spellsource-authoring-web`
 *    (testing the exact production RBAC in `spellsource-users`, not cluster-admin).
 * 2. Boots a real `ws-...` SandboxClaim pod in `spellsource-users` via
 *    `@appmana-public/mastra-provider-kubernetes` (`KubernetesSandbox.start()`),
 *    exercises `PodFilesystem` read/write on `/workspace`, verifies Calico
 *    zero-egress isolation, and runs real JVM `CardValidation` + `DescBytecodeCompiler`
 *    + Groovy `TestBase.runGym` assertions on that same pod.
 * 3. Streams a real multi-step Mastra `Agent.stream()` -> `toAISdkStream(v7)` LLM
 *    turn activating `custom-mechanic-and-card` (`skill` + `skill_read`), calling
 *    `upsert_cards`, and running `validate_and_test_cards` on the live pod in
 *    `spellsource-users`.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createOpenAI } from "@ai-sdk/openai";
import { PodFilesystem } from "@appmana-public/mastra-provider-kubernetes";
import { toAISdkStream } from "@mastra/ai-sdk";
import type { MastraLanguageModel, ToolsInput } from "@mastra/core/agent";
import type { GenerationContextJson } from "../../lib/authoring-types";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import {
  KubernetesAuthoringSandboxClient,
  projectSandboxName,
} from "../../server/authoring/k8s-sandbox-client";
import { AuthoringQuotaManager } from "../../server/authoring/quotas";
import { createAuthoringAgentTools } from "../../server/authoring/tools";
import {
  buildAuthoringRequestContext,
  buildSpellsourceKubernetesSandbox,
  createSpellsourceMastraBundle,
  resetSpellsourceMastraForTests,
} from "../../server/mastra";

jest.setTimeout(240_000);

interface LiveClusterCredentials {
  apiServerUrl: string;
  caCertPath: string;
  bearerToken: string;
  kubeconfigPath: string;
  openAiApiKey?: string;
  cleanup: () => void;
}

function tryBootstrapLiveClusterCredentials(): LiveClusterCredentials | null {
  try {
    const canCreate = execFileSync(
      "kubectl",
      [
        "auth",
        "can-i",
        "create",
        "sandboxclaims.extensions.agents.x-k8s.io",
        "-n",
        "spellsource-users",
      ],
      { encoding: "utf8", timeout: 8_000, stdio: ["ignore", "pipe", "ignore"] }
    ).trim();
    if (canCreate !== "yes") {
      return null;
    }

    // Mint a real short-lived token for ServiceAccount/spellsource-authoring-web (-n spellsource)
    // so we test the exact narrow production RBAC RoleBinding in spellsource-users!
    const saToken = execFileSync(
      "kubectl",
      [
        "create",
        "token",
        "spellsource-authoring-web",
        "-n",
        "spellsource",
        "--duration=600s",
      ],
      { encoding: "utf8", timeout: 8_000 }
    ).trim();

    const rawConfigJson = execFileSync(
      "kubectl",
      ["config", "view", "--raw", "--minify", "-o", "json"],
      { encoding: "utf8", timeout: 8_000 }
    );
    const parsedConfig = JSON.parse(rawConfigJson) as {
      clusters?: Array<{
        name: string;
        cluster: {
          server: string;
          "certificate-authority-data"?: string;
          "certificate-authority"?: string;
        };
      }>;
    };
    const clusterEntry = parsedConfig.clusters?.[0]?.cluster;
    if (!clusterEntry?.server) {
      return null;
    }

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "spellsource-mastra-live-k8s-"));
    const caCertPath = path.join(tempDir, "ca.crt");
    let caBase64 = clusterEntry["certificate-authority-data"] ?? "";
    if (!caBase64 && clusterEntry["certificate-authority"]) {
      const pem = fs.readFileSync(clusterEntry["certificate-authority"]);
      fs.writeFileSync(caCertPath, pem);
      caBase64 = pem.toString("base64");
    } else if (caBase64) {
      fs.writeFileSync(caCertPath, Buffer.from(caBase64, "base64"));
    }

    const narrowKubeconfig = {
      apiVersion: "v1",
      kind: "Config",
      clusters: [
        {
          name: "live-cluster",
          cluster: {
            server: clusterEntry.server,
            ...(caBase64 ? { "certificate-authority-data": caBase64 } : {}),
          },
        },
      ],
      users: [
        {
          name: "spellsource-authoring-web",
          user: {
            token: saToken,
          },
        },
      ],
      contexts: [
        {
          name: "spellsource-web-sa",
          context: {
            cluster: "live-cluster",
            user: "spellsource-authoring-web",
            namespace: "spellsource-users",
          },
        },
      ],
      "current-context": "spellsource-web-sa",
    };
    const kubeconfigPath = path.join(tempDir, "kubeconfig.json");
    fs.writeFileSync(kubeconfigPath, JSON.stringify(narrowKubeconfig, null, 2), {
      mode: 0o600,
    });

    let openAiApiKey = process.env.OPENAI_API_KEY?.trim();
    if (!openAiApiKey) {
      try {
        const b64Key = execFileSync(
          "kubectl",
          [
            "get",
            "secret",
            "spellsource-llm-credentials",
            "-n",
            "spellsource",
            "-o",
            "jsonpath={.data.OPENAI_API_KEY}",
          ],
          { encoding: "utf8", timeout: 8_000, stdio: ["ignore", "pipe", "ignore"] }
        ).trim();
        if (b64Key) {
          openAiApiKey = Buffer.from(b64Key, "base64").toString("utf8").trim();
        }
      } catch {
        // Optional if running without secret read access
      }
    }

    return {
      apiServerUrl: clusterEntry.server,
      caCertPath,
      bearerToken: saToken,
      kubeconfigPath,
      openAiApiKey,
      cleanup: () => {
        fs.rmSync(tempDir, { recursive: true, force: true });
      },
    };
  } catch {
    return null;
  }
}

const liveCreds = tryBootstrapLiveClusterCredentials();
const describeLive = liveCreds ? describe : describe.skip;

describeLive(
  "LIVE Integration: spellsource-users KubernetesSandbox + PodFilesystem + JDK 25 runGym + Mastra LLM Agent.stream",
  () => {
    const savedEnv = { ...process.env };

    beforeEach(() => {
      process.env.K8S_API_SERVER_URL = liveCreds!.apiServerUrl;
      process.env.K8S_CA_CERT_PATH = liveCreds!.caCertPath;
      process.env.K8S_CONTROLLER_BEARER_TOKEN = liveCreds!.bearerToken;
      process.env.MASTRA_K8S_KUBECONFIG_PATH = liveCreds!.kubeconfigPath;
      process.env.AUTHORING_REQUIRE_K8S_SANDBOX = "true";
    });

    afterEach(() => {
      process.env = { ...savedEnv };
      resetSpellsourceMastraForTests();
    });

    afterAll(() => {
      liveCreds?.cleanup();
    });

    it("provisions a real SandboxClaim pod in spellsource-users using ServiceAccount/spellsource-authoring-web, writes/reads /workspace via PodFilesystem, enforces zero-egress, and executes real JVM Groovy TestBase.runGym", async () => {
      const nonce = randomUUID().slice(0, 8);
      const userSub = `live-int-user-${nonce}`;
      const projectId = `live-proj-${nonce}`;

      const k8sSandbox = buildSpellsourceKubernetesSandbox({
        userSub,
        projectId,
        kubeconfigPath: liveCreds!.kubeconfigPath,
      });

      expect(k8sSandbox.sandboxName).toBe(projectSandboxName(userSub, projectId));

      try {
        // 1. Real SandboxClaim -> Sandbox -> Pod creation in spellsource-users
        await k8sSandbox.start();
        expect(k8sSandbox.podName).toBeTruthy();

        // 2. Real PodFilesystem file I/O inside /workspace and /workspace/art on readOnlyRootFilesystem: true
        const podFs = new PodFilesystem(k8sSandbox);
        await podFs.writeFile(
          "/workspace/live-test.json",
          JSON.stringify({ ok: true, nonce, workspace: k8sSandbox.id })
        );
        await podFs.writeFile("/workspace/art/sprite-note.txt", "50-PPU bottom-center pivot");

        const entries = await podFs.readdir("/workspace");
        expect(entries.map((e) => e.name)).toEqual(
          expect.arrayContaining(["live-test.json", "art"])
        );

        const readBack = await podFs.readFile("/workspace/live-test.json", {
          encoding: "utf8",
        });
        expect(JSON.parse(String(readBack))).toEqual({
          ok: true,
          nonce,
          workspace: k8sSandbox.id,
        });

        // 3. Real JDK 25 execution via Mastra KubernetesSandbox.executeCommand
        const javaCheck = await k8sSandbox.executeCommand("java", ["-version"]);
        expect(javaCheck.success).toBe(true);
        expect(javaCheck.stdout).toMatch(/25|openjdk/i);

        // 4. Verify real Calico zero-egress network isolation inside spellsource-users
        const egressAttempt = await k8sSandbox.executeCommand(
          "python3",
          [
            "-c",
            "import urllib.request; urllib.request.urlopen('https://1.1.1.1', timeout=2)",
          ],
          { timeout: 10_000 }
        );
        expect(egressAttempt.success).toBe(false);

        // 5. Verify KubernetesAuthoringSandboxClient shares the exact same ws-... pod
        //    and compiles + runs a real Groovy TestBase.runGym card assertion in the warm JVM daemon!
        const authoringSandbox = new KubernetesAuthoringSandboxClient({
          userSub,
          projectId,
        });
        const report = await authoringSandbox.validateAndTestCards({
          fuzzGames: 3,
          cardsMap: {
            minion_cinderplate_sentinel: {
              cardKey: "minion_cinderplate_sentinel",
              cardDesc: {
                name: "Cinderplate Sentinel",
                baseManaCost: 4,
                type: "MINION",
                heroClass: "RUST",
                baseAttack: 3,
                baseHp: 5,
                rarity: "RARE",
                description: "Guard. Aftermath: Gain 4 Armor.",
                deathrattle: {
                  class: "BuffSpell",
                  target: "FRIENDLY_HERO",
                  armorBonus: 4,
                },
                attributes: {
                  TAUNT: true,
                  DEATHRATTLES: true,
                },
                collectible: true,
                set: "CUSTOM",
                fileFormatVersion: 1,
              },
            },
          },
          testsMap: {
            CinderplateSentinelGymTest: {
              testKey: "CinderplateSentinelGymTest",
              language: "GROOVY",
              source: `
                runGym { context, player, opponent ->
                  def sentinel = playMinionCard(context, player, 'minion_cinderplate_sentinel')
                  assert player.hero.armor == 0
                  destroy(context, sentinel)
                  assert player.hero.armor == 4
                }
              `,
            },
          },
        });

        expect(report.sandboxBackend).toBe("kubernetes-agent-sandbox");
        expect(report.status).toBe("PASSED");
        expect(report.cardResults.minion_cinderplate_sentinel?.validSchema).toBe(true);
        expect(report.cardResults.minion_cinderplate_sentinel?.jitCompiled).toBe(true);
        expect(report.cardResults.minion_cinderplate_sentinel?.fuzzGamesPlayed).toBe(3);
        expect(
          report.testAssertions.some(
            (t) =>
              t.name.includes("CinderplateSentinelGymTest") && t.passed === true
          )
        ).toBe(true);
      } finally {
        await k8sSandbox.destroy();
      }
    });

    it("streams a real multi-step Mastra Agent.stream() -> toAISdkStream(v7) turn where a live LLM loads custom-mechanic-and-card via skill + skill_read, upserts a card into live GraphQL/CNPG RLS Postgres, and validates it on the real spellsource-users pod", async () => {
      if (!liveCreds?.openAiApiKey) {
        return;
      }

      // Mint a real Keycloak user + Bearer JWT against live https://graphql.spellsource.com/graphql (ZERO mocks!)
      const graphqlUrl =
        process.env.GRAPHQL_HOST?.trim() || "https://graphql.spellsource.com/graphql";
      process.env.GRAPHQL_HOST = graphqlUrl;

      let userSub = "";
      let accessToken = "";
      let email = "";
      for (let attempt = 1; attempt <= 4; attempt++) {
        const nonce = randomUUID().replace(/-/g, "").slice(0, 12);
        email = `mastra-live-${nonce}@spellsource.com`;
        const acctRes = await fetch(graphqlUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: `mutation CreateLiveMastraIntegrationUser($input: CreateAccountInput!) {
              createAccount(input: $input) {
                userEntity { id username }
                accessToken { token }
              }
            }`,
            variables: {
              input: {
                email,
                username: `MastraInt${nonce}`,
                password: `Pw!${nonce}99`,
                decks: true,
                guest: true,
              },
            },
          }),
        });
        if (acctRes.ok) {
          const acctJson = (await acctRes.json()) as {
            data?: {
              createAccount?: {
                userEntity: { id: string };
                accessToken: { token: string };
              };
            };
          };
          if (acctJson.data?.createAccount?.accessToken?.token) {
            userSub = acctJson.data.createAccount.userEntity.id;
            accessToken = acctJson.data.createAccount.accessToken.token;
            break;
          }
        }
      }
      expect(userSub).toBeTruthy();
      expect(accessToken).toBeTruthy();

      const gqlClient = new AuthoringGraphQLDataClient({
        userSub,
        accessToken,
        email,
      }, {endpoint: graphqlUrl});
      const project = await gqlClient.createProject({
        title: "Live Mastra Skill + CNPG RLS + K8s Sandbox Turn",
        scope: "SINGLE_CARD",
      });
      const thread = await gqlClient.ensureChatThread(project.id);
      let generationContext: GenerationContextJson = thread.generationContextJson;

      const k8sSandboxForCleanup = buildSpellsourceKubernetesSandbox({
        userSub,
        projectId: project.id,
        kubeconfigPath: liveCreds.kubeconfigPath,
      });

      try {
        const tools = createAuthoringAgentTools({
          userSub,
          projectId: project.id,
          threadId: thread.id,
          gqlClient,
          sandboxClient: new KubernetesAuthoringSandboxClient({
            userSub,
            projectId: project.id,
          }),
          quotaManager: new AuthoringQuotaManager({}, { forceInMemory: true }),
          getHeadState: async () => {
            const latest = (await gqlClient.getProject(project.id))!;
            return {
              headRevisionId: latest.headRevisionId,
              cardsMap: latest.headRevision?.cardsMap ?? {},
              encounterSpec: latest.headRevision?.encounterSpec ?? null,
              testsMap: latest.headRevision?.testsMap ?? {},
              generationContext,
            };
          },
          onGenerationContextUpdated: async (next) => {
            generationContext = next;
          },
        });

        const openai = createOpenAI({ apiKey: liveCreds.openAiApiKey });
        const liveModel = openai("gpt-6.2-sol") as unknown as MastraLanguageModel;

        const bundle = createSpellsourceMastraBundle({ forceKubernetes: true });
        await bundle.workspace.init();

        const requestContext = buildAuthoringRequestContext({
          userSub,
          projectId: project.id,
          threadId: thread.id,
          model: liveModel,
          tools: tools as unknown as ToolsInput,
        });

        const observedToolCalls: string[] = [];
        const observedToolResults: Array<{ toolName: string; result: unknown }> = [];

        const mastraStream = await bundle.agent.stream(
          [
            {
              role: "user",
              content:
                'Execute these 4 steps in order right now: (1) Call the `skill` tool to load "custom-mechanic-and-card". (2) Call `skill_read` on skillName "custom-mechanic-and-card" and path "references/spelldesc-cookbook.md". (3) Call `upsert_cards` to create cardKey "minion_slag_warden" ("Slag Warden", 4-mana 3/5 RUST RARE MINION, "Guard. Aftermath: Gain 4 Armor.", with unwrapped deathrattle BuffSpell armorBonus 4 on FRIENDLY_HERO and attributes TAUNT + DEATHRATTLES). (4) Call `validate_and_test_cards` with fuzzGames 2 to verify it compiles and passes in the sandbox, then summarize the result in one sentence.',
            },
          ],
          {
            requestContext,
            maxSteps: 10,
            providerOptions: {openai: {reasoningEffort: "medium"}},
            onStepFinish: (step) => {
              for (const tc of step.toolCalls ?? []) {
                observedToolCalls.push(tc.payload.toolName);
              }
              for (const tr of step.toolResults ?? []) {
                observedToolResults.push({
                  toolName: tr.payload.toolName,
                  result: tr.payload.result,
                });
              }
            },
          }
        );

        const uiStream = toAISdkStream(mastraStream, {
          from: "agent",
          version: "v7",
        });
        const uiChunks: Array<{ type?: string }> = [];
        const reader = (uiStream as unknown as ReadableStream<{ type?: string }>).getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          uiChunks.push(value);
        }

        // Verify real AI SDK v7 UIMessage chunks streamed end-to-end
        expect(uiChunks.some((c) => c.type === "finish")).toBe(true);
        expect(uiChunks.some((c) => c.type === "text-delta")).toBe(true);

        // Verify the real LLM invoked Mastra's built-in `skill` + `skill_read` AND Spellsource tools
        expect(observedToolCalls).toContain("skill");
        expect(observedToolCalls).toContain("skill_read");
        expect(observedToolCalls).toContain("upsert_cards");
        expect(observedToolCalls).toContain("validate_and_test_cards");

        // Verify the card was actually persisted onto the project revision
        const updatedProject = await gqlClient.getProject(project.id);
        const savedCard = updatedProject?.headRevision?.cardsMap?.minion_slag_warden?.cardDesc;
        expect(savedCard?.name).toBe("Slag Warden");
        expect(savedCard?.attributes?.TAUNT).toBe(true);
        expect(savedCard?.attributes?.DEATHRATTLES).toBe(true);

        // Verify validate_and_test_cards actually executed inside the real spellsource-users K8s pod!
        const validateResult = [...observedToolResults].reverse().find(
          (r) => r.toolName === "validate_and_test_cards"
        )?.result as
          | {
              report?: { status?: string; sandboxBackend?: string };
              status?: string;
              sandboxBackend?: string;
            }
          | undefined;
        const actualBackend =
          validateResult?.report?.sandboxBackend ?? validateResult?.sandboxBackend;
        const actualStatus =
          validateResult?.report?.status ?? validateResult?.status;
        expect(actualBackend).toBe("kubernetes-agent-sandbox");
        expect(actualStatus).toBe("PASSED");
      } finally {
        await k8sSandboxForCleanup.destroy().catch(() => undefined);
      }
    });
  }
);
