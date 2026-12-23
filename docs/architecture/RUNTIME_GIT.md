# Native Git runtime contract

The canonical vocabulary is `packages/agentsam-contracts/schemas/runtime-operations.v1.json`.
Generate JS, Rust, Go and Python views with `node scripts/generate-runtime-operations.mjs`.
The namespace is additive within the existing runtime protocol; it is not an OS ABI or a binary-version promise.

- Structured operations such as `git.status` and `git.log` retain their original input and output shapes.
- `git.command.<subcommand>` is the native command surface. Input is the existing Git execution input
  (`cwd`, `args`, optional stdin, timeoutMs, maxOutputBytes, encoding, allowCodeExecution).
  Args contain only the subcommand's arguments. Example: `git.command.rev-parse` with `args: ["HEAD"]`.
- `git.execute` takes complete subcommand argv, e.g. `args: ["rev-parse", "HEAD"]`. It also supports
  installed commands and repository aliases that were not known when the catalog was generated.
- `git.discover` lists the actual installed commands, and accepts `cwd` to discover repository-local aliases.
  Each entry gives the operation and whether the args need to include the command. A command not installed
  on the selected host is not advertised as an available named operation.
- All raw commands use the same bounded execution contract in each daemon: native installed Git, argv validation, runtime token, output receipt, timeout,
  and code-execution policy. Go, Rust and Python have independent native process implementations. Raw commands are conservatively write-class at the control plane because options
  can change the effect. An invocation's classification gives more detailed evidence.
- Interactive forms belong in the existing PTY path. Legacy structured reads are not changed.
  The three daemons serve the same structured Git routes and generic invoke envelope; capability discovery is based on their installed Git command inventory.

Inventory includes porcelain, plumbing, transport, maintenance, helpers and optional extensions; availability
is discovered at runtime, not presumed from catalog membership. No per-command shell wrappers or separate
SDK Git implementation are necessary. Global Git flags that override repository/policy are not accepted by
the generic executor; repository selection uses cwd, and authorized interactive terminal access remains available.

## Conformance

Run `node --test test/conformance/git-runtime.test.mjs` with Go, Cargo, Git, Node and Python installed.
It builds and launches all three daemons in disposable homes and repositories, exercises the same
command inventory, auth, structured reads, native writes, remotes, binary receipts, truncation, timeout and
interactive/code-execution refusal. An explicit skip is not parity proof. No daemon is substituted for another.

The operation catalog also owns discovery domains, feature-version floors and baseline policy tables;
regenerate them rather than hand-editing per-language lists.
