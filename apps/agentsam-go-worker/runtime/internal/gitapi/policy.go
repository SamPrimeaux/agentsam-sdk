package gitapi

import (
	"regexp"
	"strings"
)

// Classes describe what a Git invocation can do. They are reported with every
// execution so the authorizing layer can decide on evidence instead of parsing
// argv itself. Only executes_code is enforced here, because it lets Git run a
// program the caller named, which needs an explicit allowCodeExecution.
const (
	classRead           = "read"
	classWrite          = "write"
	classNetwork        = "network"
	classDestructive    = "destructive"
	classHistoryRewrite = "history_rewrite"
	classExecutesCode   = "executes_code"
	classCredentials    = "credentials"
)

func setOf(names ...string) map[string]bool {
	out := make(map[string]bool, len(names))
	for _, name := range names {
		out[name] = true
	}
	return out
}

var readCommands = setOf("status", "log", "show", "diff", "diff-files", "diff-index", "diff-tree", "rev-list", "rev-parse",
	"shortlog", "describe", "grep", "blame", "annotate", "ls-files", "ls-tree", "cat-file", "for-each-ref", "show-ref",
	"name-rev", "merge-base", "count-objects", "fsck", "verify-pack", "verify-commit", "verify-tag", "range-diff",
	"version", "help", "cherry", "whatchanged", "show-branch", "var", "check-ref-format", "check-attr", "check-ignore",
	"check-mailmap", "archive", "format-patch", "stripspace", "get-tar-commit-id", "merge-tree")

var writeCommands = setOf("add", "rm", "mv", "restore", "commit", "commit-tree", "checkout", "switch", "merge", "rebase",
	"cherry-pick", "revert", "reset", "apply", "am", "update-index", "update-ref", "symbolic-ref", "mktree", "hash-object",
	"write-tree", "read-tree", "notes", "init", "gc", "maintenance", "repack", "prune", "pack-objects", "unpack-objects",
	"index-pack", "bundle", "commit-graph", "multi-pack-index", "worktree", "stash", "branch", "tag", "config", "remote",
	"sparse-checkout", "submodule", "reflog", "pack-refs", "fast-import", "replace", "bisect", "rerere", "checkout-index",
	"merge-file", "unpack-file", "update-server-info", "prune-packed", "clean", "credential", "filter-branch", "lfs", "clone", "pull", "fetch")

var networkCommands = setOf("clone", "fetch", "pull", "push", "ls-remote", "fetch-pack", "send-pack")

// Commands that run another program by design, or that cannot work without a person.
var codeExecutionCommands = setOf("filter-branch", "difftool", "mergetool", "daemon", "http-backend", "shell", "instaweb", "for-each-repo", "hook", "remote-ext", "sh-setup", "sh-i18n")
var terminalOnlyCommands = setOf("difftool", "mergetool", "gui", "citool", "gitk", "instaweb", "send-email", "imap-send", "web--browse")

var dangerousConfigKey = []*regexp.Regexp{
	regexp.MustCompile(`^core\.(sshcommand|fsmonitor|hookspath|pager|editor|askpass|gitproxy)$`),
	regexp.MustCompile(`^(sequence\.editor|diff\.external|uploadpack\.packobjectshook|protocol\.ext\.allow)$`),
	regexp.MustCompile(`^gpg(\.[^.]+)?\.program$`),
	regexp.MustCompile(`^credential(\..+)?\.helper$`),
	regexp.MustCompile(`^(diff|merge)\..+\.(command|textconv|driver)$`),
	regexp.MustCompile(`^filter\..+\.(clean|smudge|process)$`),
	regexp.MustCompile(`^(difftool|mergetool|browser|man)\..+\.(cmd|path)$`),
}

func isDangerousConfig(key, value string) bool {
	key = strings.ToLower(strings.TrimSpace(key))
	if strings.HasPrefix(key, "alias.") {
		return strings.HasPrefix(strings.TrimSpace(value), "!")
	}
	for _, pattern := range dangerousConfigKey {
		if pattern.MatchString(key) {
			return true
		}
	}
	return false
}

// hasOpt reports whether any argument before "--" equals or starts with one of
// the option names, including single letters bundled as in -fd.
func hasOpt(args []string, names ...string) bool {
	for _, arg := range args {
		if arg == "--" {
			return false
		}
		for _, name := range names {
			if arg == name || strings.HasPrefix(arg, name+"=") {
				return true
			}
			if len(name) == 2 && len(arg) > 2 && arg[0] == '-' && arg[1] != '-' && strings.Contains(arg[1:], name[1:]) {
				return true
			}
		}
	}
	return false
}

