# Purpose-built ~650 MB warm JDK 25 + Groovy 4 + Python 3.13 authoring sandbox image
# Runs non-root (uid 1000) under zero-egress SandboxTemplate/spellsource-authoring-sandbox.
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    LANG=C.UTF-8 \
    SPELLSOURCE_ART_ROOT=/workspace/art \
    SPELLSOURCE_SANDBOX_SOCK=/tmp/spellsource-sandbox.sock \
    PATH="/opt/spellsource-sandbox/venv/bin:${PATH}"

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      openjdk-25-jdk-headless \
      python3.13 \
      python3.13-venv \
      python3-pip \
    && rm -rf /var/lib/apt/lists/*

# Ensure non-root uid 1000 sandbox user exists and install fast Unix-socket pods/exec forwarder
RUN (id -u 1000 >/dev/null 2>&1 || useradd -m -u 1000 -s /bin/bash sandbox) \
    && mkdir -p /opt/spellsource-sandbox /workspace/art \
    && printf '%s\n' \
      '#!/opt/spellsource-sandbox/venv/bin/python3' \
      'import os, socket, sys' \
      'sock_path = os.environ.get("SPELLSOURCE_SANDBOX_SOCK", "/tmp/spellsource-sandbox.sock")' \
      'payload = sys.stdin.readline().strip()' \
      'with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:' \
      '    s.settimeout(15.0)' \
      '    s.connect(sock_path)' \
      '    s.sendall((payload + "\n").encode("utf-8"))' \
      '    buf = bytearray()' \
      '    while b"\n" not in buf:' \
      '        chunk = s.recv(65536)' \
      '        if not chunk: break' \
      '        buf.extend(chunk)' \
      'sys.stdout.write(buf.decode("utf-8").split("\n", 1)[0] + "\n")' \
      'sys.stdout.flush()' \
      > /usr/local/bin/sandbox-runner-cli \
    && chmod 0755 /usr/local/bin/sandbox-runner-cli \
    && chown -R 1000:1000 /opt/spellsource-sandbox /workspace

COPY python /opt/spellsource-sandbox/python
RUN python3.13 -m venv /opt/spellsource-sandbox/venv \
    && /opt/spellsource-sandbox/venv/bin/pip install --no-cache-dir /opt/spellsource-sandbox/python

COPY build/libs/*-all.jar /opt/spellsource-sandbox/spellsource-authoring-sandbox.jar

USER 1000:1000
WORKDIR /workspace

ENTRYPOINT ["java", "--enable-preview", "--add-opens=java.base/java.lang=ALL-UNNAMED", "-Xms256m", "-Xmx1536m", "-XX:+UseZGC", "-jar", "/opt/spellsource-sandbox/spellsource-authoring-sandbox.jar", "--unix-socket", "/tmp/spellsource-sandbox.sock"]
