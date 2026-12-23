package gitapi

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimeops"
)

func newRepo(t *testing.T) string {
	t.Helper()
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	root := t.TempDir()
	runTestGit(t, root, "init", "-b", "main")
	runTestGit(t, root, "config", "user.email", "agentsam@example.test")
	runTestGit(t, root, "config", "user.name", "AgentSam Test")
	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("one\ntwo\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, root, "add", "a.txt")
	runTestGit(t, root, "commit", "-m", "first commit")
	return root
}

func call(t *testing.T, name string, input map[string]any) map[string]any {
	t.Helper()
	reg := runtimeops.New()
	Register(reg)
	raw, _ := json.Marshal(input)
	result, err := reg.Invoke(context.Background(), name, raw)
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	encoded, _ := json.Marshal(result)
	var out map[string]any
	if err := json.Unmarshal(encoded, &out); err != nil {
		t.Fatalf("%s result is not an object: %s", name, encoded)
	}
	return out
}

func callError(t *testing.T, name string, input map[string]any) *runtimeops.Error {
	t.Helper()
	reg := runtimeops.New()
	Register(reg)
	raw, _ := json.Marshal(input)
	_, err := reg.Invoke(context.Background(), name, raw)
	typed, ok := err.(*runtimeops.Error)
	if !ok {
		t.Fatalf("%s: expected a typed error, got %v", name, err)
	}
	return typed
}

func TestEveryCanonicalGitOperationIsRegisteredOnce(t *testing.T) {
	reg := runtimeops.New()
	Register(reg)
	if got := reg.Names(); len(got) != len(Operations) {
		t.Fatalf("registered %d operations, declared %d: %v", len(got), len(Operations), got)
	}
	for _, name := range Operations {
		if !reg.Has(name) {
			t.Fatalf("%s is declared but not registered", name)
		}
	}
}

func TestExecuteRunsNativeGitAndReportsClasses(t *testing.T) {
	root := newRepo(t)
	read := call(t, "git.execute", map[string]any{"cwd": root, "args": []string{"log", "--oneline"}})
	if read["exitCode"].(float64) != 0 || !strings.Contains(read["stdout"].(string), "first commit") {
		t.Fatalf("log failed: %#v", read)
	}
	if !strings.HasPrefix(read["executionId"].(string), "gx_") || read["classes"].([]any)[0] != "read" {
		t.Fatalf("missing evidence fields: %#v", read)
	}
	if err := os.WriteFile(filepath.Join(root, "b.txt"), []byte("b\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	call(t, "git.execute", map[string]any{"cwd": root, "args": []string{"add", "b.txt"}})
	committed := call(t, "git.execute", map[string]any{"cwd": root, "args": []string{"commit", "-m", "second"}})
	if committed["exitCode"].(float64) != 0 {
		t.Fatalf("commit failed: %#v", committed)
	}
	failed := call(t, "git.execute", map[string]any{"cwd": root, "args": []string{"rev-parse", "--verify", "no-such-ref"}})
	if failed["exitCode"].(float64) == 0 || failed["stderr"].(string) == "" {
		t.Fatalf("a failing command must report its exit code and stderr: %#v", failed)
	}
	// Commit without a message must fail fast instead of waiting for an editor.
	runTestGit(t, root, "add", "-A")
	if err := os.WriteFile(filepath.Join(root, "c.txt"), []byte("c\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	call(t, "git.execute", map[string]any{"cwd": root, "args": []string{"add", "c.txt"}})
	noMessage := call(t, "git.execute", map[string]any{"cwd": root, "args": []string{"commit"}})
	if noMessage["exitCode"].(float64) == 0 || noMessage["timedOut"] == true {
		t.Fatalf("editor must never block execution: %#v", noMessage)
	}
}

func TestExecuteRefusesUnsafeAndUnknownInvocations(t *testing.T) {
	root := newRepo(t)
	cases := []struct {
		name string
		args []string
		code string
	}{
		{"global option", []string{"-c", "core.pager=x", "status"}, "git_global_option_denied"},
		{"unknown command", []string{"not-a-git-command"}, "git_command_unknown"},
		{"empty", []string{}, "git_args_invalid"},
		{"nul", []string{"status", "a\x00b"}, "git_args_invalid"},
		{"bisect run", []string{"bisect", "run", "true"}, "git_code_execution_not_allowed"},
		{"submodule foreach", []string{"submodule", "foreach", "echo hi"}, "git_code_execution_not_allowed"},
		{"filter-branch", []string{"filter-branch", "--tree-filter", "true"}, "git_code_execution_not_allowed"},
		{"rebase exec", []string{"rebase", "-x", "true", "HEAD"}, "git_code_execution_not_allowed"},
		{"upload pack", []string{"fetch", "--upload-pack=sh", "x"}, "git_code_execution_not_allowed"},
		{"dangerous config", []string{"config", "core.sshCommand", "sh -c evil"}, "git_code_execution_not_allowed"},
		{"clone config", []string{"clone", "-c", "core.fsmonitor=x", "a", "b"}, "git_code_execution_not_allowed"},
		{"rebase interactive", []string{"rebase", "-i", "HEAD"}, "git_requires_terminal"},
		{"add patch", []string{"add", "-p"}, "git_requires_terminal"},
		{"mergetool", []string{"mergetool"}, "git_requires_terminal"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := callError(t, "git.execute", map[string]any{"cwd": root, "args": tc.args}); got.Code != tc.code {
				t.Fatalf("expected %s, got %s: %s", tc.code, got.Code, got.Message)
			}
		})
	}
	runTestGit(t, root, "config", "alias.hello", "!echo hello")
	if got := callError(t, "git.execute", map[string]any{"cwd": root, "args": []string{"hello"}}); got.Code != "git_code_execution_not_allowed" {
		t.Fatalf("shell aliases must be opt-in, got %s", got.Code)
	}
	allowed := call(t, "git.execute", map[string]any{"cwd": root, "args": []string{"hello"}, "allowCodeExecution": true})
	if !strings.Contains(allowed["stdout"].(string), "hello") {
		t.Fatalf("explicit opt-in must run the alias: %#v", allowed)
	}
	if got := callError(t, "git.execute", map[string]any{"cwd": root, "args": []string{"status"}, "interactive": true}); got.Code != "git_requires_terminal" {
		t.Fatalf("interactive requests must point to a terminal, got %s", got.Code)
	}
}

func TestClassifyReportsWhatAnInvocationCanDo(t *testing.T) {
	want := map[string][]string{
		"push --force origin main":  {"write", "network", "destructive", "history_rewrite"},
		"reset --hard HEAD~1":       {"write", "history_rewrite", "destructive"},
		"branch -D old":             {"write", "destructive"},
		"branch --list":             {"read"},
		"tag -d v1":                 {"write", "destructive"},
		"stash drop":                {"write", "destructive"},
		"stash list":                {"read"},
		"clean -fd":                 {"write", "destructive"},
		"restore file.txt":          {"write", "destructive"},
		"restore --staged file.txt": {"write"},
		"fetch origin":              {"write", "network"},
		"config user.name":          {"read"},
		"config user.name Sam":      {"write"},
		"commit --amend -m x":       {"write", "history_rewrite"},
		"remote -v":                 {"read"},
		"credential fill":           {"write", "credentials"},
		"push origin :old-branch":   {"write", "network", "destructive"},
	}
	for line, classes := range want {
		got := classify(strings.Fields(line), "").Classes
		if strings.Join(sortedCopy(got), ",") != strings.Join(sortedCopy(classes), ",") {
			t.Errorf("%s: got %v want %v", line, got, classes)
		}
	}
}

func sortedCopy(in []string) []string {
	out := append([]string{}, in...)
	for i := range out {
		for j := i + 1; j < len(out); j++ {
			if out[j] < out[i] {
				out[i], out[j] = out[j], out[i]
			}
		}
	}
	return out
}

func TestExecuteBoundsTimeAndOutput(t *testing.T) {
	root := newRepo(t)
	hook := filepath.Join(root, ".git", "hooks", "pre-commit")
	if err := os.WriteFile(hook, []byte("#!/bin/sh\nsleep 5\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "slow.txt"), []byte("x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	call(t, "git.execute", map[string]any{"cwd": root, "args": []string{"add", "slow.txt"}})
	timed := call(t, "git.execute", map[string]any{"cwd": root, "args": []string{"commit", "-m", "slow"}, "timeoutMs": 500})
	if timed["timedOut"] != true || timed["durationMs"].(float64) > 3000 {
		t.Fatalf("timeout must stop Git and its hook promptly: %#v", timed)
	}
	small := call(t, "git.execute", map[string]any{"cwd": root, "args": []string{"log", "--stat"}, "max_output_bytes": 8})
	if small["stdoutTruncated"] != true || len(small["stdout"].(string)) != 8 {
		t.Fatalf("output must be truncated, not failed: %#v", small)
	}
}

func TestStructuredPrimitives(t *testing.T) {
	root := newRepo(t)
	runTestGit(t, root, "tag", "light")
	runTestGit(t, root, "tag", "-a", "annotated", "-m", "release")
	runTestGit(t, root, "remote", "add", "origin", "https://user:secret-token@example.test/repo.git")
	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("one\ntwo\nthree\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, root, "commit", "-am", "third line")

	inspect := call(t, "git.inspect", map[string]any{"cwd": root})
	encoded, _ := json.Marshal(inspect)
	if strings.Contains(string(encoded), "secret-token") {
		t.Fatalf("remote credentials must be redacted: %s", encoded)
	}
	if inspect["head"].(map[string]any)["ref"] != "refs/heads/main" || inspect["bare"] != false {
		t.Fatalf("wrong inspect result: %s", encoded)
	}

	refs := call(t, "git.refs", map[string]any{"cwd": root, "namespaces": []string{"tags", "heads"}})["refs"].([]any)
	byName := map[string]map[string]any{}
	for _, item := range refs {
		row := item.(map[string]any)
		byName[row["shortName"].(string)] = row
	}
	if byName["annotated"]["annotated"] != true || byName["light"]["annotated"] != false || byName["main"]["current"] != true {
		t.Fatalf("refs lost tag/branch distinctions: %#v", byName)
	}
	if byName["annotated"]["commit"] != byName["light"]["commit"] || byName["annotated"]["object"] == byName["annotated"]["commit"] {
		t.Fatalf("annotated tags must expose the peeled commit: %#v", byName)
	}
	if got := call(t, "git.branches", map[string]any{"cwd": root})["branches"].([]any); len(got) != 1 {
		t.Fatalf("branches must project the same lister: %#v", got)
	}

	show := call(t, "git.show", map[string]any{"cwd": root, "ref": "HEAD"})
	files := show["files"].([]any)
	if show["subject"] != "third line" || len(files) != 1 || files[0].(map[string]any)["additions"].(float64) != 1 {
		t.Fatalf("wrong show result: %#v", show)
	}
	tree := call(t, "git.tree", map[string]any{"cwd": root})["entries"].([]any)
	if len(tree) != 1 || tree[0].(map[string]any)["path"] != "a.txt" || tree[0].(map[string]any)["size"].(float64) != 14 {
		t.Fatalf("wrong tree: %#v", tree)
	}
	blob := call(t, "git.object", map[string]any{"cwd": root, "ref": "HEAD:a.txt"})
	if blob["type"] != "blob" || blob["content"] != "one\ntwo\nthree\n" || blob["encoding"] != "utf8" {
		t.Fatalf("wrong blob: %#v", blob)
	}
	if limited := call(t, "git.object", map[string]any{"cwd": root, "ref": "HEAD:a.txt", "maxBytes": 3}); limited["truncated"] != true {
		t.Fatalf("object reads must be bounded: %#v", limited)
	}
	if commit := call(t, "git.object", map[string]any{"cwd": root, "ref": "HEAD"}); commit["type"] != "commit" || !strings.Contains(commit["content"].(string), "third line") {
		t.Fatalf("wrong commit object: %#v", commit)
	}
	index := call(t, "git.index", map[string]any{"cwd": root})
	if len(index["entries"].([]any)) != 1 || index["unmerged"].(float64) != 0 {
		t.Fatalf("wrong index: %#v", index)
	}
	reflog := call(t, "git.reflog", map[string]any{"cwd": root})["entries"].([]any)
	if len(reflog) != 2 || reflog[0].(map[string]any)["selector"] != "HEAD@{0}" {
		t.Fatalf("wrong reflog: %#v", reflog)
	}
	blame := call(t, "git.blame", map[string]any{"cwd": root, "path": "a.txt"})["lines"].([]any)
	if len(blame) != 3 || blame[2].(map[string]any)["summary"] != "third line" || blame[0].(map[string]any)["summary"] != "first commit" {
		t.Fatalf("wrong blame: %#v", blame)
	}
	if got := callError(t, "git.blame", map[string]any{"cwd": root, "path": "../outside"}); got.Code != "git_path_invalid" {
		t.Fatalf("path traversal must be refused, got %s", got.Code)
	}
	if got := callError(t, "git.object", map[string]any{"cwd": root, "ref": "--output=x"}); got.Code != "git_ref_invalid" {
		t.Fatalf("option-like refs must be refused, got %s", got.Code)
	}
}

func TestDiscoverDescribesInstalledGit(t *testing.T) {
	found := call(t, "git.discover", map[string]any{})
	if found["installed"] != true || !strings.Contains(found["version"].(string), "git version") {
		t.Fatalf("wrong discover result: %#v", found)
	}
	var status map[string]any
	for _, d := range found["domains"].([]any) {
		if d.(map[string]any)["name"] == "Working tree" {
			for _, c := range d.(map[string]any)["commands"].([]any) {
				if c.(map[string]any)["name"] == "status" {
					status = c.(map[string]any)
				}
			}
		}
	}
	if status == nil || status["available"] != true {
		t.Fatalf("status must be discoverable under Working tree: %#v", found["domains"])
	}
}

func TestTypedGitWritesShareExecutionPolicy(t *testing.T) {
	root := newRepo(t)
	run := func(op string, args ...string) {
		t.Helper()
		result := call(t, "git."+op, map[string]any{"cwd": root, "args": args})
		if result["command"] != op || result["exitCode"] != float64(0) {
			t.Fatalf("git.%s failed: %#v", op, result)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "b.txt"), []byte("new\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	run("add", "b.txt")
	run("commit", "-m", "typed commit")
	run("checkout", "-b", "topic")
	run("stash", "list")
	run("checkout", "main")
	run("merge", "--ff-only", "topic")
	remote := t.TempDir()
	runTestGit(t, remote, "init", "--bare")
	runTestGit(t, root, "remote", "add", "origin", remote)
	run("push", "-u", "origin", "main")
	run("pull", "--ff-only")
	if got := callError(t, "git.commit", map[string]any{"cwd": root, "interactive": true}); got.Code != "git_requires_terminal" {
		t.Fatalf("expected interactive refusal: %v", got)
	}
}


func TestNativeCommandInventoryAndRepositoryAliases(t *testing.T) {
	root := newRepo(t)
	runTestGit(t, root, "config", "alias.sam-proof", "status --short")
	found := call(t, "git.discover", map[string]any{"cwd": root})
	inventory := map[string]map[string]any{}
	for _, raw := range found["commands"].([]any) {
		row := raw.(map[string]any)
		inventory[row["name"].(string)] = row
	}
	for name := range installedCommands(context.Background()) {
		row := inventory[name]
		if row == nil || row["available"] != true {
			t.Fatalf("installed command missing from discovery: %s", name)
		}
	}
	if inventory["sam-proof"]["operation"] != "git.execute" {
		t.Fatalf("repository alias not discoverable: %#v", inventory["sam-proof"])
	}
	for _, command := range []string{"rev-parse", "cat-file", "status"} {
		if inventory[command]["operation"] != "git.command."+command {
			t.Fatalf("native binding missing: %s", command)
		}
	}
	result := call(t, "git.command.rev-parse", map[string]any{"cwd": root, "args": []string{"HEAD"}})
	if result["exitCode"] != float64(0) || result["command"] != "rev-parse" {
		t.Fatalf("raw plumbing invocation failed: %#v", result)
	}
	alias := call(t, "git.execute", map[string]any{"cwd": root, "args": []string{"sam-proof"}})
	if alias["exitCode"] != float64(0) {
		t.Fatalf("alias invocation failed: %#v", alias)
	}
	if got := callError(t, "git.command.rebase", map[string]any{"cwd": root, "args": []string{"-i", "HEAD"}}); got.Code != "git_requires_terminal" {
		t.Fatalf("interactive rebase must use PTY: %v", got)
	}
}
