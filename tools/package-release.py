"""Build wheels and verify the public Maven staging tree before releasing any files."""
import email
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from xml.etree import ElementTree

root = Path(__file__).resolve().parents[1]
version, revision = sys.argv[1:]
if not re.fullmatch(r"(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2,3}", version) or not re.fullmatch("[0-9a-f]{40}", revision):
    sys.exit("Expected a numeric release version and full source commit")
stage = root / "build/distributions"
out = stage / "release" / version
out.mkdir(parents=True, exist_ok=False)
libraries = {"spellsource-common", "spellsource-game", "spellsource-protos", "spellsource-testutils",
             "spellsource-cards-git", "vertx-grpc-common", "vertx-grpc-context-storage",
             "vertx-grpc-client", "vertx-grpc-server"}
artifacts = []
for name in sorted(libraries):
    coordinate = f"com.hiddenswitch:{name}:{version}"
    folder = stage / "maven/com/hiddenswitch" / name / version
    for suffix in (".jar", "-sources.jar", ".pom", ".module"):
        path = folder / (name + "-" + version + suffix)
        if suffix.endswith(".jar"):
            with zipfile.ZipFile(path) as archive:
                fields = email.message_from_bytes(archive.read("META-INF/MANIFEST.MF"))
                if fields["Implementation-Version"] != version or fields["Build-Revision"] != revision:
                    sys.exit(f"Incorrect manifest for {name}")
        elif suffix == ".pom":
            for dep in ElementTree.parse(path).findall(".//{*}dependency"):
                if dep.findtext("{*}groupId") == "com.hiddenswitch" and (
                    dep.findtext("{*}artifactId") not in libraries or dep.findtext("{*}version") != version
                ):
                    sys.exit(f"Unpublished dependency in {path}")
        shutil.copyfile(path, out / path.name)
        artifacts.append(dict(file=path.name, coordinate=coordinate))

for source in ("spellsource-python/src", "spellsource-authoring-sandbox/python"):
    with tempfile.TemporaryDirectory() as temp:
        # Only tracked files. No developer caches, local server JARs or nested checkouts.
        files = subprocess.check_output(["git", "ls-files", "-z", "--", source], cwd=root).decode().split("\0")
        for file in filter(None, files):
            dest = Path(temp) / Path(file).relative_to(source)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(root / file, dest)
        config = Path(temp) / "pyproject.toml"
        config.write_text(re.sub('(?m)^version = ".*"$', f'version = "{version}"', config.read_text(), count=1))
        subprocess.run([sys.executable, "-m", "build", "--wheel", "--outdir", str(out), temp], check=True)
for path in sorted(out.glob("*.whl")):
    with zipfile.ZipFile(path) as archive:
        meta = email.message_from_bytes(archive.read(next(n for n in archive.namelist() if n.endswith(".dist-info/METADATA"))))
        if meta["Version"] != version or not any(n.endswith(".dist-info/RECORD") for n in archive.namelist()):
            sys.exit("Invalid wheel metadata")
        artifacts.append(dict(file=path.name, package=meta["Name"]))
if {a.get("package") for a in artifacts} != {None, "spellsource", "spellsource-art-mcp"}:
    sys.exit("Missing Python wheel")
for artifact in artifacts:
    path = out / artifact["file"]
    artifact.update(bytes=path.stat().st_size, sha256=hashlib.sha256(path.read_bytes()).hexdigest())
(out / "manifest.json").write_text(json.dumps(dict(version=version, commit=revision, artifacts=artifacts), indent=2)+"\n")
(out / "SHA256SUMS").write_text("".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in sorted(out.iterdir())))
