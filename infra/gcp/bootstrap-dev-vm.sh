#!/bin/bash
set -euo pipefail
echo '== INITIAL =='; cat /etc/os-release; uname -m; df -h /
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends git curl ca-certificates python3 python3-venv python3-pip build-essential pkg-config jq ripgrep tmux docker.io docker-cli xz-utils openssh-client
sudo mkdir -p /opt/agentsam-tools
d=$(mktemp -d); trap 'rm -rf "$d"' EXIT; cd "$d"
curl -fsSLO https://go.dev/dl/go1.26.8.linux-amd64.tar.gz
curl -fsSL 'https://go.dev/dl/?mode=json&include=all' | jq -r '.[]|.files[]|select(.filename=="go1.26.8.linux-amd64.tar.gz")|.sha256+"  "+.filename' > go.sha
test -s go.sha; sha256sum -c go.sha
sudo tar -xzf go1.26.8.linux-amd64.tar.gz -C /opt/agentsam-tools
curl -fsSLO https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.xz
curl -fsSL https://nodejs.org/dist/v24.24.0/SHASUMS256.txt | grep ' node-v24.24.0-linux-x64.tar.xz$' | sha256sum -c -
sudo tar -xJf node-v24.24.0-linux-x64.tar.xz -C /opt/agentsam-tools
sudo ln -sfn node-v24.24.0-linux-x64 /opt/agentsam-tools/node
printf '%s\n' 'export PATH="/opt/agentsam-tools/go/bin:/opt/agentsam-tools/node/bin:$PATH"' | sudo tee /etc/profile.d/agentsam-tools.sh >/dev/null
curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable
source /etc/profile.d/agentsam-tools.sh; source "$HOME/.cargo/env"
sudo systemctl enable --now docker
echo '== TOOLCHAIN =='; git --version; go version; rustc --version; cargo --version; node --version; npm --version; python3 --version; sudo docker info --format '{{.OSType}} {{.Architecture}} {{.ServerVersion}}'
sudo docker run --rm hello-world
mkdir -p "$HOME/workspaces"
echo '== DISK =='; df -h /; echo VM_READY
