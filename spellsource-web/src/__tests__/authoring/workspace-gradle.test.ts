/** @jest-environment node */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { GenerationContextJson } from "../../lib/authoring-types";
import { toolActivity, activityDetail } from "../../lib/authoring-activity";
import {
  getStaticCanonicalToolDescriptors,
  SpellsourceToolCore,
} from "../../server/authoring/core/tool-core";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import {
  applyJavaWorkspaceImageVolumeToPodSpec,
  authoringSandboxTemplate,
  buildJavaWorkspaceImageVolumeSpec,
  JAVA_WORKSPACE_CHECKOUT_MOUNT_PATH,
  JAVA_WORKSPACE_MOUNT_PATH,
  JAVA_WORKSPACE_VOLUME_NAME,
  javaWorkspaceImageVolume,
  KubernetesAuthoringSandboxClient,
  projectSandboxName,
} from "../../server/authoring/k8s-sandbox-client";
import { AuthoringQuotaManager } from "../../server/authoring/quotas";
import { createAuthoringAgentTools } from "../../server/authoring/tools";
import {
  buildWorkspaceGradleRunner,
  workspaceGradleDescription,
  workspaceGradleInput,
  workspaceGradleRunner,
} from "../../server/authoring/workspace-gradle";
import { buildSpellsourceKubernetesSandbox } from "../../server/mastra/workspace";
import { SpellsourceMcpServer } from "../../server/mcp/server";

const offlineFetch = (async () => {
  throw new Error("ECONNREFUSED local offline test");
}) as unknown as typeof fetch;

function runPythonRunner(runner: string, payload: Record<string, unknown>) {
  const stdout = execFileSync("python3", ["-I", "-c", runner], {
    input: JSON.stringify(payload) + "\n",
    encoding: "utf8",
    timeout: 15_000,
  });
  return JSON.parse(stdout.trim()) as {
    available?: boolean;
    exitCode: number;
    timedOut: boolean;
    output: string;
    logPath: string;
    truncated: boolean;
  };
}

