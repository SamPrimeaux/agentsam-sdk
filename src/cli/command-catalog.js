/**
 * CLI command catalog — machine-readable authority for help, assist tips, and dispatch hints.
 * Alias ≠ authority: skill tips and SAM operation ids live here so help is not a prose-only dump.
 */

/** @typedef {{ id: string, aliases?: string[], summary: string, topic: string, group: string, skill?: string, operation?: string, common?: boolean, usage?: string[], options?: Array<{ flag: string, description: string }> }} CliCommandEntry */

/** @type {CliCommandEntry[]} */
export const CLI_COMMAND_CATALOG = Object.freeze([
  { id: 'help', group: 'system', aliases: ['-h', '--help'], summary: 'Interactive or topic help from this catalog', topic: 'start', skill: 'agentsam-app-fundamentals', common: true },
  { id: 'doctor', group: 'system', summary: 'Platform diagnostics: CLI, auth, runtime, machine, remote, MCP', topic: 'start', common: true, usage: ['agentsam doctor', 'agentsam doctor --json', 'agentsam doctor --verbose', 'agentsam doctor --catalog'] },
  { id: 'auth', group: 'account', summary: 'Who is authenticated, which credential is used, and how to fix it', topic: 'start', common: true, usage: ['agentsam auth status [--authority api-key|session|account] [--json]', 'agentsam auth inspect [--authority api-key|session|account] [--json]', 'agentsam auth login', 'agentsam auth logout'] },
  { id: 'py', group: 'engineering', summary: 'Manage and use the native Python SDK through the main AgentSam CLI', topic: 'runtime', common: true, usage: ['agentsam py install [--source] [--minimal]', 'agentsam py doctor', 'agentsam py --version', 'agentsam py repl', 'agentsam py mcp --manifest agentsam.mcp.json', 'agentsam py cad <command>'] },
  { id: 'explain', group: 'system', summary: 'Explain a runtime or package from the offline catalog', topic: 'start', usage: ['agentsam explain rust', 'agentsam explain package agentsam-hooks'] },
  { id: 'assist', group: 'system', summary: 'Choose software architecture using deterministic questions', topic: 'start', usage: ['agentsam assist', 'agentsam assist --answers <json> --json'] },
  { id: 'choose', group: 'system', summary: 'Choose an execution runtime from explicit goals', topic: 'start', usage: ['agentsam choose runtime --goal reusable-native-logic'] },
  { id: 'create', group: 'engineering', summary: 'Scaffold a new AgentSam project from a preset', topic: 'create', skill: 'agentsam-app-fundamentals', common: false },
  { id: 'add', group: 'engineering', summary: 'Add an explicit feature/capability selection', topic: 'create', skill: 'agentsam-app-fundamentals' },
  { id: 'plugins', group: 'integrations', summary: 'Browse, install and authorize AgentSam plugins', topic: 'create', skill: 'agentsam-app-fundamentals', usage: ['agentsam plugins', 'agentsam plugins info <key>', 'agentsam plugins install <key>', 'agentsam plugins connect <key>', 'agentsam plugins disconnect <key>'] },
  { id: 'plugin', group: 'integrations', summary: 'Inspect and verify governed plugin products', topic: 'create', usage: ['agentsam plugin inspect <target>', 'agentsam plugin verify <target>', 'agentsam plugin receipt <target>'] },
  { id: 'install', group: 'integrations', summary: 'Install an explicitly selected plugin', topic: 'create', usage: ['agentsam install plugins [name]'] },
  { id: 'skill', group: 'integrations', summary: 'Create, inspect, install, and invoke a specific skill', topic: 'start', usage: ['agentsam skill list', 'agentsam skill inspect <id>', 'agentsam skill create <id>', 'agentsam skill install <path|npm-package> [--alias /trigger]', 'agentsam skill invoke </trigger> [args...]'] },
  { id: 'runtime', group: 'runtime', aliases: ['agentsamd'], summary: 'Manage an AgentSam runtime instance and connect it to an account-owned machine record', topic: 'runtime', common: true, usage: ['agentsam runtime connect                pair this machine with an AgentSam host (guided)', 'agentsam runtime disconnect', 'agentsam runtime status', 'agentsam runtime start | stop', 'agentsam runtime doctor                 check everything and say what to fix', 'agentsam runtime help                   same list, grouped by when you need it'] },
  { id: 'container', group: 'runtime', aliases: ['containers'], summary: 'Apple Container and Docker through one set of container operations: providers, setup, list, create, start, stop, delete, shell', topic: 'runtime', skill: 'agentsam-app-fundamentals', common: true, usage: ['agentsam container providers', 'agentsam container setup --provider apple', 'agentsam container list', 'agentsam container create <name> --image <ref> [--mount src:dst] [--port host:container]', 'agentsam container shell <id>', 'agentsam container delete <id> --yes'] },
  { id: 'terminal', group: 'runtime', summary: 'Device identity, persistent shells and recorded terminal sessions (not conversations)', topic: 'runtime', usage: ['agentsam terminal identity', 'agentsam terminal list [--hosted] [--json]', 'agentsam terminal attach <pty_id>', 'agentsam terminal sessions [list] [--status active|closed] [--json]', 'agentsam terminal shell [--list|--run <command>]', 'agentsam terminal sessions close <term_id>', 'agentsam runtime connect'] },
  { id: 'remote', group: 'runtime', summary: 'Start, inspect, stop and diagnose the AgentSam Remote Control runtime on this machine', topic: 'runtime', common: true, usage: ['agentsam remote [--server <url>] [--debug]', 'agentsam remote start [--via cloudflare|tailscale|ngrok|ssh|url] [--local-only]', 'agentsam remote setup [--server <url>] [--instance-id <id>] [--runtime-name <name>]', 'agentsam remote status [--connection <id>] [--json]', 'agentsam remote whoami [--connection <id>] [--json]', 'agentsam remote doctor [--connection <id>] [--json]', 'agentsam remote enroll-device [--code <code>] [--mode enroll|rotate|recover] [--allow-file-key]', 'agentsam remote refresh-credential [--connection <id>|--instance-id <id>] [--json]', 'agentsam remote stop', 'agentsam remote disconnect [--connection <id>]', 'agentsam remote --logout [--connection <id>] [--forget-device]', 'agentsam remote --report [--no-upload]', 'agentsam remote upgrade-runtime', 'agentsam remote help'] },
  { id: 'rc', group: 'runtime', aliases: ['remote-control'], summary: 'Remote Control menu and account-owned machine management', topic: 'runtime', common: true, usage: ['agentsam rc  # interactive Connect/start, Inspect this machine, List account machines', 'agentsam rc machines list [--service] [--json]', 'agentsam rc machines create [--name <label>] [--lane local|remote|sandbox] [--substrate host|vm|container|sandbox] [--instance-id <id>] [--runtime-name <name>]', 'agentsam rc machines update --connection <conn_id> [--name <label>] [--active|--inactive] [--default|--not-default] [--priority N] [--endpoint-url <https-url>]', 'agentsam rc machines rotate --connection <conn_id>', 'agentsam rc machines revoke --connection <conn_id>', 'agentsam rc machines remove --connection <conn_id>', 'agentsam rc machines tunnel --connection <conn_id> --provider <id> --url <https-url>', 'agentsam rc machines tunnel --connection <conn_id>  # clear tunnel', 'agentsam runtime connect --server <studio-origin> --code <pairing-code>'] },
  { id: 'dev', group: 'engineering', summary: 'Run this project’s npm dev script', topic: 'work', skill: 'agentsam-app-fundamentals' },
  { id: 'inspect', group: 'workspace', summary: 'Bounded repository inspect / authority view', topic: 'work', skill: 'agentsam-app-fundamentals', operation: 'repository.inspect', common: true },
  { id: 'sam', group: 'runtime', aliases: ['os'], summary: 'Inspect the SAM operations runtime, installed handlers and availability', topic: 'runtime', usage: ['agentsam sam status', 'agentsam sam doctor', 'agentsam sam list', 'agentsam sam describe repository.inspect', 'agentsam sam discover background --json', 'agentsam sam media doctor --json', 'agentsam sam media setup'] },
  { id: 'machine', group: 'runtime', summary: 'Machine inspection, evidence crawl, and read-only code reuse proposals', topic: 'work', skill: 'agentsam-app-fundamentals', operation: 'machine.inspect', common: true },
  { id: 'engine', group: 'runtime', summary: 'Discover, audit, benchmark, and govern local AI engines', topic: 'runtime', skill: 'agentsam-app-fundamentals', operation: 'engine.audit', common: true },
  { id: 'package', group: 'engineering', summary: 'Audit, verify, and plan publication of distributable packages', topic: 'work', skill: 'agentsam-progression-guard', operation: 'package.audit', common: true, usage: ['agentsam package audit [--public] [--offline] [--json]', 'agentsam package status <name> [--offline] [--json]', 'agentsam package verify <name> [--offline] [--json]', 'agentsam package publish-plan [--offline] [--json]'] },
  { id: 'merch', group: 'products', summary: 'Preflight designs against portable manufacturing profiles', topic: 'work', skill: 'agentsam-app-fundamentals', operation: 'merch.preflight', common: true, usage: ['agentsam merch profiles', 'agentsam merch build <manifest.json> [--all-compatible]'] },
  { id: 'receipts', group: 'system', summary: 'Inspect receipt proofs and prune ephemeral AgentSam workdirs', topic: 'runtime', skill: 'agentsam-progression-guard', operation: 'receipts.inspect', common: true, usage: ['agentsam receipts list [--limit 20] [--repo <id>]', 'agentsam receipts show <receipt-id>', 'agentsam receipts failures [--repo <id>]', 'agentsam receipts prune [--max-tmp-gb 1.0] [--dry-run]'] },
  { id: 'capabilities', group: 'system', summary: 'Inspect capability contracts, including experimental and package-only APIs', topic: 'create', skill: 'agentsam-app-fundamentals', usage: ['agentsam capabilities', 'agentsam capabilities --account [--json]', 'agentsam capabilities --all', 'agentsam capabilities --inventory --search iamscene', 'agentsam capabilities iamscene.format.import --json'] },
  {
    id: 'setup', group: 'system',
    summary: 'Discover → plan → approve → install capabilities (Homebrew-style)',
    topic: 'start',
    skill: 'agentsam-app-fundamentals',
    common: true,
    usage: [
      'agentsam setup [capability-id] [--dry-run|--yes]',
      'agentsam setup runtime [--profile native_host] [--name <label>] [--lane local|remote|sandbox] [--substrate host|vm|container|sandbox] [--host <origin>] [--endpoint-url <https-url>] [--dry-run|--yes]',
      'agentsam setup --list',
    ],
  },
  { id: 'skills', group: 'integrations', summary: 'Every offered skill with state; guided setup into ~/.agentsam/skills', topic: 'create', skill: 'agentsam-app-fundamentals', common: true, usage: ['agentsam skills', 'agentsam skills <search>', 'agentsam skills info <id>', 'agentsam skills setup', 'agentsam skills setup --all -y', 'agentsam skills <id-or-alias> --references'] },
  { id: 'context', group: 'workspace', summary: 'Git + bridge context and optional instruction/profile preview', topic: 'work', skill: 'agentsam-app-fundamentals', usage: ['agentsam context --json', 'agentsam context --instructions [--agent-profile <name>] --json'] },
  {
    id: 'status', group: 'system',
    summary: 'Account, models, terminal, and deploy status',
    topic: 'runtime',
    skill: 'agentsam-progression-guard',
    common: true,
    usage: ['agentsam status [--offline] [--no-discover] [--json] [-i|--interactive]'],
    options: [
      { flag: '--offline', description: 'Skip network-dependent status probes.' },
      { flag: '--no-discover', description: 'Skip provider model discovery.' },
      { flag: '--json', description: 'Emit the machine-readable status + next-action plan.' },
      { flag: '-i, --interactive', description: 'Open the interactive next-action menu.' },
    ],
  },
  { id: 'db', group: 'products', summary: 'Discover account-connected stores; list, create and delete D1 databases; full table and row CRUD; manage project SQLite', topic: 'runtime', skill: 'agentsam-app-fundamentals', usage: ['agentsam db sources', 'agentsam db databases', 'agentsam db create <name> [--account <id>] [--location wnam|enam|weur|eeur|apac|oc]', 'agentsam db remove <database> --confirm <exact-name>', 'agentsam db tables <database>', 'agentsam db describe <database> <table>', 'agentsam db sql <database> "<statement>" [--yes] [--confirm-destructive]', 'agentsam db inspect <database>', 'agentsam db query <database> \"SELECT name FROM sqlite_schema\"', 'agentsam db write <database> \"CREATE TABLE ...\"', 'agentsam db delete <database> \"DELETE FROM ...\"', 'agentsam db select knowledge d1 <database>', 'agentsam db schema --remote --binding DB --config wrangler.toml --limit 100 --offset 0 --json', 'agentsam db status', 'agentsam db init', 'agentsam db migrate'] },
  { id: 'models', group: 'agent', summary: 'Discover machine-local provider models and signed-in account-vault model inventory', topic: 'start', skill: 'agentsam-app-fundamentals', common: true, usage: ['agentsam models', 'agentsam models --all', 'agentsam models --json', 'agentsam models --local-only', 'agentsam models --no-discover', 'agentsam models --setup'] },
  { id: 'settings', group: 'account', summary: 'Your full account settings: notifications, preferences, rules, skills, hooks, agents, memory, MCPs, storage, browser, policy, GitHub App', topic: 'start', skill: 'agentsam-app-fundamentals', common: true, usage: ['agentsam settings areas', 'agentsam settings rules', 'agentsam settings preferences set showRuntimeReceipts=true', 'agentsam settings hooks disable <id>', 'agentsam settings skills add --file skill.json', 'agentsam settings notifications', 'agentsam settings notifications --channel push=on --phone +15551234567'] },
  { id: 'imessage', group: 'account', summary: 'iMessage notifications on this Mac: status, test, allowlist, pump, install', topic: 'runtime', skill: 'agentsam-app-fundamentals', usage: ['agentsam imessage status', 'agentsam imessage test', 'agentsam imessage pump [--once]', 'agentsam imessage install'] },
  { id: 'hooks', group: 'integrations', aliases: ['hook'], summary: 'Inspect lifecycle hooks, sources, and execution receipts', topic: 'runtime', skill: 'agentsam-app-fundamentals', common: true, usage: ['agentsam hooks status', 'agentsam hooks list', 'agentsam hooks executions [--limit N]', 'agentsam hooks init'] },
  { id: 'providers', group: 'agent', summary: 'Configure machine-local provider credentials using secure OS-backed storage; account vault credentials remain Worker-owned', topic: 'start', skill: 'agentsam-app-fundamentals', usage: ['agentsam providers', 'agentsam providers status [provider] [--verify] [--json]', 'agentsam providers add <provider> [--from-env NAME|--from-stdin]', 'agentsam providers verify [provider] [--json]', 'agentsam providers remove <provider> [--yes]'] },
  { id: 'credentials', group: 'account', aliases: ['credential'], summary: 'Audit credential evidence, verification coverage and drift (never prints secrets)', topic: 'start', skill: 'agentsam-app-fundamentals', common: true, usage: ['agentsam credentials audit [--local] [--no-network|--no-verify] [--names-only] [--json]', 'agentsam credentials remediate -- <provider argv>'] },
  { id: 'cheat-sheet', group: 'system', aliases: ['cheatsheet'], summary: 'Organized command groups (gcloud-like)', topic: 'start', skill: 'agentsam-app-fundamentals', common: true },
  { id: 'env', group: 'account', summary: 'Provider profile / shell loader helpers', topic: 'start', skill: 'agentsam-app-fundamentals' },
  { id: 'api-key', group: 'account', aliases: ['apikey', 'api-keys'], summary: 'Provision and manage account-delegated and resource-scoped AgentSam credentials', topic: 'start', skill: 'agentsam-app-fundamentals', common: true, usage: ['agentsam api-key create [--name <label>] [--kind account|service] [--client-type cli|ci|agent|integration]', '  [--scope <capability>]... [--permissions all|read-only|custom] [--expires never|30d|90d|1y]', '  [--subject-type account|repo|instance|connection] [--subject-id <resource_id>]', '  [--store keychain|vault|none] [--activate] [--host <studio-origin>]', 'agentsam api-key scopes [--authority api-key|session|account] [--json]', 'agentsam api-key bridge --scope <capability> --store keychain --activate', 'agentsam api-key list [--json]', 'agentsam api-key rotate [--id <credential_id>|--active] [--store keychain|vault|none]', 'agentsam api-key revoke --id <credential_id>'] },
  { id: 'login', group: 'account', summary: 'Sign in and persist machine-local session', topic: 'start', skill: 'agentsam-app-fundamentals' },
  { id: 'logout', group: 'account', summary: 'Sign out locally', topic: 'start', skill: 'agentsam-app-fundamentals' },
  { id: 'whoami', group: 'account', summary: 'Verified account identity, credential scopes and observed capabilities', topic: 'start', skill: 'agentsam-app-fundamentals', common: true, usage: ['agentsam whoami [--authority api-key|session|account] [--local] [--json]'] },
  { id: 'session', group: 'agent', aliases: ['sessions'], summary: 'List and resume local conversations; inspect account-owned hosted metadata', topic: 'start', common: true, usage: ['agentsam session list [--cwd <path>] [--json]', 'agentsam session list --hosted [--since <unix-seconds>] [--json]', 'agentsam session resume [session-id] [--cwd <path>]'] },
  { id: 'agent', group: 'agent', summary: 'Discover and execute local or interoperable agents', topic: 'work', common: true, usage: ['agentsam agent list', 'agentsam agent list --registry', 'agentsam agent list --json', 'agentsam agent discover <agent-url>', 'agentsam agent run --prompt "Describe this repository"', 'agentsam agent run --prompt "Describe this repository" --json', 'agentsam agent run --prompt <text> --model <id>', 'agentsam agent run --protocol acp --trust-agent --prompt <text> -- <program> [args...]', 'agentsam agent run --protocol a2a <endpoint> --prompt <text> --stream', 'agentsam agent run --protocol a2a <endpoint> --prompt <text> --async'] },
  { id: 'acp', group: 'integrations', summary: 'Agent Client Protocol editor integration and agent registry', topic: 'runtime', usage: ['agentsam acp serve', 'agentsam --cwd <dir> acp serve', 'agentsam acp serve --login', 'agentsam acp serve --login --github', 'agentsam acp serve --login --google', 'agentsam acp registry [id] [--json]', 'agentsam acp manifest [--json]', 'agentsam acp launch <id> --trust-agent --install --prompt <text> [--json]', 'agentsam acp connect --trust-agent --prompt <text> [--json] -- <program> [args...]'] },
  { id: 'a2a', group: 'integrations', summary: 'Agent-to-Agent protocol discovery, delegation and task lifecycle', topic: 'runtime', usage: ['agentsam a2a discover <origin-or-card-url> [--json]', 'agentsam a2a send <endpoint> --prompt <text>', 'agentsam a2a send <endpoint> --prompt <text> --stream', 'agentsam a2a send <endpoint> --prompt <text> --async', 'agentsam a2a task get <endpoint> <task-id>', 'agentsam a2a task cancel <endpoint> <task-id>', 'agentsam a2a task watch <endpoint> <task-id>', 'agentsam a2a task list <endpoint>', 'agentsam a2a serve', 'agentsam a2a serve --port <number>', 'agentsam a2a discover --local', 'agentsam a2a send --local --prompt <text> --async', 'agentsam a2a task list --local'] },
  { id: 'resume', group: 'agent', summary: 'Resume local sessions or list account-owned hosted metadata', topic: 'start', skill: 'agentsam-app-fundamentals', usage: ['agentsam resume [session-id]', 'agentsam resume --list [--cwd <path>]', 'agentsam resume --list --hosted [--since <unix-seconds>] [--json]', 'agentsam resume [session-id] --cwd <path> [--json]'] },
  { id: 'geaux', group: 'agent', summary: 'Open the engineering companion or run a bounded engineering task', topic: 'work', skill: 'agentsam-geaux', usage: ['agentsam geaux', 'agentsam geaux --prompt <text> [--model <provider:model>] --json'] },
  { id: 'exec', group: 'agent', summary: 'Run one AgentSam turn noninteractively with scoped capabilities and permissions', topic: 'work', skill: 'agentsam-app-fundamentals', usage: ['agentsam exec --prompt-file <file> --cwd <directory> --model <provider:model> --approval-mode <pending|prompt> --json', 'agentsam exec --prompt <text> --cwd <directory> [--session-id <id>] [--credential-source machine|account_vault] [--agent-profile <name>] --json'] },
  { id: 'open', group: 'system', aliases: ['desktop'], summary: 'Launch AgentSam.app or open a project directory', topic: 'start', skill: 'agentsam-app-fundamentals', common: true, usage: ['agentsam open', 'agentsam open .', 'agentsam open <directory> [--app <bundle-path>] [--json]', 'agentsam open --app <bundle-path>', 'agentsam open --migration-status [--json]'], options: [{ flag: '--app <bundle-path>', description: 'Use an explicitly selected AgentSam.app bundle' }, { flag: '--json', description: 'Report the launch request as JSON (never includes the handoff token)' }, { flag: '--quiet', description: 'Do not print a successful launch request' }, { flag: '--migration-status', description: 'Read-only bundle-identity migration preflight; returns nonzero if legacy state or conflicts block cutover' }] },
  { id: 'shell', group: 'agent', summary: 'Interactive slash-command shell', topic: 'inside', skill: 'agentsam-app-fundamentals', usage: ['agentsam shell [--agent-profile <name>]'] },
  { id: 'ollama', group: 'runtime', summary: 'Local Ollama setup/status/models', topic: 'runtime', skill: 'agentsam-app-fundamentals' },
  { id: 'tunnel', group: 'runtime', summary: 'Make this computer reachable through Cloudflare, Tailscale, ngrok, SSH or your own address', topic: 'runtime', skill: 'agentsam-cloudflare-workers', usage: ['agentsam tunnel', 'agentsam tunnel providers', 'agentsam tunnel start --via <cloudflare|tailscale|ngrok|ssh>'] },
  { id: 'connections', group: 'runtime', aliases: ['connection'], summary: 'Inspect execution connections', topic: 'runtime', skill: 'agentsam-cloudflare-workers' },
  { id: 'compute', group: 'runtime', summary: 'Provider-neutral runtime inventory, capability selection and setup planning', topic: 'runtime', skill: 'agentsam-app-fundamentals', common: true, usage: ['agentsam compute list [--provider <id>] [--substrate <kind>]', 'agentsam compute inspect <runtime-id>', 'agentsam compute select --capability exec,filesystem', 'agentsam compute plan [--profile <id>]', 'agentsam compute providers'] },
  { id: 'google-cloud', group: 'products', aliases: ['gcp', 'gcloud'], summary: 'Google Cloud auth, projects, Compute Engine, IAM and billing', topic: 'runtime', skill: 'agentsam-app-fundamentals', common: true },
  { id: 'billing', group: 'account', aliases: ['costs'], summary: 'Billing account relationships (not --billing-project)', topic: 'runtime', skill: 'agentsam-app-fundamentals' },
  { id: 'update', group: 'system', summary: 'Component update preview (gcloud-like)', topic: 'runtime', skill: 'agentsam-app-fundamentals' },
  { id: 'deploy', group: 'engineering', summary: 'Graduate intentionally to cloud', topic: 'runtime', skill: 'agentsam-progression-guard', common: true },
  { id: 'deploy-receipt', group: 'engineering', summary: 'Merkle deploy/checkpoint receipts', topic: 'runtime', skill: 'agentsam-progression-guard' },
  { id: 'cloudflare', group: 'products', aliases: ['cf'], summary: 'Wrangler reads + Worker CPU profiles', topic: 'runtime', skill: 'agentsam-cloudflare-workers' },
  { id: 'go', group: 'engineering', summary: 'Go product discover/build/deploy', topic: 'runtime', skill: 'agentsam-cloudflare-workers' },
  { id: 'rust', group: 'engineering', aliases: ['wasm', 'rapid-rust'], summary: 'Rust/Wasm scaffold, doctor, check, build, dev, explicit deploy', topic: 'runtime', skill: 'agentsam-cloudflare-workers' },
  {
    id: 'mcp', group: 'integrations',
    summary: 'Create MCP servers, connect remote servers, and inspect tools',
    topic: 'runtime',
    skill: 'agentsam-cloudflare-workers',
    usage: [
      'agentsam mcp connection list',
      'agentsam mcp connection add <name> --client <client>',
      'agentsam mcp connection register <name> --url <https-url> --trust-server',
      'agentsam mcp connection connect inneranimalmedia',
      'agentsam mcp connection remove <name>',
      'agentsam mcp connection status <name>',
      'agentsam mcp discover catalog',
      'agentsam mcp discover bundles',
      'agentsam mcp discover templates',
      'agentsam mcp tools list <server>',
      'agentsam mcp tools call <server> --tool <tool>',
      'agentsam mcp factory create',
      'agentsam mcp factory create my-mcp-server --runtime node --transport stdio',
      'agentsam mcp factory create my-mcp-server --runtime python --transport stdio',
      'agentsam mcp factory create my-mcp-server --runtime node --transport streamable_http --oauth',
      'agentsam mcp factory create my-mcp-server --runtime cloudflare-worker --transport streamable_http --oauth',
      'agentsam mcp factory validate [<project-dir>]',
      'agentsam mcp factory inspect [<project-dir>]',
      'agentsam mcp factory install [<project-dir>]',
      'agentsam mcp factory test [<project-dir>]',
      'agentsam mcp factory build [<project-dir>]',
      'agentsam mcp factory dev [<project-dir>]',
      'agentsam mcp factory deploy [<project-dir>]',
      'agentsam mcp client list',
      'agentsam mcp client install <server> --client <client>',
      'agentsam mcp client remove <server> --client <client>',
      'agentsam mcp permissions scopes <bundle>',
      'agentsam mcp diagnostics doctor [server]',
      'agentsam mcp diagnostics status [server]',
      'agentsam mcp create <name> [options]',
      'agentsam mcp factory create <name> --runtime node --transport streamable_http --oauth --issuer <url> --audience <url>',
      'agentsam mcp project-tools <dir> --trust-project',
      'agentsam mcp project-call <dir> --trust-project --tool <name> [--input <json>] [--write]',
      'agentsam mcp register <name> --url <https-url> [--write]',
      'agentsam mcp serve-workspace <root> --workspace-id <id> --connection-id <id>',
      'agentsam mcp add <name> [--client <client>|all] [--url <url>]',
      'agentsam mcp connect inneranimalmedia [--write]',
      'agentsam mcp list [--catalog|--bundles] [--json]',
      'agentsam mcp tools <name> [--json]',
      'agentsam mcp call <name> --tool <tool> --input <json> [--json]',
      'agentsam mcp doctor [<name>] [--json]',
    ],
  },
  { id: 'eval', group: 'engineering', summary: 'Context fixtures and live eval telemetry', topic: 'runtime', skill: 'agentsam-app-fundamentals' },
  { id: 'ast', group: 'workspace', summary: 'Inspect live code AST and creative resource objects without an index', topic: 'work', common: true, usage: ['agentsam ast symbols NAME [--cwd PATH]', 'agentsam ast match --pattern PATTERN --lang python [--cwd PATH]', 'agentsam ast scene FILE.gltf [--cwd PATH]', 'agentsam ast cad FILE.json [--cwd PATH]'] },
  { id: 'document', group: 'workspace', summary: 'Inspect and extract PDFs locally with page-level evidence', topic: 'work', usage: ['agentsam document doctor', 'agentsam document inspect FILE.pdf', 'agentsam document extract FILE.pdf --output NEW_DIRECTORY [--start-page N] [--end-page N] [--render] [--ocr auto|off|required]'] },
  { id: 'index', group: 'workspace', summary: 'Plan/run incremental AST (+ optional embeddings)', topic: 'work', skill: 'agentsam-codebaseindex', operation: 'codebaseindex.ingest' },
  { id: 'search', group: 'workspace', summary: 'Retrieve indexed code/text', topic: 'work', skill: 'agentsam-codebaseindex' },
  { id: 'memory', group: 'agent', summary: 'Source-backed long-horizon memory via authorized remote MCP', topic: 'work',
    usage: ['agentsam memory remote doctor', 'agentsam memory remote search "query" [--json]',
      'agentsam memory remote commit --key decision:area:slot --title "Decision" --file decision.md [--apply]'] },
  {
    id: 'repo', group: 'workspace',
    summary: 'Repository snapshot / observations',
    topic: 'work',
    skill: 'agentsam-app-fundamentals',
    operation: 'repository.inspect',
    usage: [
      'agentsam repo [snapshot] [--cwd <path>] [--churn-days <days>] [--save] [--json]',
      'agentsam repo history [--cwd <path>]',
      'agentsam repo compare [--cwd <path>]',
    ],
    options: [
      { flag: '--json', description: 'Emit the full deterministic repository-intelligence receipt.' },
      { flag: '--save', description: 'Persist the observation for history/compare.' },
      { flag: '--churn-days <days>', description: 'Set the Git churn window (1..3650).' },
      { flag: '--cwd <path>', description: 'Inspect another repository root.' },
    ],
  },
  { id: 'init', group: 'workspace', summary: 'Adopt or reconcile an existing repository and observe system status; scaffold new projects', topic: 'create', skill: 'agentsam-app-fundamentals', usage: ['agentsam init [.] [--cwd PATH] [--yes] [--offline|--live] [--no-discover] [--json]', 'agentsam init --name NAME'] },
  { id: 'codebaseindex', group: 'workspace', aliases: ['ingest', 'codebase-index'], summary: 'Guided codebase ingest: materials, allowlist, embeddings, storage', topic: 'work', skill: 'agentsam-codebaseindex', operation: 'codebaseindex.ingest', common: true },
  { id: 'site', group: 'products', summary: 'Project-scoped site.scrape crawl and evidence', topic: 'work', skill: 'agentsam-app-fundamentals', operation: 'site.scrape' },
  { id: 'brand', group: 'products', summary: 'Deterministic brand intelligence', topic: 'work', skill: 'agentsam-app-fundamentals', operation: 'brand.scan' },
  { id: 'design', group: 'products', summary: 'Find and read saved Local Studio designs and scenes', topic: 'work', common: true, usage: ['agentsam design list [--source canvas|scene|all] [--kind <kind>] [--json]', 'agentsam design get <canvas_id|sketch_id> [--revision <n>] [--expect-hash <sha256>] [--json]', 'agentsam design history <canvas_id> [--json]'] },
  { id: 'workflows', group: 'engineering', aliases: ['workflow'], summary: 'See, create, review and edit your workflows, and watch their runs', topic: 'work', common: true, usage: ['agentsam workflows list [--all]', 'agentsam workflows review <name>', 'agentsam workflows runs [name]', 'agentsam workflows create <name>', 'agentsam workflows edit <name>', 'agentsam workflows local list', 'agentsam workflows local review <distribution-name>', 'agentsam workflows local run <distribution-name>', 'agentsam workflows local verify <receipt.json>'] },
  { id: 'plan', group: 'engineering', summary: 'Inspect, select, revise and advance your engineering mission', topic: 'work', skill: 'agentsam-app-fundamentals', usage: ['agentsam plan', 'agentsam plan select', 'agentsam plan next', 'agentsam plan goap', 'agentsam plan review', 'agentsam plan start next'] },
  { id: 'security', group: 'workspace', aliases: ['sca'], summary: 'Dependency + trust-boundary scan', topic: 'work', skill: 'agentsam-progression-guard', operation: 'security.scan', common: true },
  { id: 'merkle', group: 'workspace', summary: 'File integrity snapshots and explorer', topic: 'work', skill: 'agentsam-app-fundamentals' },
  { id: 'cad', group: 'products', summary: 'CAD: project tools (design_project_*/design_model_*), Blender/OpenSCAD/FreeCAD, OCCT native via design_model_build', topic: 'work', skill: 'agentsam-app-fundamentals', operation: 'cad.blender.inspect' },
  { id: 'robotics', group: 'products', summary: 'SAM Robotics: robotics.scene.inspect/object.locate/grasp.plan/motion.plan/validate/simulate/execute/verify, robot.home, execution.cancel (model: never)', topic: 'work', skill: 'agentsam-app-fundamentals', operation: 'robotics.scene.inspect' },
  { id: 'dockerize', group: 'runtime', summary: 'Build/run supported containers', topic: 'create', skill: 'agentsam-app-fundamentals' },
  { id: 'mini', group: 'products', summary: 'Create a small local gadget', topic: 'create', skill: 'agentsam-jr-dev' },
  { id: 'recon', group: 'workspace', summary: 'Bounded-worker packets + finding reports', topic: 'work', skill: 'agentsam-app-fundamentals' },
  { id: 'autorag', group: 'products', summary: 'AutoRAG configure/probe helpers', topic: 'work', skill: 'agentsam-codebaseindex' },
  { id: 'identity', group: 'account', summary: 'Identity portal, providers, protocol surfaces', topic: 'create', skill: 'agentsam-app-fundamentals' },
  { id: 'scaffold', group: 'engineering', summary: 'Generate CMS or worker-api starter', topic: 'create', skill: 'agentsam-jr-dev' },
  { id: 'run', group: 'agent', aliases: ['runs'], summary: 'Inspect and control AgentSam runs across local or hosted control planes', topic: 'work', skill: 'agentsam-app-fundamentals', usage: ['agentsam run start --objective <text> [--model <key>] [--runtime-connection <id>] [--json]', 'agentsam run get|tree|events|watch|cancel|receipt <run_id> [--json]', 'agentsam run spawn <parent_run_id> --objective <text> [--json]', 'agentsam run get <run_id> [--local-db | --url <base-url>]'] },
  { id: 'goals', group: 'engineering', aliases: ['goal'], summary: 'List and manage shared account goals', topic: 'inside', skill: 'agentsam-app-fundamentals',
    usage: [
      'agentsam goals list [--json]',
      'agentsam goals set "<title>" [--personal] [--description "<text>"]',
      'agentsam goals status <goal-id> <active|paused|completed>',
      'agentsam goals step <goal-id> "<title>"',
      'agentsam goals link <goal-id> <ticket-id>',
    ],
  },
  { id: 'goap', group: 'engineering', summary: 'Inspect local GOAP and manage shared repository goals', topic: 'inside', skill: 'agentsam-app-fundamentals',
    usage: [
      'agentsam goap status --json',
      'agentsam goap goal',
      'agentsam goap plan --local',
      'agentsam goap why --local',
      'agentsam goap list [--json]',
      'agentsam goap new "<title>" [--priority P1] [--subsystem <name>]',
      'agentsam goap switch <ticket-id>',
      'agentsam goap close [ticket-id] [--status shipped|abandoned|blocked]',
    ],
  },
  { id: 'app', group: 'products', aliases: ['apps'], summary: 'Bundled AgentSam apps launcher', topic: 'create', skill: 'agentsam-app-fundamentals' },
]);

