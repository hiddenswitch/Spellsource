import { z } from "zod";
import { readSpellsourceSkillFile } from "../mastra/skills-catalog";
import { buildBoundedSubprocessPythonScript } from "./workspace-subprocess";

const sceneStudies = [
  "web-wrap", "coin-toss", "lunstone", "asteroid-impact", "earthshake", "lightning-strike", "grim-vortex",
] as const;
const catalogueStudies = [
  "chaos-bolts", "8th-heaven-formation", "soundwaves",
  "poison-dart", "healing-word", "winds-grace",
] as const;
const vfxStudy = z.enum(["moon-cut", "jade-benediction", "sunstone-cleave", "glacier-chisel", "briarheart", ...catalogueStudies, ...sceneStudies]);

export const workspacePythonInput = z.object({
  code: z.string().min(1).max(32768),
  vfxStudy: vfxStudy.optional().describe(
    "Optional layered cast starter. Call study = write_vfx_study('/workspace/artifacts/vfx/my-new-folder') once. Run study with sys.executable. See spellsource-art/references/battlefield-casts.md. A scene prints checked build_spell_vfx inputs for the full Unity battlefield."
  ),
  inspectPng: z.array(z.string().regex(/^\/workspace\/artifacts\/[A-Za-z0-9][A-Za-z0-9_./-]{0,180}\.png$/)
    .refine(value => !value.includes("..") && !value.includes("//"), "Use a workspace artifact path."))
    .min(1).max(2).optional().describe(
      "Inspect up to two PNGs privately after a successful run, e.g. cels.png and review/effect-filmstrip.png. Keep each within 2 MiB and 4 megapixels. To show the designer a finished preview, embed its actual path in Markdown, e.g. ![Cels](/workspace/artifacts/cels.png)."
    ),
});

// Keep the installed worker and the user's existing workspace untouched. Only
// the selected example travels to the sandbox, as source alongside the request.
export function workspacePythonCode({code, vfxStudy: study}: z.infer<typeof workspacePythonInput>): string {
  if (!study) return code;
  const source = (file: string) => {
    const ref = readSpellsourceSkillFile("spellsource-art", "references/" + file);
    if (!ref) throw new Error("Missing spellsource-art example " + file);
    return ref.content;
  };
  const files: Record<string, string> = {"study.py": source(study + ".py"), "layered_casts.py": source("layered_casts.py")};
  const scene = sceneStudies.some(name => name === study);
  if (scene || catalogueStudies.some(name => name === study)) {
    for (const name of [scene ? "scene_cast.py" : "spell_study.py", "splash_review.py"]) files[name] = source(name);
  }
  const script = `def write_vfx_study(directory):
    from pathlib import Path
    folder = Path(directory)
    folder.mkdir(parents=True, exist_ok=False)
    for name, text in ${JSON.stringify(files)}.items():
        with (folder / name).open("x", encoding="utf-8") as output:
            output.write(text)
    return folder / "study.py"

${code}`;
  if (script.length > 32768) {
    throw new Error("Create the VFX study in a shorter call. Omit vfxStudy when editing or rerunning it.");
  }
  return script;
}
export const workspacePythonDescription =
  "Run Python in the signed-in designer's isolated coding workspace (15 seconds, 16 KiB output). Read design files under /workspace/uploads and the public engine under /workspace/spellsource when mounted. Write reusable files under /workspace/artifacts. Print small results or paths for subsequent calls. For art, inspectPng returns images and spellsource-vfx builds and renders editable studies. Set vfxStudy for editable minion attacks (moon-cut), terrain, sky, hand, hero, multi-recipient and missile examples. Use sys.executable for Python subprocesses that need Pillow or spellsource_art_mcp.";

// The wrapper runs inside the tenant pod. Only the wrapper emits the JSON-line RPC response.
export const workspacePythonRunner = `
import json, os, resource, signal, subprocess, sys, tempfile
code = json.loads(sys.stdin.readline())["code"]
def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (12, 14))
    resource.setrlimit(resource.RLIMIT_FSIZE, (32 << 20, 32 << 20))
with tempfile.TemporaryFile() as output:
    # Preserve the system and workspace tool lookup order. Only the VFX launcher
    # lives here. Never put an entire virtual environment before the user's tools.
    child = subprocess.Popen([sys.executable, "-I", "-c", code], cwd="/workspace",
        env={"PATH": os.defpath + ":/workspace/.gradle/workspace-tools/bin:/opt/spellsource-vfx/bin",
             "HOME": "/tmp", "TMPDIR": "/tmp"},
        stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
        start_new_session=True, preexec_fn=limits)
${buildBoundedSubprocessPythonScript({ timeoutSeconds: 15 })}
    output.seek(0)
    data = output.read(16385)
    print(json.dumps({"exitCode": child.returncode, "timedOut": timed_out,
        "output": data[:16384].decode("utf-8", "replace"), "truncated": len(data) > 16384}))
`;