func positionals(args []string) []string {
	var out []string
	for _, arg := range args {
		if arg == "--" {
			break
		}
		if !strings.HasPrefix(arg, "-") {
			out = append(out, arg)
		}
	}
	return out
}

func optionValue(args []string, names ...string) string {
	for i, arg := range args {
		for _, name := range names {
			if arg == name && i+1 < len(args) {
				return args[i+1]
			}
			if strings.HasPrefix(arg, name+"=") {
				return strings.TrimPrefix(arg, name+"=")
			}
		}
	}
	return ""
}

// classification is the verdict for one invocation.
type classification struct {
	Classes        []string
	CodeReason     string
	NeedsTerminal  string
	Subcommand     string
	AliasExpandsTo string
	rank           map[string]bool
}

func (c *classification) add(class string) {
	if c.rank == nil {
		c.rank = map[string]bool{}
	}
	if !c.rank[class] {
		c.rank[class] = true
		c.Classes = append(c.Classes, class)
	}
}

func (c *classification) code(reason string) {
	c.add(classExecutesCode)
	if c.CodeReason == "" {
		c.CodeReason = reason
	}
}

// classify inspects a validated argv (args[0] is the subcommand). aliasValue is
// the configured alias expansion when the subcommand is an alias.
func classify(args []string, aliasValue string) classification {
	sub := args[0]
	rest := args[1:]
	out := classification{Subcommand: sub}
	if aliasValue != "" {
		out.AliasExpandsTo = aliasValue
		if strings.HasPrefix(strings.TrimSpace(aliasValue), "!") {
			out.code("alias " + sub + " runs a shell command")
		}
		out.add(classWrite)
		return out
	}
	switch {
	case readCommands[sub]:
		out.add(classRead)
	case writeCommands[sub]:
		out.add(classWrite)
	default:
		out.add(classWrite) // unknown external commands are treated as capable of writing
	}
	if networkCommands[sub] {
		out.add(classNetwork)
	}
	if codeExecutionCommands[sub] {
		out.code("git " + sub + " runs external programs")
	}
	if terminalOnlyCommands[sub] {
		out.NeedsTerminal = "git " + sub + " needs an interactive terminal"
	}
	if hasOpt(rest, "--upload-pack", "--receive-pack", "--exec") || (sub == "rebase" && hasOpt(rest, "-x")) {
		out.code("the command names a program for Git to run")
	}
	positional := positionals(rest)
	first := ""
	if len(positional) > 0 {
		first = positional[0]
	}
	switch sub {
	case "config":
		classifyConfig(&out, rest, positional)
	case "clone":
		for i, arg := range rest {
			if (arg == "-c" || arg == "--config") && i+1 < len(rest) {
				key, value, _ := strings.Cut(rest[i+1], "=")
				if isDangerousConfig(key, value) {
					out.code("clone sets " + key)
				}
			}
		}
	case "branch":
		if hasOpt(rest, "-l", "--list", "-v", "-vv", "-a", "-r", "--show-current", "--contains", "--merged", "--no-merged") || len(positional) == 0 && !hasOpt(rest, "-d", "-D", "-m", "-M", "-c", "-C") {
			out.Classes, out.rank = []string{classRead}, map[string]bool{classRead: true}
		}
		if hasOpt(rest, "-D") || (hasOpt(rest, "-d", "--delete") && hasOpt(rest, "-f", "--force")) {
			out.add(classDestructive)
		}
	case "tag":
		if hasOpt(rest, "-l", "--list", "-n", "--contains") || (len(positional) == 0 && !hasOpt(rest, "-d", "--delete")) {
			out.Classes, out.rank = []string{classRead}, map[string]bool{classRead: true}
		}
		if hasOpt(rest, "-d", "--delete") {
			out.add(classDestructive)
		}
	case "remote":
		if first == "" || first == "show" || first == "get-url" {
			out.Classes, out.rank = []string{classRead}, map[string]bool{classRead: true}
		}
		if first == "update" || first == "prune" {
			out.add(classNetwork)
		}
	case "stash":
		if first == "list" || first == "show" {
			out.Classes, out.rank = []string{classRead}, map[string]bool{classRead: true}
		}
		if first == "drop" || first == "clear" {
			out.add(classDestructive)
		}
	case "worktree":
		if first == "list" {
			out.Classes, out.rank = []string{classRead}, map[string]bool{classRead: true}
		}
		if first == "remove" || first == "prune" {
			out.add(classDestructive)
		}
	case "reflog":
		if first == "" || first == "show" || first == "list" || first == "exists" {
			out.Classes, out.rank = []string{classRead}, map[string]bool{classRead: true}
		}
		if first == "expire" || first == "delete" {
			out.add(classDestructive)
		}
	case "notes":
		if first == "" || first == "list" || first == "show" {
			out.Classes, out.rank = []string{classRead}, map[string]bool{classRead: true}
		}
	case "sparse-checkout":
		if first == "list" {
			out.Classes, out.rank = []string{classRead}, map[string]bool{classRead: true}
		}
	case "submodule":
		switch first {
		case "foreach":
			out.code("submodule foreach runs a shell command in every submodule")
		case "update", "sync":
			out.add(classNetwork)
		case "status", "summary", "":
			out.Classes, out.rank = []string{classRead}, map[string]bool{classRead: true}
		}
	case "bisect":
		if first == "run" {
			out.code("bisect run executes the given command for every step")
		}
	case "reset":
		out.add(classHistoryRewrite)
		if hasOpt(rest, "--hard", "--merge", "--keep") {
			out.add(classDestructive)
		}
	case "clean":
		out.add(classDestructive)
	case "checkout":
		if hasOpt(rest, "-f", "--force") || contains(rest, "--") {
			out.add(classDestructive)
		}
	case "switch":
		if hasOpt(rest, "-f", "--force", "--discard-changes") {
			out.add(classDestructive)
		}
	case "restore":
		if !(hasOpt(rest, "--staged", "-S") && !hasOpt(rest, "--worktree", "-W")) {
			out.add(classDestructive)
		}
	case "rm":
		if !hasOpt(rest, "--cached", "-n", "--dry-run") {
			out.add(classDestructive)
		}
	case "rebase":
		out.add(classHistoryRewrite)
		if hasOpt(rest, "-i", "--interactive") {
			out.NeedsTerminal = "git rebase --interactive needs an interactive terminal"
		}
	case "commit":
		if hasOpt(rest, "--amend") {
			out.add(classHistoryRewrite)
		}
	case "filter-branch":
		out.add(classHistoryRewrite)
		out.add(classDestructive)
	case "push":
		if hasOpt(rest, "-f", "--force", "--force-with-lease", "--force-if-includes", "-d", "--delete", "--mirror", "--prune") {
			out.add(classDestructive)
			out.add(classHistoryRewrite)
		}
		for _, p := range positional {
			if strings.HasPrefix(p, "+") || strings.HasPrefix(p, ":") {
				out.add(classDestructive)
			}
		}
	case "gc":
		if hasOpt(rest, "--prune=now", "--aggressive") {
			out.add(classDestructive)
		}
	case "prune":
		if !hasOpt(rest, "-n", "--dry-run") {
			out.add(classDestructive)
		}
	case "update-ref":
		if hasOpt(rest, "-d") {
			out.add(classDestructive)
		}
	case "add":
		if hasOpt(rest, "-p", "--patch", "-i", "--interactive", "-e", "--edit") {
			out.NeedsTerminal = "git add -p/-i needs an interactive terminal"
		}
	case "credential":
		out.add(classCredentials)
	case "help":
		if !hasOpt(rest, "-a", "--all", "-g", "--guides", "-c", "--config") {
			out.NeedsTerminal = "git help <command> opens a manual viewer; use git discover for the command list"
		}
	}
	if (sub == "checkout" || sub == "restore" || sub == "reset" || sub == "stash") && hasOpt(rest, "-p", "--patch") {
		out.NeedsTerminal = "git " + sub + " --patch needs an interactive terminal"
	}
	return out
}

func classifyConfig(out *classification, rest, positional []string) {
	writes := hasOpt(rest, "--add", "--unset", "--unset-all", "--replace-all", "--edit", "-e", "--rename-section", "--remove-section")
	key, value := "", ""
	args := positional
	if len(args) > 0 && (args[0] == "get" || args[0] == "list") {
		out.Classes, out.rank = []string{classRead}, map[string]bool{classRead: true}
		return
	}
	if len(args) > 0 && (args[0] == "set" || args[0] == "unset" || args[0] == "edit") {
		writes = true
		args = args[1:]
	}
	if len(args) >= 1 {
		key = args[0]
	}
	if len(args) >= 2 {
		value = args[1]
		writes = true
	}
	if !writes {
		out.Classes, out.rank = []string{classRead}, map[string]bool{classRead: true}
		return
	}
	if key != "" && isDangerousConfig(key, value) {
		out.code("config key " + key + " can make Git run a program")
	}
}

func contains(items []string, want string) bool {
	for _, item := range items {
		if item == want {
			return true
		}
	}
	return false
}