const byId = new Map();
for (const entry of CLI_COMMAND_CATALOG) {
  byId.set(entry.id, entry);
  for (const alias of entry.aliases || []) byId.set(alias, entry);
}

/**
 * @param {string} name
 * @returns {CliCommandEntry|null}
 */
export function getCliCommand(name) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return null;
  return byId.get(key) || null;
}

export function listCliCommands(options = {}) {
  let rows = [...CLI_COMMAND_CATALOG];
  if (options.topic) rows = rows.filter((r) => r.topic === options.topic);
  if (options.group) rows = rows.filter((r) => r.group === options.group);
  if (options.search) {
    const terms = String(options.search).toLowerCase().trim().split(/\s+/).filter(Boolean);
    rows = rows.filter((r) => terms.every((term) => [r.id, r.group, ...(r.aliases || []), r.summary, ...(r.usage || [])].join(' ').toLowerCase().includes(term)));
  }
  if (options.common) rows = rows.filter((r) => r.common);
  return rows;
}

/**
 * Machine baseline: every command surfaces how to load its skill from inside the CLI.
 * @param {CliCommandEntry|string} entryOrId
 * @param {{ write?: (s: string) => void, quiet?: boolean }} [options]
 */
export function printAssistTip(entryOrId, options = {}) {
  if (options.quiet) return;
  // Never contaminate machine JSON streams.
  if (options.json || process.argv.includes('--json') || process.argv.includes('--format=json')) return;
  const entry = typeof entryOrId === 'string' ? getCliCommand(entryOrId) : entryOrId;
  if (!entry?.skill) return;
  const write = options.write || ((s) => process.stderr.write(s));
  const op = entry.operation ? ` · sam.invoke("${entry.operation}")` : '';
  write(`  tip: use skill ${entry.skill}   (agentsam skills ${entry.skill})${op}\n`);
}

