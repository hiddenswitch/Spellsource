/** @jest-environment node */
import { posix } from "node:path";
import { graphql } from "graphql";
import { RequestContext } from "@mastra/core/request-context";
import { createSkillTools } from "@mastra/core/workspace";
import type { GenerationContextJson } from "../../lib/authoring-types";
import { editorActions } from "../../lib/besprited-operations";
import { editAsepriteInputSchema } from "../../server/authoring/core/tool-core";
import { createAuthoringAgentGraphQLSchema } from "../../server/authoring/graphql-subgraph";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import {
  KubernetesAuthoringSandboxClient,
  projectSandboxName,
  projectWorkspaceId,
  sandboxOwnerHash,
} from "../../server/authoring/k8s-sandbox-client";
import { AuthoringQuotaManager } from "../../server/authoring/quotas";
import { runComfyDescription } from "../../server/authoring/comfy-tools";
import { AUTHORING_SYSTEM_PROMPT, createAuthoringAgentTools } from "../../server/authoring/tools";
import {
  buildAuthoringRequestContext,
  buildSpellsourceKubernetesSandbox,
  createSpellsourceMastraBundle,
  getSpellsourceMastra,
  inferSkillFileMimeType,
  isKubernetesSandboxEnvironment,
  listSpellsourceSkillDirectoryPaths,
  listSpellsourceSkillsCatalog,
  readSpellsourceSkillFile,
  resetSpellsourceMastraForTests,
  SPELLSOURCE_AUTHORING_AGENT_KEY,
  SPELLSOURCE_SKILL_NAMES,
} from "../../server/mastra";
import { SpellsourceMcpServer } from "../../server/mcp/server";

const offlineRemoteFetch = (async () => {
  throw new Error("ECONNREFUSED local offline test");
}) as unknown as typeof fetch;

