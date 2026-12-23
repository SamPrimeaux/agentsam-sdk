package gitapi

import (
	"context"
	"os/exec"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
)

type domain struct {
	Name     string
	Commands []string
}

// commandDomains groups Git's native commands by the job they do. It is a
// classification of Git, not an allowlist: git.execute accepts any installed command.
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

var versionPattern = regexp.MustCompile(`(\d+)\.(\d+)(?:\.(\d+))?`)

func parseGitVersion(raw string) (major, minor, patch int) {
	match := versionPattern.FindStringSubmatch(raw)
	if match == nil {
		return 0, 0, 0
	}
	major, _ = strconv.Atoi(match[1])
	minor, _ = strconv.Atoi(match[2])
	patch, _ = strconv.Atoi(match[3])
	return
}

// discover reports what Git is installed, what it can do and how execution is bounded.
func discover(ctx context.Context, cwd string) (map[string]any, error) {
	if cwd != "" {
		resolved, err := resolveCWD(cwd)
		if err != nil { return nil, gitErr("git_cwd_invalid", err.Error(), 400) }
		cwd = resolved
	}
	path, err := exec.LookPath("git")
	if err != nil {
		return map[string]any{"installed": false}, nil
	}
	versionRaw, err := runGitContext(ctx, "", []string{"version"}, 4096, false)
	if err != nil {
		return nil, err
	}
	version := strings.TrimSpace(string(versionRaw))
	major, minor, _ := parseGitVersion(version)
	atLeast := func(wantMajor, wantMinor int) bool {
		return major > wantMajor || major == wantMajor && minor >= wantMinor
	}

	installed := installedCommands(ctx)
	var builtin, external []string
	if raw, err := runGitContext(ctx, "", []string{"--list-cmds=others"}, maxStatusBytes, false); err == nil {
		external = strings.Fields(string(raw))
	}
	externalSet := map[string]bool{}
	for _, name := range external {
		externalSet[name] = true
	}
	for name := range installed {
		if !externalSet[name] {
			builtin = append(builtin, name)
		}
	}
	sort.Strings(builtin)
	sort.Strings(external)

	listed := map[string]bool{}
	domains := make([]map[string]any, 0, len(commandDomains)+2)
	for _, group := range commandDomains {
		commands := make([]map[string]any, 0, len(group.Commands))
		for _, name := range group.Commands {
			listed[name] = true
			commands = append(commands, map[string]any{"name": name, "available": installed[name], "classes": classify([]string{name}, "").Classes})
		}
		domains = append(domains, map[string]any{"name": group.Name, "commands": commands})
	}
	var other []string
	for _, name := range builtin {
		if !listed[name] {
			other = append(other, name)
		}
	}
	aliases := []string{}
	if raw, err := runGitContext(ctx, cwd, []string{"config", "--get-regexp", `^alias\.`}, 256<<10, true); err == nil {
		for _, line := range strings.Split(string(raw), "\n") {
			key, _, _ := strings.Cut(line, " ")
			if name, ok := strings.CutPrefix(key, "alias."); ok && name != "" {
				aliases = append(aliases, name)
			}
		}
		slices.Sort(aliases)
	}
	// Full installed inventory, including commands introduced after the portable
	// catalog was released. Future commands and aliases remain callable through
	// git.execute without any SDK vocabulary update.
	allCommands := make([]map[string]any, 0, len(installed)+len(aliases))
	for name := range installed {
		operation := "git.execute"
		if _, ok := nativeCommands["git.command."+name]; ok { operation = "git.command."+name }
		allCommands = append(allCommands, map[string]any{
			"name": name, "operation": operation, "available": true,
			"argsIncludeCommand": operation == "git.execute",
		})
	}
	for _, name := range aliases {
		if !installed[name] {
			allCommands = append(allCommands, map[string]any{"name": name, "operation": "git.execute", "available": true, "argsIncludeCommand": true, "alias": true})
		}
	}
	sort.Slice(allCommands, func(i,j int) bool { return allCommands[i]["name"].(string) < allCommands[j]["name"].(string) })
	has := func(key string) bool { return configValue(ctx, cwd, key) != "" }
	execPath, _ := runGitContext(ctx, "", []string{"--exec-path"}, 4096, false)
	return map[string]any{
		"installed":   true,
		"version":     version,
		"path":        path,
		"execPath":    strings.TrimSpace(string(execPath)),
		"domains":     domains,
		"commands": allCommands,
		"otherNative": other,
		"external":    external,
		"aliases":     aliases,
		"features": map[string]bool{
			"lfs": externalSet["lfs"], "worktree": atLeast(2, 5), "switchRestore": atLeast(2, 23),
			"sparseCheckout": atLeast(2, 25), "maintenance": atLeast(2, 29), "commitGraph": atLeast(2, 18),
			"multiPackIndex": atLeast(2, 21), "partialClone": atLeast(2, 22), "sha256": atLeast(2, 29),
		},
		"identity": map[string]bool{
			"userName": has("user.name"), "userEmail": has("user.email"),
			"signing": configValue(ctx, cwd, "commit.gpgsign") == "true", "credentialHelper": has("credential.helper"),
		},
		"execution": map[string]any{
			"defaultTimeoutMs": defaultExecTimeout.Milliseconds(), "networkTimeoutMs": networkExecTimeout.Milliseconds(),
			"maxTimeoutMs": maxExecTimeout.Milliseconds(), "defaultOutputBytes": defaultExecOutput, "maxOutputBytes": maxExecOutput,
			"interactive": false, "classes": []string{classRead, classWrite, classNetwork, classDestructive, classHistoryRewrite, classExecutesCode, classCredentials},
			"codeExecutionRequiresFlag": "allowCodeExecution",
		},
	}, nil
}
