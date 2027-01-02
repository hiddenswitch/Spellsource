# Purpose-built warm JDK 25 + Groovy 4 + Python 3 + Besprited Document Server + Lua 5.4 + @hiddenswitch/besprited-mcp v0.7.0 + single-entrypoint headless Unity CLI sandbox image
# Runs non-root (uid 1000) under zero-egress SandboxTemplate/spellsource-authoring-sandbox-workspace.
ARG UNITY_RENDERER_IMAGE=ghcr.io/hiddenswitch/spellsource/hand-renderer:414a14aa@sha256:bbe2baa394729783e09b7ca3a043810c48f26e6942a6763f24f6b6299bd6420a
# Pin the save API's compiler, native VM and editable studies together. No web server runs in the sandbox.
ARG LUAU_TOOLS_IMAGE=ghcr.io/hiddenswitch/spellsource/web:5891b26-1798783110@sha256:37effc5c2c5989f74db5a4a7e6c5c75eb45d6bf5a59faa480d17867e51e888a3
# Keep the regular Python, Besprited, VFX and Gradle environments independent.
# Build with --build-arg WORKSPACE_BASE=<current sandbox digest> for a Blender-only refresh.
ARG WORKSPACE_BASE=workspace
ARG RUNTIME_BASE=with_blender
FROM ubuntu:26.04 AS blender_kit
ARG BLENDER_MCP_REV=5181fa06d5c601e910eb680a0012d20d1203b8d5
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates curl git xz-utils python3-pip
RUN mkdir -p /opt/battlefield/blender && curl --retry 3 -fsSL \
      https://download.blender.org/release/Blender5.2/blender-5.2.1-linux-x64.tar.xz -o /tmp/blender.tar.xz \
    && echo 'a31f524fa99a527d3d52b7f5aaa68c34e1a19d5a1c9473f79c5cc610fd5b10e9  /tmp/blender.tar.xz' | sha256sum -c - \
    && tar -xJf /tmp/blender.tar.xz --strip-components=1 -C /opt/battlefield/blender
RUN git clone https://projects.blender.org/lab/blender_mcp.git /tmp/blender-mcp \
    && git -C /tmp/blender-mcp checkout --detach "${BLENDER_MCP_REV}" \
    && cp -r /tmp/blender-mcp/addon/blender_mcp_addon /opt/battlefield/mcp \
    && pip install --break-system-packages uv==0.12.2
ENV UV_PYTHON_INSTALL_DIR=/opt/battlefield/python
RUN uv venv --python 3.13 /opt/battlefield/venv \
    && uv pip install --python /opt/battlefield/venv/bin/python \
       bpy==5.2.1 OpenEXR==3.5.5 numpy==2.5.3 pillow==12.3.0 mcp==1.30.0 /tmp/blender-mcp/mcp

FROM eclipse-temurin:25-jdk-noble AS jdk
FROM ${UNITY_RENDERER_IMAGE} AS unity_renderer