/**
 * Suggest close command ids for unknown input.
 * @param {string} name
 * @param {number} [limit]
 */
export function suggestCliCommands(name, limit = 5) {
  const q = String(name || '').toLowerCase();
  if (!q) return listCliCommands({ common: true }).slice(0, limit);
  return CLI_COMMAND_CATALOG
    .map((entry) => {
      const hay = [entry.id, ...(entry.aliases || []), entry.summary].join(' ').toLowerCase();
      let score = 0;
      if (entry.id.startsWith(q) || (entry.aliases || []).some((a) => a.startsWith(q))) score += 3;
      if (hay.includes(q)) score += 1;
      for (const t of q.split(/[^a-z0-9]+/).filter(Boolean)) {
        if (hay.includes(t)) score += 1;
      }
      return { entry, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
    .slice(0, limit)
    .map((x) => x.entry);
}

export const CLI_HELP_TOPICS = Object.freeze([
  { id: 'start', label: 'Start / resume', summary: 'Enter AgentSam, resume work, identity, models.' },
  { id: 'work', label: 'Build / inspect', summary: 'Repository intelligence, ingest, security, brand.' },
  { id: 'runtime', label: 'Runtime / terminal', summary: 'Local, remote, sandbox, and deployment controls.' },
  { id: 'inside', label: 'Inside AgentSam', summary: 'Shell and GOAP surfaces.' },
  { id: 'create', label: 'Create / extend', summary: 'Scaffold, add capabilities, identity, skills.' },
]);

/** Task-oriented presentation groups. Legacy topic ids retain their compatibility semantics. */
export const CLI_COMMAND_GROUPS = Object.freeze([
  { id: 'agent', label: 'Agent & sessions', summary: 'Models, executions, conversation history and runs.' },
  { id: 'workspace', label: 'Workspace', summary: 'Repository context, indexing, inspection and integrity.' },
  { id: 'runtime', label: 'Runtime & machines', summary: 'Execution environments, device identity, terminal and transport.' },
  { id: 'integrations', label: 'Integrations', summary: 'MCP, ACP, A2A, skills, plugins and hooks.' },
  { id: 'engineering', label: 'Engineering', summary: 'Create, build, test, deploy and coordinate work.' },
  { id: 'account', label: 'Account & access', summary: 'Identity, credentials, billing and preferences.' },
  { id: 'products', label: 'Products & tools', summary: 'Product apps, cloud providers and specialist tools.' },
  { id: 'system', label: 'System', summary: 'Installation, diagnostics, updates, help and desktop.' },
]);
