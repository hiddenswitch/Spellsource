/** @jest-environment node */
import {randomUUID} from "node:crypto";
import sandboxRuntime from "../../server/authoring/sandbox-runtime.json";
import {KubernetesAuthoringSandboxClient} from "../../server/authoring/k8s-sandbox-client";
import {userUploadStore} from "../../server/authoring/user-files";

const live = process.env.TEST_WORKSPACE_FILES_LIVE === "1" ? describe : describe.skip;

live("SeaweedFS STS objects and tenant coding workspaces", () => {
  const gradleTest = process.env.TEST_WORKSPACE_GRADLE_LIVE === "1" ? it : it.skip;
  gradleTest("reads the mounted compiler source and builds an edited copy offline with the shared Gradle cache", async () => {
    const token = process.env.WORKSPACE_TEST_TOKEN_A;
    if (!token) throw new Error("Supply a signed test-account token.");
    const {sub} = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    const projectId = "java-" + randomUUID();
    const {createAuthoringAgentTools} = await import("../../server/authoring/tools");
    const sandboxClient = new KubernetesAuthoringSandboxClient({userSub: sub, projectId, idleShutdownSeconds: 600});
    const tools = createAuthoringAgentTools({userSub: sub, projectId, sandboxClient} as Parameters<typeof createAuthoringAgentTools>[0]);
    const ctx = {toolCallId:"java-proof", messages:[], context:{}};
    const python = (code: string) => tools.run_workspace_python.execute!({code}, ctx);
    const gradle = (tasks: string[]) => tools.run_workspace_gradle.execute!({tasks}, ctx);
    const source = await python([
      "import os",
      "from pathlib import Path",
      "root = Path('/workspace/spellsource')",
      "assert os.statvfs(root).f_flag & os.ST_RDONLY",
      "assert (root / '.git/HEAD').is_file()",
      "print((root / 'spellsource-game/src/main/java/net/demilich/metastone/game/spells/DiscoverDrawSpell.java').read_text().count('class DiscoverDrawSpell'))",
    ].join("\n"));
    expect(source).toMatchObject({exitCode:0, output:"1\n"});
    expect(await gradle(["help"])).toMatchObject({exitCode:0, timedOut:false});
    const revisions = await python([
      "import subprocess",
      "for root in ['/workspace/spellsource','/workspace/java-project']:",
      "    print(subprocess.check_output(['git','-C',root,'rev-parse','HEAD'],text=True).strip())",
    ].join("\n"));
    expect(revisions).toMatchObject({exitCode:0, output:(sandboxRuntime.sourceRevision + "\n").repeat(2)});
    const sample = "spellsource-game/src/main/java/workshop/WorkshopCompileProof.java";
    expect(await python([
      "from pathlib import Path",
      "p = Path('/workspace/java-project') / " + JSON.stringify(sample),
      "p.parent.mkdir(parents=True, exist_ok=True)",
      "p.write_text('package workshop; public class WorkshopCompileProof {}')",
      "print((Path('/workspace/spellsource') / " + JSON.stringify(sample) + ").exists())",
    ].join("\n"))).toMatchObject({exitCode:0, output:"False\n"});
    const compiled = await gradle([":spellsource-game:compileJava"]) as {exitCode:number; timedOut:boolean; logPath:string; output:string};
    if (compiled.exitCode !== 0) throw new Error(compiled.output);
    expect(compiled).toMatchObject({exitCode:0, timedOut:false, logPath:expect.stringMatching(/^\/workspace\/artifacts\/gradle\//)});
    expect(await python([
      "from pathlib import Path",
      "root = Path('/workspace/java-project')",
      "assert next(root.rglob('WorkshopCompileProof.class')).read_bytes()[:4] == bytes.fromhex('cafebabe')",
      "print('BUILD SUCCESSFUL' in Path(" + JSON.stringify(compiled.logPath) + ").read_text())",
    ].join("\n"))).toMatchObject({exitCode:0, output:"True\n"});
  }, 650_000);

  it("organizes uploads, reopens the results and image from a new pod, and excludes another designer", async () => {
    const [owner, other] = ["A", "B"].map(suffix => {
      const token = process.env["WORKSPACE_TEST_TOKEN_" + suffix];
      if (!token) throw new Error("Supply two signed test-account tokens.");
      const {sub} = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
      return {sub: String(sub), token};
    });
    expect(other.sub).not.toBe(owner.sub);
    const id = randomUUID();
    const sandbox = (sub: string, stage: string) => new KubernetesAuthoringSandboxClient({
      userSub: sub, projectId: id + "-" + stage, idleShutdownSeconds: 120,
    });
    const {createAuthoringAgentTools} = await import("../../server/authoring/tools");
    const run = (sub: string, stage: string, code: string) => {
      const sandboxClient = sandbox(sub, stage);
      const toolset = createAuthoringAgentTools({userSub: sub, projectId: id+"-"+stage, sandboxClient} as Parameters<typeof createAuthoringAgentTools>[0]);
      return toolset.run_workspace_python.execute!({code}, {toolCallId: stage, messages: [], context: {}});
    };
    const files = userUploadStore(owner.sub, owner.token);
    const output = id + "-organized.json";
    const brief = Buffer.from("# Glacial library\nFreeze two cards.\n" + id);
    const costs = Buffer.from("name,cost\nIndex Spark,2\n");
    const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
    try {
      const [design, table] = await Promise.all([
        files.put("design.md", brief), files.put("costs-" + id + ".csv", costs),
      ]);
      const inputs = [design.name, table.name].map(name => "/workspace/uploads/" + name);
      const catalog = "/workspace/artifacts/" + output;
      const transform = await run(owner.sub, "write", [
        "from pathlib import Path", "import csv,json,os", "from io import StringIO",
        "a,b = map(Path," + JSON.stringify(inputs) + ")",
        "assert os.statvfs(a).f_flag & os.ST_RDONLY",
        "doc = {'brief': a.read_text(), 'cards': list(csv.DictReader(StringIO(b.read_text())))}",
        "Path(" + JSON.stringify(catalog) + ").write_text(json.dumps(doc))",
        "print('organized')",
      ].join("\n"));
      expect(transform).toMatchObject({exitCode:0, output:"organized\n"});
      const illustration = await files.putArtifact(id + "-reference.png", image, "image/png");
      const impersonated = userUploadStore(owner.sub, other.token);
      try {
        await expect(impersonated.get(design.name)).rejects.toMatchObject({$metadata:{httpStatusCode:403}});
        await expect(impersonated.putArtifact(id + "-reference.png", image, "image/png")).rejects.toMatchObject({$metadata:{httpStatusCode:403}});
      } finally { impersonated.close(); }
      const fresh = await run(owner.sub, "reopen", [
        "import base64,json", "from pathlib import Path",
        "doc = json.loads(Path(" + JSON.stringify(catalog) + ").read_text())",
        "doc['image'] = base64.b64encode(Path(" + JSON.stringify(illustration.workspacePath) + ").read_bytes()).decode()",
        "print(json.dumps(doc))",
      ].join("\n"));
      expect(fresh).toMatchObject({exitCode:0});
      if (!("output" in fresh) || typeof fresh.output !== "string") throw new Error("Workspace tool returned no output.");
      expect(JSON.parse(fresh.output)).toEqual({brief:brief.toString(),cards:[{name:"Index Spark",cost:"2"}],image:image.toString("base64")});
      const denied = await run(other.sub, "reopen",
        "from pathlib import Path\nprint(any(Path(p).exists() for p in " + JSON.stringify([...inputs,catalog,illustration.workspacePath]) + "))");
      expect(denied).toMatchObject({exitCode:0, output:"False\n"});
    } finally { files.close(); }
  }, 420_000);
});
