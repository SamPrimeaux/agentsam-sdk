# AgentSam sandbox image. The sandbox-shim tag must match the installed
# @cloudflare/sandbox package version (1.0.3) or Files raises
# SandboxProtocolError. tmux keeps terminal sessions alive across detaches.
FROM node:24-trixie-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    bash ca-certificates curl git python3 ripgrep tmux \
  && rm -rf /var/lib/apt/lists/*

COPY --from=docker.io/cloudflare/sandbox:1.0.3 /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim

RUN printf 'set -g mouse on\nset -g history-limit 50000\n' > /etc/tmux.conf \
  && mkdir -p /workspace

WORKDIR /workspace

# sleep infinity keeps the container running so exec()/terminal can attach.
CMD ["sleep", "infinity"]
