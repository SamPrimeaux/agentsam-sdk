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
- All raw commands share the bounded Go executor, argv validation, runtime token, cancellation, output receipt,
  and code-execution policy. Raw commands are conservatively write-class at the control plane because options
  can change the effect. An invocation's classification gives more detailed evidence.
- Interactive forms belong in the existing PTY path. Legacy structured reads are not changed.
  Other daemon languages must not advertise Git capabilities they do not implement.

Inventory includes porcelain, plumbing, transport, maintenance, helpers and optional extensions; availability
is discovered at runtime, not presumed from catalog membership. No per-command shell wrappers or separate
SDK Git implementation are necessary. Global Git flags that override repository/policy are not accepted by
the generic executor; repository selection uses cwd, and authorized interactive terminal access remains available.
