# Local Ollama development kit

AgentSam supports Ollama as an **opt-in local development runtime**. Ollama stays on the developer's machine; the `agentsam-sdk` Cloudflare Worker does not receive an Ollama binding and does not run an Ollama model at the edge.

Canonical local defaults:

```text
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen2.5-coder
OLLAMA_EMBED_MODEL=mxbai-embed-large
```

## Setup

```sh
agentsam ollama setup
```

That writes the three values into the current project's `.env` and, when `.agentsam/config.json` exists, records only portable `models.local` metadata (provider + environment variable names). Machine URLs and chosen model values stay in `.env` / `.agentsam/cli.json`, not the committed project manifest. It does **not** silently install software or download models.

Explicit opt-ins are available:

```sh
agentsam engine audit
agentsam engine assets audit
# Only when explicitly needed:
agentsam ollama install
agentsam ollama start
agentsam ollama pull <model>
```

Automatic installation uses Homebrew on macOS/Linux when available, or `winget` on Windows. Hosts without a supported local package manager receive a clear manual-install message instead of running an opaque remote install script.

Model management:

```sh
agentsam ollama status
agentsam ollama list
agentsam ollama pull qwen2.5-coder
```

A pull now requires an explicitly named model; it no longer downloads both defaults. Existing setup flags remain explicit opt-ins, but `setup --pull` requires an explicit `--model` or `--embed-model`. Inventory discovers retained Ollama manifest/blob references even when the engine is stopped or missing; it checks manifest sizes and GGUF headers, not cryptographic integrity or inference compatibility.

For optional disk admission, set `AGENTSAM_LOCAL_MIN_FREE_BYTES` to a nonnegative integer (bytes). Both the internal home filesystem and configured model storage are checked before a pull. A missing configured `OLLAMA_MODELS` root refuses the pull rather than recreating the path. This preflight does not estimate a remote model's download size, reserve disk space, or guarantee available inference RAM. Additional existing model directories may be supplied via `AGENTSAM_MODEL_ROOTS` (platform path separator). The asset audit does not copy or register weights.

MLX discovery prefers the managed interpreter under `AGENTSAM_HOME/runtimes/mlx` (default AgentSam home is `~/.agentsam`); override using `AGENTSAM_MLX_PYTHON`. Set `AGENTSAM_LLAMA_CPP_SERVER` to an explicit llama.cpp binary if needed. Engine defaults are distinct: MLX uses port 8080, llama.cpp uses 8081; configure `AGENTSAM_MLX_ENDPOINT` and `AGENTSAM_LLAMA_CPP_ENDPOINT` independently. A shared legacy `AGENTSAM_LOCAL_ENGINE_ENDPOINT` that resolves both adapters to one service is ambiguous and the registry refuses both. A successful OpenAI-compatible API probe alone is not verified engine identity.

## Local tunnel boundary

For a remote AgentSam session, use the existing **user-hosted terminal tunnel** to execute `agentsam ollama ...` on the user's machine. The local CLI then reaches `127.0.0.1:11434` from that machine.

```text
remote agent
    │
    │ existing terminal tunnel
    ▼
local AgentSam CLI
    │
    └── http://127.0.0.1:11434
         local Ollama process
```

This avoids exposing Ollama's HTTP API to the public internet and avoids pretending that a Cloudflare Worker can reach the developer's loopback interface. A deliberately configured HTTP tunnel can still be supplied with `--base-url`, but it is not the default product path.