FROM ${LUAU_TOOLS_IMAGE} AS luau_tools
WORKDIR /spellsource
COPY vfx/validate-luau.cjs spellsource-authoring-sandbox/vfx/
RUN node_modules/.bin/esbuild spellsource-authoring-sandbox/vfx/validate-luau.cjs \
      --bundle --platform=node --format=cjs --external:sharp --outfile=/kit/validate-luau.cjs \
    && mkdir /kit/node_modules \
    && cp -a node_modules/sharp node_modules/@img node_modules/detect-libc node_modules/semver /kit/node_modules/ \
    && cp spellsource-web/skills/spellsource-art/references/*.luau \
          spellsource-web/skills/spellsource-art/assets/status_enchanted_aura.aseprite /kit/

FROM node:26-bookworm AS besprited_mcp
WORKDIR /opt/besprited/mcp
RUN set -eux; \
    curl --retry 3 -fsSL "https://github.com/hiddenswitch/besprited-mcp/releases/download/v0.7.0/hiddenswitch-besprited-mcp-0.7.0.tgz" -o /tmp/besprited-mcp.tgz; \
    echo "ffacc9c58de9f851b452f8acd6c149a88acea9fd04438b014958267028557ba0  /tmp/besprited-mcp.tgz" | sha256sum -c -; \
    printf '{"name":"sandbox-besprited-mcp","private":true,"dependencies":{"@hiddenswitch/besprited-mcp":"file:/tmp/besprited-mcp.tgz"}}\n' > package.json; \
    npm install --omit=dev --no-audit --no-fund; \
    rm /tmp/besprited-mcp.tgz

FROM ubuntu:26.04 AS workspace

RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates curl python3 python3-venv python3-pip python3-websockets \
    liblua5.4-0 libatomic1 libarchive13t64 libjpeg-turbo8 libgif7 libpng16-16t64 \
    libwebpmux3 libwebpdemux2 libfreetype6 libssl3t64 libsdl3-image0 libpixman-1-0 libtinyxml2-11 \
    xvfb xauth libgl1 libgl1-mesa-dri libglib2.0-0t64 libx11-6 libxcursor1 \
    libxrandr2 libxi6 libxinerama1 libxxf86vm1 libasound2t64 libdbus-1-3 \
    && rm -rf /var/lib/apt/lists/*

# Install pinned Besprited runtime-0adbcccc9 (native besprited-document-server + Lua 5.4 live-document runner + WASM web bundle + integrated OTel + revert/discard + native journal replay)
RUN set -eux; \
    mkdir -p /opt/besprited; \
    curl --retry 3 -fsSL "https://github.com/hiddenswitch/besprited-mcp/releases/download/runtime-0adbcccc91fbff032f7d1b40c39cde6af18b41b5/runtime-linux-amd64.tar.gz" -o /tmp/runtime.tar.gz; \
    echo "70e497f8727e856a61df0b29484e4aec96a0d19cf49f44a6544cedff1a73302e  /tmp/runtime.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/runtime.tar.gz -C /opt/besprited; \
    rm /tmp/runtime.tar.gz; \
    test "$(cat /opt/besprited/runtime/REVISION)" = "0adbcccc91fbff032f7d1b40c39cde6af18b41b5"; \
    if ldd /opt/besprited/runtime/bin/besprited-document-server | grep "not found"; then exit 1; fi

COPY --from=jdk /opt/java/openjdk /opt/java/openjdk
COPY --from=besprited_mcp /usr/local/bin/node /usr/local/bin/node
COPY --from=besprited_mcp /opt/besprited/mcp /opt/besprited/mcp
COPY --from=unity_renderer /opt/hand-renderer /opt/spellsource-unity-renderer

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
    LIBGL_ALWAYS_SOFTWARE=1 \
    LP_NUM_THREADS=2 \
    SPELLSOURCE_UNITY_RENDERER_BIN=/opt/spellsource-unity-renderer/HandRenderer.x86_64 \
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
COPY --from=luau_tools /kit/ /opt/spellsource-vfx/
COPY --from=luau_tools /usr/local/bin/ss_luau_cli /opt/spellsource-vfx/
COPY vfx/study.py vfx/pulse-client.conf vfx/badge-relay.luau vfx/ward-cels.luau /opt/spellsource-vfx/
COPY vfx/spellsource-vfx /opt/spellsource-vfx/bin/spellsource-vfx
# Bind only the VFX executable to the art interpreter. Keep the direct renderer
# entrypoint for existing callers and leave the daemon's PATH and environment intact.
RUN sed -i '1c#!/opt/spellsource-sandbox/venv/bin/python3 -I' /opt/spellsource-vfx/bin/spellsource-vfx \
    && chmod 0755 /usr/local/bin/sandbox-besprited-mcp /usr/local/bin/sandbox-besprited-ws-tunnel /opt/spellsource-vfx/bin/spellsource-vfx \
    && ln -s /opt/spellsource-vfx/bin/spellsource-vfx /usr/local/bin/spellsource-vfx \
    && chown -R 1000:1000 /opt/spellsource-unity-renderer

COPY python /opt/spellsource-sandbox/python
RUN python3 -m venv --system-site-packages /opt/spellsource-sandbox/venv \
    && /opt/spellsource-sandbox/venv/bin/pip install --no-cache-dir /opt/spellsource-sandbox/python

COPY build/libs/*-all.jar /opt/spellsource-sandbox/spellsource-authoring-sandbox.jar

USER 1000:1000
WORKDIR /workspace

ENTRYPOINT ["java", "--enable-preview", "--add-opens=java.base/java.lang=ALL-UNNAMED", "-Xms256m", "-Xmx1536m", "-XX:+UseZGC", "-jar", "/opt/spellsource-sandbox/spellsource-authoring-sandbox.jar"]

FROM ${WORKSPACE_BASE} AS with_blender
USER root
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    libegl1 libegl-mesa0 libsm6 libxkbcommon0 libxrender1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=blender_kit /opt/battlefield /opt/battlefield
RUN echo /opt/battlefield/tools > /opt/battlefield/venv/lib/python3.13/site-packages/battlefield.pth
RUN ln -s /opt/battlefield/blender/blender /usr/local/bin/blender \
    && ln -s /opt/battlefield/venv/bin/blender-mcp /usr/local/bin/blender-mcp \
    && /opt/battlefield/venv/bin/python -I -c 'import bpy, blmcp; assert bpy.app.version == (5, 2, 1)' \
    && blender --background --factory-startup --version
USER 1000:1000

# The content volume is mounted read-only and noexec. Keep entry points on the host.
FROM ${RUNTIME_BASE}
USER root
RUN rm -rf /opt/battlefield/tools /usr/local/bin/blender-mcp-bridge \
    && mkdir -p /opt/battlefield/tools /opt/spellsource-examples \
    && echo /opt/battlefield/tools > "$(/opt/spellsource-sandbox/venv/bin/python -I -c 'import sysconfig; print(sysconfig.get_path("purelib"))')/battlefield.pth"
COPY --chmod=755 blender-mcp-bridge /usr/local/bin/blender-mcp-bridge
USER 1000:1000
