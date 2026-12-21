# Purpose-built warm JDK 25 + Groovy 4 + Python 3 + Besprited Document Server + @hiddenswitch/besprited-mcp v0.4.0 sandbox image
# Runs non-root (uid 1000) under zero-egress SandboxTemplate/spellsource-authoring-sandbox-workspace.
FROM eclipse-temurin:25-jdk-noble AS jdk

FROM node:26-bookworm AS besprited_mcp
WORKDIR /opt/besprited/mcp
RUN set -eux; \
    curl --retry 3 -fsSL "https://github.com/hiddenswitch/besprited-mcp/releases/download/v0.4.0/hiddenswitch-besprited-mcp-0.4.0.tgz" -o /tmp/besprited-mcp.tgz; \
    echo "e0d94f1705eb373c0814f944e0378b1fc1a8181bb297a21d9d78939c7f839b5e  /tmp/besprited-mcp.tgz" | sha256sum -c -; \
    printf '{"name":"sandbox-besprited-mcp","private":true,"dependencies":{"@hiddenswitch/besprited-mcp":"file:/tmp/besprited-mcp.tgz"}}\n' > package.json; \
    npm install --omit=dev --no-audit --no-fund; \
    rm /tmp/besprited-mcp.tgz

FROM ubuntu:26.04

RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates curl python3 python3-venv python3-pip python3-websockets \
    libatomic1 libarchive13t64 libjpeg-turbo8 libgif7 libpng16-16t64 \
    libwebpmux3 libwebpdemux2 libfreetype6 libssl3t64 libsdl3-image0 libpixman-1-0 libtinyxml2-11 \
    && rm -rf /var/lib/apt/lists/*

# Install pinned Besprited runtime-0efcc45f1 (native besprited-document-server + WASM web bundle)
# plus the verified v0.4.0 OTel Python server overlay (57c822f1d).
RUN set -eux; \
    mkdir -p /opt/besprited; \
    curl --retry 3 -fsSL "https://github.com/hiddenswitch/besprited-mcp/releases/download/runtime-0efcc45f18d377ad9f447ea587cd156f564fbac0/runtime-linux-amd64.tar.gz" -o /tmp/runtime.tar.gz; \
    echo "a3e43a653a400abc912e664e46dd0f657ee28bbb4331fc6b6e397577488da184  /tmp/runtime.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/runtime.tar.gz -C /opt/besprited; \
    rm /tmp/runtime.tar.gz; \
    test "$(cat /opt/besprited/runtime/REVISION)" = "0efcc45f18d377ad9f447ea587cd156f564fbac0"; \
    curl --retry 3 -fsSL "https://github.com/hiddenswitch/besprited-mcp/releases/download/v0.4.0/besprited-server-57c822f1d.tar.gz" -o /tmp/server-overlay.tar.gz; \
    echo "e694bb59ad32494e1c5b1df5049663d0c2b5e2db0f8e83bcbeae426d0465f46a  /tmp/server-overlay.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/server-overlay.tar.gz -C /opt/besprited/runtime; \
    rm /tmp/server-overlay.tar.gz; \
    if ldd /opt/besprited/runtime/bin/besprited-document-server | grep "not found"; then exit 1; fi

COPY --from=jdk /opt/java/openjdk /opt/java/openjdk
COPY --from=besprited_mcp /usr/local/bin/node /usr/local/bin/node
COPY --from=besprited_mcp /opt/besprited/mcp /opt/besprited/mcp

ENV JAVA_HOME=/opt/java/openjdk \
    PYTHONUNBUFFERED=1 \
    LANG=C.UTF-8 \
    HOME=/tmp \
    SPELLSOURCE_ART_ROOT=/workspace/art \
    SPELLSOURCE_SANDBOX_SOCK=/tmp/spellsource-sandbox.sock \
    BESPRITED_ROOT=/opt/besprited/runtime \
    BESPRITED_DIR=/opt/besprited/runtime/web \
    BESPRITED_WORKER=/opt/besprited/runtime/bin/besprited-document-server \
    BESPRITED_STATE_DIR=/tmp/besprited-state \
    BESPRITED_WORKSPACE_ROOT=/workspace/artifacts \
    BESPRITED_OTEL_INLINE=1 \
    PATH="/opt/spellsource-sandbox/venv/bin:/opt/java/openjdk/bin:/usr/local/bin:${PATH}"

# Ensure non-root uid 1000 sandbox user exists and install fast Unix-socket pods/exec forwarder
RUN (if id -u 1000 >/dev/null 2>&1; then \
       existing_user="$(id -nu 1000)"; \
       if [ "$existing_user" != "sandbox" ]; then usermod -l sandbox -d /home/sandbox -m "$existing_user" || true; fi; \
     else \
       useradd -m -u 1000 -s /bin/bash sandbox; \
     fi) \
    && mkdir -p /opt/spellsource-sandbox /workspace/art /workspace/artifacts \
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
    && chown -R 1000:1000 /opt/spellsource-sandbox /opt/besprited /workspace

COPY besprited/sandbox-besprited-mcp.mjs /usr/local/bin/sandbox-besprited-mcp
COPY besprited/sandbox-besprited-ws-tunnel.py /usr/local/bin/sandbox-besprited-ws-tunnel
RUN chmod 0755 /usr/local/bin/sandbox-besprited-mcp /usr/local/bin/sandbox-besprited-ws-tunnel

COPY python /opt/spellsource-sandbox/python
RUN python3 -m venv --system-site-packages /opt/spellsource-sandbox/venv \
    && /opt/spellsource-sandbox/venv/bin/pip install --no-cache-dir /opt/spellsource-sandbox/python

COPY build/libs/*-all.jar /opt/spellsource-sandbox/spellsource-authoring-sandbox.jar

USER 1000:1000
WORKDIR /workspace

ENTRYPOINT ["java", "--enable-preview", "--add-opens=java.base/java.lang=ALL-UNNAMED", "-Xms256m", "-Xmx1536m", "-XX:+UseZGC", "-jar", "/opt/spellsource-sandbox/spellsource-authoring-sandbox.jar"]
