// Generated from packages/agentsam-contracts/schemas/runtime-operations.v1.json. Run node scripts/generate-runtime-operations.mjs.
package gitapi

var readCommands = setOf("status", "log", "show", "diff", "diff-files", "diff-index", "diff-tree", "rev-list", "rev-parse", "shortlog", "describe", "grep", "blame", "annotate", "ls-files", "ls-tree", "cat-file", "for-each-ref", "show-ref", "name-rev", "merge-base", "count-objects", "fsck", "verify-pack", "verify-commit", "verify-tag", "range-diff", "version", "help", "cherry", "whatchanged", "show-branch", "var", "check-ref-format", "check-attr", "check-ignore", "check-mailmap", "archive", "format-patch", "stripspace", "get-tar-commit-id", "merge-tree")
var writeCommands = setOf("add", "rm", "mv", "restore", "commit", "commit-tree", "checkout", "switch", "merge", "rebase", "cherry-pick", "revert", "reset", "apply", "am", "update-index", "update-ref", "symbolic-ref", "mktree", "hash-object", "write-tree", "read-tree", "notes", "init", "gc", "maintenance", "repack", "prune", "pack-objects", "unpack-objects", "index-pack", "bundle", "commit-graph", "multi-pack-index", "worktree", "stash", "branch", "tag", "config", "remote", "sparse-checkout", "submodule", "reflog", "pack-refs", "fast-import", "replace", "bisect", "rerere", "checkout-index", "merge-file", "unpack-file", "update-server-info", "prune-packed", "clean", "credential", "filter-branch", "lfs", "clone", "pull", "fetch")
var networkCommands = setOf("clone", "fetch", "pull", "push", "ls-remote", "fetch-pack", "send-pack")
var codeExecutionCommands = setOf("filter-branch", "difftool", "mergetool", "daemon", "http-backend", "shell", "instaweb", "for-each-repo", "hook", "remote-ext", "sh-setup", "sh-i18n")
var terminalOnlyCommands = setOf("difftool", "mergetool", "gui", "citool", "gitk", "instaweb", "send-email", "imap-send", "web--browse")

var commandDomains = []domain{
	{"Repository lifecycle", []string{"init", "clone"}},
	{"Configuration", []string{"config", "help", "version"}},
	{"Working tree", []string{"status", "add", "rm", "mv", "restore", "clean"}},
	{"Index management", []string{"update-index", "ls-files", "read-tree", "write-tree", "checkout-index"}},
	{"Change analysis", []string{"diff", "diff-files", "diff-index", "diff-tree"}},
	{"Commits", []string{"commit", "commit-tree"}},
	{"Branches", []string{"branch", "switch", "checkout"}},
	{"References", []string{"update-ref", "symbolic-ref", "for-each-ref", "show-ref"}},
	{"Tags and annotations", []string{"tag", "notes"}},
	{"History", []string{"log", "show", "rev-list", "shortlog", "describe"}},
	{"History integration", []string{"merge", "rebase", "cherry-pick", "revert"}},
	{"Parallel workspaces", []string{"worktree", "stash"}},
	{"Search", []string{"grep", "blame", "bisect"}},
	{"Revision resolution", []string{"rev-parse", "merge-base", "name-rev"}},
	{"Remote management", []string{"remote", "ls-remote"}},
	{"Synchronization", []string{"fetch", "pull", "push"}},
	{"Repository composition", []string{"submodule", "sparse-checkout"}},
	{"Patch management", []string{"apply", "am", "format-patch", "range-diff"}},
	{"Object database", []string{"cat-file", "hash-object", "ls-tree", "mktree"}},
	{"Object transport", []string{"pack-objects", "unpack-objects", "bundle"}},
	{"Integrity", []string{"fsck", "verify-pack", "verify-commit", "verify-tag"}},
	{"Recovery", []string{"reflog", "reset"}},
	{"Maintenance", []string{"gc", "maintenance", "repack", "prune"}},
	{"Performance", []string{"commit-graph", "multi-pack-index", "count-objects"}},
	{"Authentication", []string{"credential"}},
}

var featureVersions = map[string][2]int{
	"worktree": {2, 5},
	"switchRestore": {2, 23},
	"sparseCheckout": {2, 25},
	"maintenance": {2, 29},
	"commitGraph": {2, 18},
	"multiPackIndex": {2, 21},
	"partialClone": {2, 22},
	"sha256": {2, 29},
}
