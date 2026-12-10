"""Build the pinned Linux Unity renderer and its software-GL container."""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
source = root / "spellsource-client/src/unity"
revision = (Path(__file__).with_name("unity-revision")).read_text().strip()
with tempfile.TemporaryDirectory(prefix="spellsource-hand-") as work:
    project = Path(work) / "unity"
    subprocess.run(["git", "-C", source, "worktree", "add", "--detach", project, revision], check=True)
    try:
        context = Path(work) / "image"
        player = context / "player"
        player.mkdir(parents=True)
        subprocess.run([os.environ["UNITY_EDITOR"], "-batchmode", "-buildTarget", "Linux64",
                        "-projectPath", project, "-executeMethod", "BuildHandCardRenderer.Build",
                        "-quit", "-logFile", "-"],
                       env={**os.environ, "HAND_RENDERER_OUTPUT": str(player / "HandRenderer.x86_64")}, check=True)
        subprocess.run(["docker", "build", "-f", str(Path(__file__).with_name("Dockerfile")),
                        "-t", sys.argv[1], context], check=True)
    finally:
        subprocess.run(["git", "-C", source, "worktree", "remove", "--force", project], check=True)