describe("Headless Spellsource Mastra backend, KubernetesSandbox, and authoring SKILL.md bundles", () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
    resetSpellsourceMastraForTests();
  });

  it("treats finished draft art as part of authoring while protecting previews and published cards", () => {
    const catalog = listSpellsourceSkillsCatalog();
    const guide = (name: string) => catalog.find(skill => skill.name === name)!.instructions;
    for (const instructions of [AUTHORING_SYSTEM_PROMPT, guide("spellsource-art")]) {
      expect(instructions).toMatch(/unpublished project cards, assign .*attach reviewed VFX by default/i);
      expect(instructions).toMatch(/preview-only, rules-only and no-assignment/i);
      expect(instructions).toMatch(/designer wants to choose/i);
      expect(instructions).toContain("matchingProjectCards[].publication");
      expect(instructions).toMatch(/treat .?unknown.? as published/i);
      expect(instructions).toMatch(/\bpublished cards require an explicit assignment request or approval/i);
      expect(instructions).toMatch(/standalone .*explicit request/i);
      expect(instructions).toContain("assignBadgeOrArtHash");
      expect(instructions).toMatch(/previewOnly:\s*false/);
    }

    for (const name of ["custom-mechanic-and-card", "new-hero-class", "live-playtest-and-rebalance",
      "rogue-boss-and-treasures", "set-skeleton-and-bulk-balance"]) {
      expect(guide(name)).toContain("spellsource-art");
      expect(guide(name)).toMatch(/unpublished project cards/i);
    }
    for (const skill of catalog) {
      const docs = [skill.instructions, ...skill.references.filter(file => file.endsWith(".md"))
        .map(file => readSpellsourceSkillFile(skill.name, "references/" + file)!.content)];
      for (const doc of docs) {
        expect(doc).not.toMatch(/private artwork proposals for approval|follow the artwork (?:approval|confirmation)|normal art approval/i);
      }
    }
  });

  it("resolves local guide links through the same skill reader as the authoring agent", () => {
    for (const { name, references } of listSpellsourceSkillsCatalog()) {
      const paths = ["SKILL.md", ...references.filter(file => file.endsWith(".md")).map(file => "references/" + file)];
      for (const path of paths) {
        const guide = readSpellsourceSkillFile(name, path)!.content;
        for (const [, link] of guide.matchAll(/\]\(([^)]+)\)/g)) {
          if (link.includes("://") || link.startsWith("/workspace/artifacts/")) continue;
          const [file, section] = link.split("#");
          const target = file ? posix.join(posix.dirname(path), file) : path;
          const result = readSpellsourceSkillFile(name, target);
          if (!result) throw new Error(name + "/" + path + " has an unreadable link to " + link);
          if (section) {
            const headings = [...result.content.matchAll(/^#+ (.+)$/gm)].map(([, title]) =>
              title.toLowerCase().replace(/[^a-z0-9 _-]/g, "").replaceAll(" ", "-")
            );
            expect(headings).toContain(section);
          }
        }
      }
    }
  });

  it("discovers all authoring SKILL.md bundles and executes skill, skill_read, and skill_search tools via Mastra Workspace", async () => {
    const catalog = listSpellsourceSkillsCatalog();
    expect(catalog.map((s) => s.name)).toEqual([...SPELLSOURCE_SKILL_NAMES]);
    expect(listSpellsourceSkillDirectoryPaths()).toHaveLength(SPELLSOURCE_SKILL_NAMES.length);

    for (const entry of catalog) {
      expect(entry.description.length).toBeGreaterThan(30);
      expect(entry.instructions.length).toBeGreaterThan(200);
      expect(entry.references.length).toBeGreaterThanOrEqual(1);
    }

    expect(inferSkillFileMimeType("template.json")).toBe("application/json");
    expect(inferSkillFileMimeType("test.groovy")).toBe("text/x-groovy");
    expect(inferSkillFileMimeType("Spell.java")).toBe("text/x-java-source");
    expect(inferSkillFileMimeType("guide.md")).toBe("text/markdown");

    expect(readSpellsourceSkillFile("../etc", "passwd")).toBeNull();
    expect(readSpellsourceSkillFile("new-hero-class", "../../package.json")).toBeNull();
    expect(readSpellsourceSkillFile("nonexistent-skill", "SKILL.md")).toBeNull();

    const { mastra, agent, workspace } = await getSpellsourceMastra();
    const cachedAgain = await getSpellsourceMastra();
    expect(cachedAgain.mastra).toBe(mastra);
    expect(mastra.getAgent(SPELLSOURCE_AUTHORING_AGENT_KEY)).toBe(agent);

    const workspaceSkills = await workspace.skills!.list();
    expect(workspaceSkills.map((s) => s.name)).toEqual([...SPELLSOURCE_SKILL_NAMES]);

    const agentSkills = await agent.listSkills();
    expect(agentSkills.map((s) => s.name)).toEqual([...SPELLSOURCE_SKILL_NAMES]);

    const skillTools = createSkillTools(workspace.skills!);
    expect(Object.keys(skillTools).sort()).toEqual(["skill", "skill_read", "skill_search"]);

    const activated = await (skillTools.skill as any).execute({
      name: "new-hero-class",
    });
    expect(JSON.stringify(activated)).toContain("New Hero Class End-to-End Authoring");
    expect(JSON.stringify(activated)).toContain("class-triad-template.json");
    expect(JSON.stringify(activated)).toContain("just the cards needed for the scene");
    expect(AUTHORING_SYSTEM_PROMPT).toContain("Default to authoring game content");
    expect(AUTHORING_SYSTEM_PROMPT).toContain("ask one focused clarifying question");

    for (const guide of [AUTHORING_SYSTEM_PROMPT, JSON.stringify(activated)]) {
      expect(guide).toContain("three to five");
      expect(guide).toMatch(/mechanic/i);
      expect(guide).toMatch(/epithets/i);
      expect(guide).toContain("includeCatalogue");
      expect(guide).not.toMatch(/10\+ card|project_overview|design_audit|artSelections|publish_project_cards/i);
    }
    expect(AUTHORING_SYSTEM_PROMPT).toMatch(/Preserve existing names/);
    for (const name of SPELLSOURCE_SKILL_NAMES) {
      expect(AUTHORING_SYSTEM_PROMPT).toContain(name);
    }

    const skillName = "spellsource-art";
    const art = await (skillTools.skill as any).execute({ name: skillName });
    expect(JSON.stringify(art)).toContain("includeApprovedStatusReference");
    expect(JSON.stringify(art)).toContain("particleSize");
    expect(JSON.stringify(art)).toContain("vfxStudy");
    for (const file of ["layered-casts.md", "catalogue-casts.md", "battlefield-casts.md"]) {
      expect(JSON.stringify(art)).toContain("references/" + file);
    }
    const staging = await (skillTools.skill_read as any).execute({
      skillName, path: "references/battlefield-casts.md",
    });
    for (const key of ["opposing_hero", "p:strand", "p:conceal", "battlefieldStudy", "boardMinions", "handCount", "web-wrap", "coin-toss", "lunstone"]) {
      expect(JSON.stringify(staging)).toContain(key);
    }
    const catalogue = await (skillTools.skill_read as any).execute({
      skillName, path: "references/catalogue-casts.md",
    });
    for (const key of ["chaos-bolts", "8th-heaven-formation", "width_px", "height_px", "splash.json", "p:offset"]) {
      expect(JSON.stringify(catalogue)).toContain(key);
    }
    const casts = await (skillTools.skill_read as any).execute({
      skillName, path: "references/layered-casts.md",
    });
    for (const key of ["write_vfx_study", "jade-benediction", "sunstone-cleave", "glacier-chisel", "briarheart"]) {
      expect(JSON.stringify(casts)).toContain(key);
    }
    const bindings = await (skillTools.skill_read as any).execute({
      skillName, path: "references/vfx-runtime.md",
    });
    expect(JSON.stringify(bindings)).toContain("MissileFiredHandler");
    expect(JSON.stringify(bindings)).toContain("spall-01.png");
    for (const guide of [JSON.stringify(bindings), AUTHORING_SYSTEM_PROMPT]) {
      expect(guide).toMatch(/!\[[^\]]+\]\(\/workspace\/artifacts\//);
    }
    for (const guidance of [JSON.stringify(art), JSON.stringify(bindings), runComfyDescription]) {
      expect(guidance).toContain("4–8 px");
      expect(guidance).toContain("1–3 px");
      expect(guidance).toMatch(/decay cels/i);
    }
    for (const [file, example] of [
      ["caption-guide.md", "128x128"],
      ["comfyui-recipes.md", "krea2-sprites-s8-vl-mix-final.safetensors"],
      ["luau-playbook.md", "probeTargetCardId"],
      ["classic-arc.luau", "plan_launch"],
      ["ember-recall.luau", "plan_reaction"],
      ["ember-cels.luau", "canvas.pset"],
      ["rim-light.luau", "plan_status"],
      ["glint-cels.luau", "canvas.pset"],
    ]) {
      const reference = await (skillTools.skill_read as any).execute({skillName, path: "references/" + file});
      expect(JSON.stringify(reference)).toContain(example);
    }

    for (const path of ["references/besprited-drawing.md", "references/besprited-dimetric.md"]) {
      expect(JSON.stringify(art)).toContain(`](${path})`);
      const reference = await (skillTools.skill_read as any).execute({ skillName, path });
      expect(JSON.stringify(reference)).toContain("besprited_paint");
    }

    const refContent = await (skillTools.skill_read as any).execute({
      skillName: "new-hero-class",
      path: "references/class-triad-template.json",
    });
    expect(JSON.stringify(refContent)).toContain("hero_power_chronomancer");
    expect(JSON.stringify(refContent)).not.toMatch(/Vaelen,? the /i);

    const searchOut = await (skillTools.skill_search as any).execute({
      query: "FAST_FORWARD touch_live_game snapshot",
    });
    expect(JSON.stringify(searchOut)).toContain("live-playtest-and-rebalance");
  });

  it("resolves dynamic model, Spellsource tools, local filesystem, and KubernetesSandbox in spellsource-users", async () => {
    delete process.env.KUBERNETES_SERVICE_HOST;
    delete process.env.AUTHORING_REQUIRE_K8S_SANDBOX;
    expect(isKubernetesSandboxEnvironment()).toBe(false);

    process.env.AUTHORING_REQUIRE_K8S_SANDBOX = "true";
    expect(isKubernetesSandboxEnvironment()).toBe(true);
    delete process.env.AUTHORING_REQUIRE_K8S_SANDBOX;

    const userSub = "2f528a63-3080-4fa4-8593-c0931188c335";
    const projectId = "Chronomancer_Class_01";
    const k8sSandbox = buildSpellsourceKubernetesSandbox({ userSub, projectId });

    expect(k8sSandbox.id).toBe(projectWorkspaceId(userSub, projectId));
    expect(k8sSandbox.sandboxName).toBe(projectSandboxName(userSub, projectId));
    expect(k8sSandbox.sandboxName.startsWith("ws-")).toBe(true);
    expect(k8sSandbox.sandboxName.length).toBeLessThanOrEqual(63);
    expect(k8sSandbox.namespace).toBe("spellsource-users");
    expect(k8sSandbox.workingDir).toBe("/workspace");
    expect((k8sSandbox as any)._labels["spellsource.appmana.com/owner-hash"]).toBe(
      sandboxOwnerHash(userSub)
    );

    const gqlClient = new AuthoringGraphQLDataClient(
      { userSub, accessToken: "", email: "chrono@spellsource.com" },
      { fetchImpl: offlineRemoteFetch }
    );
    const createdProject = await gqlClient.createProject({
      title: "Chronomancer Class",
      scope: "HERO_CLASS_OR_SET",
    });
    const thread = await gqlClient.ensureChatThread(createdProject.id);
    let generationContext: GenerationContextJson = thread.generationContextJson;

    const tools = createAuthoringAgentTools({
      userSub,
      projectId: createdProject.id,
      threadId: thread.id,
      gqlClient,
      sandboxClient: new KubernetesAuthoringSandboxClient({
        userSub,
        projectId: createdProject.id,
      }),
      quotaManager: new AuthoringQuotaManager({}, { forceInMemory: true }),
      getHeadState: async () => {
        const latest = (await gqlClient.getProject(createdProject.id))!;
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

    // Local bundle resolves LocalFilesystem + dynamic tools + default/injected model
    process.env.OPENAI_API_KEY = "sk-test-mastra-key";
    const localBundle = createSpellsourceMastraBundle({ forceKubernetes: false });
    await localBundle.workspace.init();

    const defaultModel = await localBundle.agent.getModel({
      requestContext: new RequestContext(),
    });
    expect(defaultModel).toBeDefined();

    const ctx = buildAuthoringRequestContext({
      userSub,
      projectId: createdProject.id,
      threadId: thread.id,
      model: "openai/gpt-5.4-mini",
      tools: tools as any,
    });
    const resolvedTools = await localBundle.agent.listTools({ requestContext: ctx });
    expect(Object.keys(resolvedTools)).toEqual(
      expect.arrayContaining([
        "upsert_cards",
        "validate_and_test_cards",
        "manage_game_session",
        "run_comfy_workflow",
        "inspect_comfy",
        "edit_aseprite_asset",
        "build_spell_vfx",
      ])
    );

    const localFs = await (localBundle.workspace as any).resolveFilesystem({
      requestContext: ctx,
    });
    if (localFs) {
      await localFs.writeFile("notes.txt", "chronomancer triad verified");
      const text = await localFs.readFile("notes.txt", { encoding: "utf8" });
      expect(String(text)).toContain("chronomancer triad verified");
    }

    // Missing tenant context throws cleanly instead of sharing directories
    await expect(
      Promise.resolve().then(() =>
        (localBundle.workspace as any)._filesystemResolver?.({
          requestContext: new RequestContext(),
        })
      )
    ).rejects.toThrow(/requires spellsource\.userSub/);

    // Kubernetes-forced Workspace resolves memoized KubernetesSandbox + PodFilesystem
    const k8sBundle = createSpellsourceMastraBundle({ forceKubernetes: true });
    await k8sBundle.workspace.init();
    const resolvedSbx1 = await (k8sBundle.workspace as any)._sandboxResolver?.({
      requestContext: ctx,
    });
    const resolvedSbx2 = await (k8sBundle.workspace as any)._sandboxResolver?.({
      requestContext: ctx,
    });
    if (resolvedSbx1) {
      expect(resolvedSbx1).toBe(resolvedSbx2);
      expect(resolvedSbx1.namespace).toBe("spellsource-users");
    }
    const resolvedPodFs = await (k8sBundle.workspace as any)._filesystemResolver?.({
      requestContext: ctx,
    });
    if (resolvedPodFs) {
      expect(resolvedPodFs.provider).toBe("kubernetes");
    }
  });

  it("exposes authoringAgentStatus GraphQL query with all authoring skills and configured models", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    const res = await graphql({
      schema,
      source: `query { authoringAgentStatus { activeRuns draining skillNames models { id label provider modelId } } }`,
      contextValue: { auth: { userSub: "user-mastra-status", accessToken: "tok", isGuest: false } },
    });
    expect(res.errors).toBeUndefined();
    const status = res.data?.authoringAgentStatus as {
      skillNames: string[];
      models: Array<{ id: string }>;
    };
    expect(Array.isArray(status.models)).toBe(true);
    expect(status.skillNames).toEqual([...SPELLSOURCE_SKILL_NAMES]);
  });

  it("exposes all authoring skills and their reference templates over SpellsourceMcpServer prompts and resources", async () => {
    const gqlClient = new AuthoringGraphQLDataClient(
      { userSub: "user-mastra-mcp", accessToken: "", email: "mcp@spellsource.com" },
      { fetchImpl: offlineRemoteFetch }
    );
    const mcp = new SpellsourceMcpServer({
      userSub: "user-mastra-mcp",
      gqlClient,
    });

    const initResp = (await mcp.handlePayload({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    })) as any;
    expect(initResp.result.capabilities.prompts).toEqual({ listChanged: false });

    const promptsList = (await mcp.handlePayload({
      jsonrpc: "2.0",
      id: 2,
      method: "prompts/list",
    })) as any;
    expect(promptsList.result.prompts.map((p: any) => p.name)).toEqual([
      ...SPELLSOURCE_SKILL_NAMES,
    ]);

    const promptGet = (await mcp.handlePayload({
      jsonrpc: "2.0",
      id: 3,
      method: "prompts/get",
      params: {
        name: "spellsource-art",
        arguments: { goal: "Draw a clockwork owl sprite and 12 FPS teal temporal missile VFX" },
      },
    })) as any;
    expect(promptGet.result.messages[0].content.text).toContain("caption-guide.md");
    expect(promptGet.result.messages[0].content.text).toContain("clockwork owl sprite");
    expect(promptGet.result.messages[0].content.text).toContain(
      "spellsource://skills/spellsource-art/references/caption-guide.md"
    );

    const unknownPrompt = (await mcp.handlePayload({
      jsonrpc: "2.0",
      id: 4,
      method: "prompts/get",
      params: { name: "nonexistent" },
    })) as any;
    expect(unknownPrompt.error.code).toBe(-32602);

    const missingPromptName = (await mcp.handlePayload({
      jsonrpc: "2.0",
      id: 5,
      method: "prompts/get",
      params: {},
    })) as any;
    expect(missingPromptName.error.code).toBe(-32602);

    const resList = (await mcp.handlePayload({
      jsonrpc: "2.0",
      id: 6,
      method: "resources/list",
    })) as any;
    const uris: string[] = resList.result.resources.map((r: any) => r.uri);
    expect(uris).toContain("spellsource://skills");
    expect(uris).toContain("spellsource://skills/new-hero-class/SKILL.md");
    expect(uris).toContain(
      "spellsource://skills/new-hero-class/references/class-triad-template.json"
    );

    const skillCatalogRead = (await mcp.handlePayload({
      jsonrpc: "2.0",
      id: 7,
      method: "resources/read",
      params: { uri: "spellsource://skills" },
    })) as any;
    expect(JSON.parse(skillCatalogRead.result.contents[0].text).skills).toHaveLength(SPELLSOURCE_SKILL_NAMES.length);

    const refRead = (await mcp.handlePayload({
      jsonrpc: "2.0",
      id: 8,
      method: "resources/read",
      params: {
        uri: "spellsource://skills/rogue-boss-and-treasures/references/rogue-encounter-template.json",
      },
    })) as any;
    expect(refRead.result.contents[0].mimeType).toBe("application/json");
    expect(refRead.result.contents[0].text).toContain("hero_boss_furnace_king");

    const readDrawingExamples = async (filename: string) => {
      const uri = `spellsource://skills/spellsource-art/references/${filename}`;
      expect(promptGet.result.messages[0].content.text).toContain(uri);
      expect(uris).toContain(uri);
      const guideRead = (await mcp.handlePayload({
        jsonrpc: "2.0",
        id: filename,
        method: "resources/read",
        params: { uri },
      })) as any;
      const guide = guideRead.result.contents[0];
      expect(guide.mimeType).toBe("text/markdown");
      // Check the documented calls against both the public tool and the native/sandbox Besprited contracts.
      return Array.from((guide.text as string).matchAll(/```json\s+([\s\S]*?)```/g), match => {
        const call = JSON.parse(match[1]);
        expect(call.name).toBe("edit_aseprite_asset");
        const { operation, opArguments } = editAsepriteInputSchema.parse(call.arguments);
        const stripped = operation.replace(/^besprited_/, "");
        if (
          ["inspect", "capture", "edit_batch", "undo", "redo", "save"].includes(stripped) ||
          (stripped === "paint" && Array.isArray(opArguments.pixels))
        ) {
          return editorActions.parse({ ...opArguments, action: stripped });
        }
        return { action: operation, opArguments };
      });
    };
    const drawing = await readDrawingExamples("besprited-drawing.md");
    expect(drawing.map(command => command.action)).toEqual([
      "besprited_open",
      "besprited_create",
      "besprited_snapshot",
      "besprited_preview_patch",
      "besprited_paint",
      "besprited_audit_outlines",
      "besprited_inspect_fills",
      "besprited_lua",
    ]);
    const drawingGuide = await (mcp.handlePayload({
      jsonrpc: "2.0",
      id: "besprited-drawing-rules",
      method: "resources/read",
      params: { uri: "spellsource://skills/spellsource-art/references/besprited-drawing.md" },
    }) as Promise<any>);
    const drawingText: string = drawingGuide.result.contents[0].text;
    expect(drawingText).toContain("Never draw only an outer perimeter contour");
    expect(drawingText).toContain("Never generate outlines with scripts");
    expect(drawingText).toContain("Uncolored Line-Art Gate");

    const [edge] = await readDrawingExamples("besprited-dimetric.md");
    if (edge.action !== "paint") throw new Error("Expected a paint example for the receding edge");
    const { pixels } = edge;
    expect(pixels.length).toBeGreaterThanOrEqual(4);
    expect(pixels.length % 2).toBe(0);
    pixels.forEach(({ x, y, rgba }, i) => {
      expect(x).toBe(pixels[0].x + i);
      expect(y).toBe(pixels[0].y + Math.floor(i / 2));
      expect(rgba[3]).toBe(255);
    });

    const missingSkillRef = (await mcp.handlePayload({
      jsonrpc: "2.0",
      id: 9,
      method: "resources/read",
      params: {
        uri: "spellsource://skills/new-hero-class/references/does-not-exist.json",
      },
    })) as any;
    expect(missingSkillRef.error.code).toBe(-32602);
  });
});