describe("workspace-gradle schema and Python runner", () => {
  it("validates Gradle task paths and optional test filters strictly", () => {
    expect(
      workspaceGradleInput.parse({
        tasks: ["help", ":spellsource-game:compileJava", ":spellsource-cards-git:test"],
        testFilter: "*AdvancedMechanicTests.testStealCard*",
      })
    ).toEqual({
      tasks: ["help", ":spellsource-game:compileJava", ":spellsource-cards-git:test"],
      testFilter: "*AdvancedMechanicTests.testStealCard*",
    });

    expect(() => workspaceGradleInput.parse({ tasks: [] })).toThrow();
    expect(() =>
      workspaceGradleInput.parse({
        tasks: ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9"],
      })
    ).toThrow();
    expect(() =>
      workspaceGradleInput.parse({ tasks: ["--init-script=/tmp/evil.gradle"] })
    ).toThrow();
    expect(() =>
      workspaceGradleInput.parse({ tasks: [":spellsource-game:test;id"] })
    ).toThrow();
    expect(() =>
      workspaceGradleInput.parse({
        tasks: [":spellsource-game:test"],
        testFilter: "Foo --offline",
      })
    ).toThrow();
    expect(workspaceGradleDescription).toContain("/workspace/java-project");
  });

  it("reports an actionable unavailable status cleanly when the offline Java workspace volume is unmounted", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ss-gradle-unmounted-"));
    try {
      const runner = buildWorkspaceGradleRunner({
        javaVolumeDir: path.join(tmpRoot, "missing-opt-spellsource-java"),
        workspaceDir: path.join(tmpRoot, "workspace"),
      });
      const res = runPythonRunner(runner, { tasks: ["help"] });
      expect(res.available).toBe(false);
      expect(res.exitCode).toBe(1);
      expect(res.timedOut).toBe(false);
      expect(res.truncated).toBe(false);
      expect(res.logPath).toBe("");
      expect(res.output).toContain("Offline Java workspace volume");
      expect(res.output).toContain("compile_card_script");
      expect(fs.existsSync(path.join(tmpRoot, "workspace", "artifacts", "gradle"))).toBe(false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("prepares the private checkout via prepare-workspace.sh and runs gradlew offline with build logs when mounted", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ss-gradle-mounted-"));
    try {
      const volumeDir = path.join(tmpRoot, "opt-spellsource-java");
      const workspaceDir = path.join(tmpRoot, "workspace");
      const checkoutDir = path.join(volumeDir, "checkout");
      fs.mkdirSync(path.join(checkoutDir, ".git", "info"), { recursive: true });
      fs.mkdirSync(path.join(volumeDir, "gradle-ro"), { recursive: true });
      fs.mkdirSync(
        path.join(volumeDir, "wrapper", "dists", "gradle-9.8.2-bin", "abc123", "gradle-9.8.2"),
        { recursive: true }
      );
      fs.mkdirSync(path.join(volumeDir, "tools", "bin"), { recursive: true });
      fs.writeFileSync(path.join(volumeDir, "revision"), "ba2590c3fe1048a29419bea464dc07db9d333a75\n");

      const repoJavaWorkspace = path.resolve(
        __dirname,
        "../../../../spellsource-authoring-sandbox/java-workspace"
      );
      for (const file of [
        "prepare-workspace.sh",
        "gradle.properties",
        "java-workspace.init.gradle",
      ]) {
        fs.copyFileSync(path.join(repoJavaWorkspace, file), path.join(volumeDir, file));
      }

      fs.writeFileSync(
        path.join(checkoutDir, "gradlew"),
        [
          "#!/bin/sh",
          "set -eu",
          'echo "ARGS:$*"',
          'echo "GRADLE_USER_HOME:$GRADLE_USER_HOME"',
          'echo "GRADLE_RO_DEP_CACHE:$GRADLE_RO_DEP_CACHE"',
          'echo "BUILD SUCCESSFUL in 1s"',
        ].join("\n"),
        { mode: 0o755 }
      );

      const runner = buildWorkspaceGradleRunner({
        javaVolumeDir: volumeDir,
        workspaceDir,
      });
      const res = runPythonRunner(runner, {
        tasks: [":spellsource-game:test"],
        testFilter: "*StealCardSpell*",
      });

      expect(res.available).toBe(true);
      expect(res.exitCode).toBe(0);
      expect(res.timedOut).toBe(false);
      expect(res.truncated).toBe(false);
      expect(res.output).toContain(
        "ARGS:--offline --no-daemon --max-workers=2 --console=plain :spellsource-game:test --tests *StealCardSpell*"
      );
      expect(res.output).toContain("BUILD SUCCESSFUL");
      expect(res.logPath.startsWith(path.join(workspaceDir, "artifacts", "gradle") + path.sep)).toBe(
        true
      );
      expect(fs.readFileSync(res.logPath, "utf8")).toContain("BUILD SUCCESSFUL");
      expect(
        fs
          .readFileSync(
            path.join(workspaceDir, "java-project", ".git", "spellsource-workspace-revision"),
            "utf8"
          )
          .trim()
      ).toBe("ba2590c3fe1048a29419bea464dc07db9d333a75");
      expect(
        fs.existsSync(
          path.join(workspaceDir, ".gradle", "init.d", "java-workspace.init.gradle")
        )
      ).toBe(true);

      // Default production runner hardcodes /opt/spellsource-java and /workspace
      expect(workspaceGradleRunner).toContain('"/opt/spellsource-java"');
      expect(workspaceGradleRunner).toContain('"/workspace"');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("KubernetesAuthoringSandboxClient Java workspace volume gating", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.JAVA_WORKSPACE_IMAGE_VOLUME;
    delete process.env.AUTHORING_SANDBOX_TEMPLATE;
    delete process.env.AUTHORING_JAVA_WORKSPACE_TEMPLATE;
    process.env.K8S_API_SERVER_URL = "https://k8s.cluster.local:6443";
    process.env.K8S_CONTROLLER_BEARER_TOKEN = "web-sa-jwt";
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    jest.restoreAllMocks();
  });

  it("attaches zero image volumes or extra mounts and degrades 100% gracefully when JAVA_WORKSPACE_IMAGE_VOLUME is unset", async () => {
    expect(javaWorkspaceImageVolume()).toBeNull();
    expect(buildJavaWorkspaceImageVolumeSpec()).toEqual({
      enabled: false,
      imageReference: null,
      volumes: [],
      volumeMounts: [],
    });

    process.env.AUTHORING_JAVA_WORKSPACE_TEMPLATE = "spellsource-authoring-sandbox-java";
    // Without JAVA_WORKSPACE_IMAGE_VOLUME enabled, default workspace template stays unchanged
    expect(authoringSandboxTemplate()).toBe("spellsource-authoring-sandbox-workspace");

    const basePodSpec = {
      containers: [
        {
          name: "worker",
          volumeMounts: [{ name: "workspace", mountPath: "/workspace" }],
        },
      ],
      volumes: [{ name: "workspace", emptyDir: { sizeLimit: "256Mi" } }],
    };
    const untouched = applyJavaWorkspaceImageVolumeToPodSpec(basePodSpec);
    expect(untouched).toEqual(basePodSpec);
    expect(untouched.volumes).toHaveLength(1);
    expect(untouched.containers[0].volumeMounts).toHaveLength(1);

    const subject = "2f528a63-3080-4fa4-8593-c0931188c335";
    const projectId = "proj-no-java-vol";
    const k8sSandbox = buildSpellsourceKubernetesSandbox({ userSub: subject, projectId });
    const k8sSandboxInternal = k8sSandbox as unknown as {
      _extraVolumeMounts: unknown[];
      _templateName: string;
    };
    expect(k8sSandboxInternal._extraVolumeMounts).toEqual([]);
    expect(k8sSandboxInternal._templateName).toBe("spellsource-authoring-sandbox-workspace");

    const client = new KubernetesAuthoringSandboxClient({ userSub: subject, projectId });
    const createdClaims: Array<{ spec: Record<string, unknown> }> = [];
    jest
      .spyOn(
        client as unknown as {
          k8sHttpsJson: (req: {
            url: string;
            method: string;
            body?: { spec: Record<string, unknown> };
          }) => Promise<unknown>;
        },
        "k8sHttpsJson"
      )
      .mockImplementation(async (req) => {
        const parsed = new URL(req.url);
        if (req.method === "POST" && req.body) {
          createdClaims.push(req.body);
          return req.body;
        }
        if (parsed.pathname.includes("/sandboxclaims/")) {
          if (createdClaims.length === 0) {
            const { KubernetesApiError } = await import("../../server/authoring/k8s-sandbox-client");
            throw new KubernetesApiError(404, "NotFound");
          }
          return {
            ...createdClaims[0],
            status: {
              sandbox: { name: "sbx-1" },
              conditions: [{ type: "Ready", status: "True" }],
            },
          };
        }
        return {
          metadata: { annotations: { "agents.x-k8s.io/pod-name": "pod-sbx-1" } },
        };
      });

    const execCalls: Array<{ cmd: string[]; stdinLine: string; timeoutMs?: number }> = [];
    jest
      .spyOn(
        client as unknown as {
          execInSandboxPod: (
            ns: string,
            pod: string,
            tok: string,
            cmd: string[],
            stdinLine: string,
            timeoutMs?: number
          ) => Promise<string>;
        },
        "execInSandboxPod"
      )
      .mockImplementation(async (_ns, _pod, _tok, cmd, stdinLine, timeoutMs) => {
        execCalls.push({ cmd, stdinLine, timeoutMs });
        if (cmd[0] === "/usr/local/bin/sandbox-runner-cli") {
          return JSON.stringify({
            ok: true,
            cards: [{ cardId: "spell_spark", valid: true, errors: [], jitCompiledNodes: 2 }],
            smokeGamesPlayed: 3,
            smokeErrors: [],
          });
        }
        return JSON.stringify({
          available: false,
          exitCode: 1,
          timedOut: false,
          output:
            "Offline Java workspace volume (/opt/spellsource-java) is not mounted in this sandbox pod. Use compile_card_script or validate_and_test_cards for in-sandbox Java/Groovy compilation and tests.",
          logPath: "",
          truncated: false,
        });
      });

    // Standard card authoring tools succeed cleanly on the unmounted sandbox
    const validation = await client.validateAndTestCards({
      cardsMap: {
        spell_spark: {
          cardKey: "spell_spark",
          cardDesc: {
            name: "Spark",
            type: "SPELL",
            heroClass: "BLUE",
            rarity: "COMMON",
            baseManaCost: 1,
            description: "Deal 2 damage.",
            targetSelection: "ANY",
            spell: { class: "DamageSpell", value: 2 },
            collectible: true,
            set: "CUSTOM",
            fileFormatVersion: 1,
          },
        },
      },
    });
    expect(validation.status).toBe("PASSED");
    expect(createdClaims).toHaveLength(1);
    expect(createdClaims[0].spec).toEqual({
      sandboxTemplateRef: { name: "spellsource-authoring-sandbox-workspace" },
      additionalPodMetadata: expect.any(Object),
      lifecycle: expect.any(Object),
    });
    expect(createdClaims[0].spec.podTemplate).toBeUndefined();
    expect(createdClaims[0].spec.volumes).toBeUndefined();

    // Gradle tool detects unmounted volume gracefully with 260s exec timeout
    const gradleOut = await client.runWorkspaceGradle({ tasks: ["help"] });
    expect(gradleOut.available).toBe(false);
    expect(gradleOut.exitCode).toBe(1);
    expect(execCalls[1].timeoutMs).toBe(260_000);
  });

  it("attaches Kubernetes OCI image volume and read-only mounts only when JAVA_WORKSPACE_IMAGE_VOLUME is configured", async () => {
    const ociRef =
      "harbor.appmana.com/appmana/spellsource-java-workspace:ba2590c3f@sha256:" + "a".repeat(64);
    process.env.JAVA_WORKSPACE_IMAGE_VOLUME = `  ${ociRef}  `;
    process.env.AUTHORING_JAVA_WORKSPACE_TEMPLATE = "spellsource-authoring-sandbox-java";

    expect(javaWorkspaceImageVolume()).toBe(ociRef);
    expect(authoringSandboxTemplate()).toBe("spellsource-authoring-sandbox-java");

    const spec = buildJavaWorkspaceImageVolumeSpec();
    expect(spec).toEqual({
      enabled: true,
      imageReference: ociRef,
      volumes: [
        {
          name: JAVA_WORKSPACE_VOLUME_NAME,
          image: {
            reference: ociRef,
            pullPolicy: "IfNotPresent",
          },
        },
      ],
      volumeMounts: [
        {
          name: JAVA_WORKSPACE_VOLUME_NAME,
          mountPath: JAVA_WORKSPACE_MOUNT_PATH,
          readOnly: true,
        },
        {
          name: JAVA_WORKSPACE_VOLUME_NAME,
          mountPath: JAVA_WORKSPACE_CHECKOUT_MOUNT_PATH,
          subPath: "checkout",
          readOnly: true,
        },
      ],
    });

    const basePodSpec = {
      containers: [
        {
          name: "worker",
          volumeMounts: [{ name: "workspace", mountPath: "/workspace" }],
        },
      ],
      volumes: [{ name: "workspace", emptyDir: { sizeLimit: "2Gi" } }],
    };
    const withJavaVol = applyJavaWorkspaceImageVolumeToPodSpec(basePodSpec);
    // Original object is not mutated
    expect(basePodSpec.volumes).toHaveLength(1);
    expect(withJavaVol.volumes).toHaveLength(2);
    expect(withJavaVol.volumes[1]).toEqual({
      name: "java-workspace",
      image: { reference: ociRef, pullPolicy: "IfNotPresent" },
    });
    expect(withJavaVol.containers[0].volumeMounts).toEqual([
      { name: "workspace", mountPath: "/workspace" },
      { name: "java-workspace", mountPath: "/opt/spellsource-java", readOnly: true },
      {
        name: "java-workspace",
        mountPath: "/workspace/spellsource",
        subPath: "checkout",
        readOnly: true,
      },
    ]);
    // Idempotent when applied again
    expect(applyJavaWorkspaceImageVolumeToPodSpec(withJavaVol)).toEqual(withJavaVol);

    const subject = "2f528a63-3080-4fa4-8593-c0931188c335";
    const projectId = "proj-with-java-vol";
    const k8sSandbox = buildSpellsourceKubernetesSandbox({ userSub: subject, projectId });
    const k8sSandboxInternal = k8sSandbox as unknown as {
      _extraVolumeMounts: unknown[];
      _templateName: string;
    };
    expect(k8sSandboxInternal._templateName).toBe("spellsource-authoring-sandbox-java");
    expect(k8sSandboxInternal._extraVolumeMounts).toEqual(spec.volumeMounts);

    // Rejects non-Kubernetes local calls cleanly
    delete process.env.KUBERNETES_SERVICE_HOST;
    delete process.env.K8S_API_SERVER_URL;
    delete process.env.K8S_CONTROLLER_BEARER_TOKEN;
    delete process.env.AUTHORING_REQUIRE_K8S_SANDBOX;
    const localClient = new KubernetesAuthoringSandboxClient({
      userSub: subject,
      projectId: projectSandboxName(subject, projectId),
    });
    await expect(localClient.runWorkspaceGradle({ tasks: ["help"] })).rejects.toThrow(
      /tenant coding workspace is required/
    );
  });
});

describe("SpellsourceToolCore, createAuthoringAgentTools, and MCP registration for run_workspace_gradle", () => {
  it("registers run_workspace_gradle in alphabetical order across static descriptors, tool core, AI SDK tools, activity labels, and MCP", async () => {
    const gqlClient = new AuthoringGraphQLDataClient(
      { userSub: "gradle-designer", accessToken: "" },
      { fetchImpl: offlineFetch }
    );
    const project = await gqlClient.createProject({
      title: "Gradle Workspace Test",
      scope: "SINGLE_CARD",
    });
    const thread = await gqlClient.ensureChatThread(project.id);
    let generationContext: GenerationContextJson = thread.generationContextJson;

    const sandboxClient = new KubernetesAuthoringSandboxClient({
      userSub: "gradle-designer",
      projectId: project.id,
    });
    const gradleSpy = jest.spyOn(sandboxClient, "runWorkspaceGradle");

    const ctx = {
      userSub: "gradle-designer",
      projectId: project.id,
      threadId: thread.id,
      gqlClient,
      sandboxClient,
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
      onGenerationContextUpdated: async (next: GenerationContextJson) => {
        generationContext = next;
      },
    };

    const core = new SpellsourceToolCore(ctx);
    const canonical = core.getCanonicalToolDescriptors();
    const staticDescriptors = getStaticCanonicalToolDescriptors();

    expect(canonical.map((d) => d.name)).toContain("run_workspace_gradle");
    expect(canonical.map((d) => d.name)).toEqual([...canonical.map((d) => d.name)].sort());
    expect([...staticDescriptors.map((d) => d.name)].sort()).toEqual(
      canonical.map((d) => d.name)
    );

    const agentTools = createAuthoringAgentTools(ctx);
    const toolKeys = Object.keys(agentTools);
    expect(toolKeys).toContain("run_workspace_gradle");
    expect(toolKeys).toEqual([...toolKeys].sort());

    const act = toolActivity("run_workspace_gradle");
    expect(act).toBeDefined();
    expect(activityDetail(act!, { tasks: [":spellsource-game:compileJava"] })).toBe(
      ":spellsource-game:compileJava"
    );

    // 1. Mounted success path
    gradleSpy.mockResolvedValueOnce({
      available: true,
      exitCode: 0,
      timedOut: false,
      output: "BUILD SUCCESSFUL in 2s\n",
      logPath: "/workspace/artifacts/gradle/build-1.log",
      truncated: false,
    });
    const okOut = await agentTools.run_workspace_gradle.execute!(
      { tasks: [":spellsource-game:compileJava"] },
      { toolCallId: "tc-1", messages: [], context: {} }
    );
    expect(okOut).toMatchObject({
      summaryText: "Gradle build completed.",
      available: true,
      exitCode: 0,
      logPath: "/workspace/artifacts/gradle/build-1.log",
    });

    // 2. Unmounted graceful degradation path
    gradleSpy.mockResolvedValueOnce({
      available: false,
      exitCode: 1,
      timedOut: false,
      output:
        "Offline Java workspace volume (/opt/spellsource-java) is not mounted in this sandbox pod.",
      logPath: "",
      truncated: false,
    });
    const unmountedOut = await agentTools.run_workspace_gradle.execute!(
      { tasks: ["help"] },
      { toolCallId: "tc-2", messages: [], context: {} }
    );
    expect(unmountedOut).toMatchObject({
      summaryText: expect.stringContaining("not mounted"),
      available: false,
      exitCode: 1,
    });

    // 3. MCP tools/list includes run_workspace_gradle
    const mcp = new SpellsourceMcpServer({
      userSub: "gradle-designer",
      gqlClient,
    });
    const listResp = (await mcp.handlePayload({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/list",
    })) as { result: { tools: Array<{ name: string }> } };
    expect(listResp.result.tools.map((t) => t.name)).toContain("run_workspace_gradle");
  });
});
