/** @jest-environment node */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  computeDirectoryFingerprint,
  decodeConfigMapSkillRelativePath,
  readAuthoringConfigOverride,
  resolveAuthoringAgentProxyTarget,
  resolveAuthoringSystemPrompt,
} from "../../server/authoring/runtime-config";
import {
  getAuthoringModelRegistry,
  resetAuthoringModelRegistryForTests,
} from "../../server/authoring/model-registry";
import {
  listSpellsourceSkillsCatalog,
  readSpellsourceSkillFile,
  resolveEffectiveSkillsBaseRoot,
  resolveSpellsourceSkillsDir,
} from "../../server/mastra/skills-catalog";

describe("Decoupled Mastra runtime hot-reload (ConfigMap / overlay) & WebUI proxy routing", () => {
  let tmpRoot: string;
  const origEnv = { ...process.env };

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "spellsource-hot-reload-"));
    resetAuthoringModelRegistryForTests();
  });

  afterEach(() => {
    process.env = { ...origEnv };
    resetAuthoringModelRegistryForTests();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("hot-reloads skills and workflow references via ConfigMap-style atomic ..data symlink swap without restart", () => {
    const v1 = path.join(tmpRoot, "..2026_v1");
    const v2 = path.join(tmpRoot, "..2026_v2");
    fs.mkdirSync(path.join(v1, "spellsource-art", "references"), { recursive: true });
    fs.mkdirSync(path.join(v2, "spellsource-art", "references"), { recursive: true });

    fs.writeFileSync(
      path.join(v1, "spellsource-art", "SKILL.md"),
      "---\nname: spellsource-art\ndescription: Version 1 skill\n---\n# Body V1\n"
    );
    fs.writeFileSync(
      path.join(v2, "spellsource-art", "SKILL.md"),
      "---\nname: spellsource-art\ndescription: Version 2 skill\n---\n# Body V2\n"
    );
    fs.writeFileSync(
      path.join(v2, "spellsource-art", "references", "custom-patch.md"),
      "Hot-patched reference guide!"
    );

    const dataLink = path.join(tmpRoot, "..data");
    const skillsMount = path.join(tmpRoot, "skills-mount");
    fs.symlinkSync(v1, dataLink);
    fs.mkdirSync(skillsMount);
    fs.symlinkSync(path.join(dataLink, "spellsource-art"), path.join(skillsMount, "spellsource-art"));

    process.env.AUTHORING_SKILLS_DIR = skillsMount;

    const fp1 = computeDirectoryFingerprint(skillsMount);
    const skill1 = readSpellsourceSkillFile("spellsource-art", "SKILL.md");
    expect(skill1?.content).toContain("Body V1");
    expect(listSpellsourceSkillsCatalog().find((s) => s.name === "spellsource-art")?.description).toBe("Version 1 skill");

    // Simulate kubelet atomic ConfigMap update (`..data` symlink swap)
    const tmpLink = path.join(tmpRoot, "..data_tmp");
    fs.symlinkSync(v2, tmpLink);
    fs.renameSync(tmpLink, dataLink);

    const fp2 = computeDirectoryFingerprint(skillsMount);
    expect(fp2).not.toBe(fp1);

    const skill2 = readSpellsourceSkillFile("spellsource-art", "SKILL.md");
    expect(skill2?.content).toContain("Body V2");
    expect(readSpellsourceSkillFile("spellsource-art", "references/custom-patch.md")?.content).toBe(
      "Hot-patched reference guide!"
    );
    // Unpatched bundled skills still fall back cleanly
    expect(readSpellsourceSkillFile("new-hero-class", "SKILL.md")?.content).toContain("Hero");
  });

  it("hot-reloads models.json and system-prompt.md from AUTHORING_CONFIG_DIR without restart", () => {
    const cfgDir = path.join(tmpRoot, "config");
    fs.mkdirSync(cfgDir, { recursive: true });
    process.env.AUTHORING_CONFIG_DIR = cfgDir;
    process.env.OPENAI_API_KEY = "sk-test-hot-reload";

    fs.writeFileSync(
      path.join(cfgDir, "models.json"),
      JSON.stringify([
        {
          id: "model-v1",
          label: "Model V1",
          provider: "openai",
          providerId: "openai",
          modelId: "gpt-6.2-sol",
          apiKeyEnvVar: "OPENAI_API_KEY",
          contextTokens: 128000,
        },
      ])
    );
    fs.writeFileSync(path.join(cfgDir, "system-prompt.md"), "Prompt V1");

    expect(getAuthoringModelRegistry().listPublicModels()[0]?.id).toBe("model-v1");
    expect(resolveAuthoringSystemPrompt("default")).toBe("Prompt V1");
    expect(readAuthoringConfigOverride("models.json")?.content).toContain("model-v1");

    // Patch ConfigMap files at runtime
    fs.writeFileSync(
      path.join(cfgDir, "models.json"),
      JSON.stringify([
        {
          id: "model-v2",
          label: "Model V2",
          provider: "openai",
          providerId: "openai",
          modelId: "gpt-6.3-astra",
          apiKeyEnvVar: "OPENAI_API_KEY",
          contextTokens: 256000,
        },
      ])
    );
    fs.writeFileSync(path.join(cfgDir, "system-prompt.md"), "Prompt V2");

    expect(getAuthoringModelRegistry().listPublicModels()[0]?.id).toBe("model-v2");
    expect(resolveAuthoringSystemPrompt("default")).toBe("Prompt V2");
  });

  it("routes Mastra chat/stream/MCP paths to AUTHORING_AGENT_UPSTREAM_URL while keeping WebUI local", () => {
    const env = { AUTHORING_AGENT_UPSTREAM_URL: "http://spellsource-authoring-agent.spellsource.svc:3000/" };
    expect(resolveAuthoringAgentProxyTarget("/api/authoring/chat", env)).toBe(
      "http://spellsource-authoring-agent.spellsource.svc:3000/api/authoring/chat"
    );
    expect(resolveAuthoringAgentProxyTarget("/api/authoring/chat-stream?threadId=abc", env)).toBe(
      "http://spellsource-authoring-agent.spellsource.svc:3000/api/authoring/chat-stream?threadId=abc"
    );
    expect(resolveAuthoringAgentProxyTarget("/api/authoring/stream-resume?threadId=abc", env)).toBe(
      "http://spellsource-authoring-agent.spellsource.svc:3000/api/authoring/stream-resume?threadId=abc"
    );
    expect(resolveAuthoringAgentProxyTarget("/api/authoring/chat-queue?threadId=abc", env)).toBe(
      "http://spellsource-authoring-agent.spellsource.svc:3000/api/authoring/chat-queue?threadId=abc"
    );
    expect(resolveAuthoringAgentProxyTarget("/api/authoring/bulk-recode", env)).toBe(
      "http://spellsource-authoring-agent.spellsource.svc:3000/api/authoring/bulk-recode"
    );
    expect(resolveAuthoringAgentProxyTarget("/api/mcp", env)).toBe(
      "http://spellsource-authoring-agent.spellsource.svc:3000/api/mcp"
    );
    // WebUI pages & non-agent APIs remain local
    expect(resolveAuthoringAgentProxyTarget("/authoring/project-1", env)).toBeNull();
    expect(resolveAuthoringAgentProxyTarget("/api/authoring/card-image", env)).toBeNull();
    expect(resolveAuthoringAgentProxyTarget("/api/authoring/chat", {})).toBeNull();
  });

  it("materializes flat Kubernetes ConfigMap __-encoded skill keys while preserving unpatched bundled skills & workflows", () => {
    expect(decodeConfigMapSkillRelativePath("spellsource-art__SKILL.md")).toBe("spellsource-art/SKILL.md");
    expect(
      decodeConfigMapSkillRelativePath("spellsource-art__references__workflows__ideogram-4.6.json")
    ).toBe("spellsource-art/references/workflows/ideogram-4.6.json");
    expect(decodeConfigMapSkillRelativePath("spellsource-art__..__secret.txt")).toBeNull();
    expect(decodeConfigMapSkillRelativePath("../escape.md")).toBeNull();

    const flatMount = path.join(tmpRoot, "flat-configmap");
    fs.mkdirSync(flatMount, { recursive: true });
    fs.writeFileSync(
      path.join(flatMount, "spellsource-art__SKILL.md"),
      "---\nname: spellsource-art\ndescription: Flat ConfigMap V1\n---\n# Flat Body V1\n"
    );
    fs.writeFileSync(
      path.join(flatMount, "spellsource-art__references__hot-guide.md"),
      "Live hot-patched reference via flat ConfigMap key"
    );

    process.env.AUTHORING_SKILLS_DIR = flatMount;

    // Skills catalog and Mastra LocalSkillSource base dir both see the flat ConfigMap overlay
    expect(readSpellsourceSkillFile("spellsource-art", "SKILL.md")?.content).toContain("Flat Body V1");
    expect(readSpellsourceSkillFile("spellsource-art", "references/hot-guide.md")?.content).toContain(
      "Live hot-patched reference"
    );
    const effectiveBase = resolveEffectiveSkillsBaseRoot();
    expect(fs.readFileSync(path.join(effectiveBase, "skills", "spellsource-art", "SKILL.md"), "utf8")).toContain(
      "Flat Body V1"
    );
    // Unpatched bundled workflows & other skills are preserved in the merged skills dir!
    expect(
      fs.existsSync(path.join(resolveSpellsourceSkillsDir(), "spellsource-art", "references", "workflows", "krea2-pixel.json"))
    ).toBe(true);
    expect(readSpellsourceSkillFile("new-hero-class", "SKILL.md")?.content).toContain("Hero");
  });
});
