FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    tini xvfb xauth libgl1 libgl1-mesa-dri libglib2.0-0t64 libx11-6 libxcursor1 \
    libxrandr2 libxi6 libxinerama1 libxxf86vm1 libasound2t64 libdbus-1-3 && apt-get clean
ENV HOME=/tmp/hand-renderer LIBGL_ALWAYS_SOFTWARE=1 LP_NUM_THREADS=2 PORT=8096
WORKDIR /opt/hand-renderer
COPY --chown=65532:65532 player/ ./
USER 65532:65532
ENTRYPOINT ["/usr/bin/tini","-g","--","xvfb-run","-a","-s","-screen 0 256x256x24 -nolisten tcp","./HandRenderer.x86_64","-force-glcore","-screen-width","160","-screen-height","200","-screen-fullscreen","0","-job-worker-count","2","-noaudio","-logFile","/dev/stdout"]
