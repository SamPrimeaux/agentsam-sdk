package gitapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func runTestGit(t *testing.T, cwd string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = cwd
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1")
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v: %s", args, err, output)
	}
}

func TestGitStatusAndDiffOperateOnOrdinaryMachineDirectory(t *testing.T) {
	root := t.TempDir()
	runTestGit(t, root, "init")
	runTestGit(t, root, "config", "user.email", "agentsam@example.test")
	runTestGit(t, root, "config", "user.name", "AgentSam Test")
	file := filepath.Join(root, "readme.txt")
	if err := os.WriteFile(file, []byte("before\n"), 0600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, root, "add", "readme.txt")
	runTestGit(t, root, "commit", "-m", "initial")
	if err := os.WriteFile(file, []byte("before\nafter\n"), 0600); err != nil {
		t.Fatal(err)
	}
	untracked := filepath.Join(root, "new.txt")
	if err := os.WriteFile(untracked, []byte("new line\n"), 0600); err != nil {
		t.Fatal(err)
	}

	result, err := getStatus(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Files) != 2 {
		t.Fatalf("expected two changes, got %#v", result.Files)
	}
	if result.Branch == nil || *result.Branch == "" {
		t.Fatalf("branch missing: %#v", result)
	}
	modified, err := getDiff(root, "readme.txt")
	if err != nil {
		t.Fatal(err)
	}
	if modified.Status != "modified" || modified.OriginalText == nil || *modified.OriginalText != "before\n" || modified.ModifiedText == nil || *modified.ModifiedText != "before\nafter\n" {
		t.Fatalf("wrong modified diff: %#v", modified)
	}
	if modified.Patch == nil || !strings.Contains(*modified.Patch, "+after") {
		t.Fatalf("unified patch missing: %#v", modified)
	}
	added, err := getDiff(root, "new.txt")
	if err != nil {
		t.Fatal(err)
	}
	if added.Status != "untracked" || added.OriginalText == nil || *added.OriginalText != "" || added.ModifiedText == nil || *added.ModifiedText != "new line\n" {
		t.Fatalf("wrong untracked diff: %#v", added)
	}
}

func TestGitPathCannotEscapeSelectedDirectory(t *testing.T) {
	root := t.TempDir()
	runTestGit(t, root, "init")
	_, err := getDiff(root, "../outside.txt")
	if err == nil {
		t.Fatal("expected traversal rejection")
	}
	failure, ok := err.(*gitFailure)
	if !ok || failure.code != "git_path_invalid" {
		t.Fatalf("unexpected error: %#v", err)
	}
}

func TestGitStatusReportsNotRepository(t *testing.T) {
	_, err := getStatus(t.TempDir())
	if err == nil {
		t.Fatal("expected not_git_repository")
	}
	failure, ok := err.(*gitFailure)
	if !ok || failure.code != "not_git_repository" {
		t.Fatalf("unexpected error: %#v", err)
	}
}

func TestGitStatusWorksWithoutInitialCommit(t *testing.T) {
	root := t.TempDir()
	runTestGit(t, root, "init")
	if err := os.WriteFile(filepath.Join(root, "first.txt"), []byte("first\n"), 0600); err != nil {
		t.Fatal(err)
	}
	result, err := getStatus(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Files) != 1 || result.Files[0].Status != "untracked" {
		t.Fatalf("unexpected initial status: %#v", result)
	}
	diff, err := getDiff(root, "first.txt")
	if err != nil {
		t.Fatal(err)
	}
	if diff.Status != "untracked" || diff.ModifiedText == nil || *diff.ModifiedText != "first\n" {
		t.Fatalf("unexpected initial diff: %#v", diff)
	}
}

func TestGitStatusIgnoresGeneratedAgentSamState(t *testing.T) {
	root := t.TempDir()
	runTestGit(t, root, "init")
	runTestGit(t, root, "config", "user.email", "agentsam@example.test")
	runTestGit(t, root, "config", "user.name", "AgentSam Test")
	if err := os.MkdirAll(filepath.Join(root, ".agentsam"), 0700); err != nil {
		t.Fatal(err)
	}
	tracked := filepath.Join(root, ".agentsam", "config.json")
	if err := os.WriteFile(tracked, []byte("{}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	runTestGit(t, root, "add", ".agentsam/config.json")
	runTestGit(t, root, "commit", "-m", "initial")
	if err := os.WriteFile(tracked, []byte("{\"v\":2}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	generated := filepath.Join(root, ".agentsam", "go-build", "agentsam-go-worker")
	if err := os.MkdirAll(filepath.Dir(generated), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(generated, []byte("binary"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "new.txt"), []byte("new\n"), 0600); err != nil {
		t.Fatal(err)
	}
	result, err := getStatus(root)
	if err != nil {
		t.Fatal(err)
	}
	paths := map[string]bool{}
	for _, file := range result.Files {
		paths[file.Path] = true
	}
	if paths[".agentsam/go-build/agentsam-go-worker"] {
		t.Fatalf("generated .agentsam state leaked into changes: %#v", result.Files)
	}
	if !paths[".agentsam/config.json"] || !paths["new.txt"] {
		t.Fatalf("tracked .agentsam change or ordinary untracked file missing: %#v", result.Files)
	}
}

func TestRepositoryInspectionUsesRealGit(t *testing.T) {
	root := t.TempDir()
	runTestGit(t, root, "init", "-b", "main")
	runTestGit(t, root, "config", "user.email", "agentsam@example.test")
	runTestGit(t, root, "config", "user.name", "AgentSam Test")
	runTestGit(t, root, "commit", "--allow-empty", "-m", "first")
	runTestGit(t, root, "commit", "--allow-empty", "-m", "second")
	runTestGit(t, root, "branch", "feature")
	other := filepath.Join(t.TempDir(), "another")
	runTestGit(t, root, "worktree", "add", other, "feature")

	handler := Handler(func(r *http.Request) bool { return r.Header.Get("X-Test-Auth") == "yes" })
	get := func(action, extra string, auth bool, expected int) map[string]any {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/v1/git/"+action+"?cwd="+url.QueryEscape(root)+extra, nil)
		if auth {
			req.Header.Set("X-Test-Auth", "yes")
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != expected {
			t.Fatalf("%s: got %d want %d: %s", action, rec.Code, expected, rec.Body.String())
		}
		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body
	}
	get("log", "", false, 401)
	head := get("resolve", "&ref=HEAD", true, 200)["result"].(map[string]any)["commit"]
	log := get("log", "&limit=2", true, 200)["result"].(map[string]any)["commits"].([]any)
	if len(log) != 2 || log[0].(map[string]any)["commit"] != head || log[0].(map[string]any)["subject"] != "second" || log[1].(map[string]any)["subject"] != "first" {
		t.Fatalf("incorrect history: %#v", log)
	}
	branches := get("branches", "", true, 200)["result"].(map[string]any)["branches"].([]any)
	if len(branches) != 2 {
		t.Fatalf("incorrect branches: %#v", branches)
	}
	trees := get("worktrees", "", true, 200)["result"].(map[string]any)["worktrees"].([]any)
	if len(trees) != 2 {
		t.Fatalf("incorrect worktrees: %#v", trees)
	}
	get("log", "&limit=201", true, 400)
	get("resolve", "&ref=--help", true, 400)
}

func TestGitOutputBudgetAndCancellation(t *testing.T) {
	root := t.TempDir()
	runTestGit(t, root, "init")
	runTestGit(t, root, "config", "user.email", "agentsam@example.test")
	runTestGit(t, root, "config", "user.name", "AgentSam Test")
	runTestGit(t, root, "commit", "--allow-empty", "-m", strings.Repeat("a", 8192))
	_, err := runGit(root, []string{"log", "-1", "--format=%B"}, 32, false)
	if f, ok := err.(*gitFailure); !ok || f.code != "git_output_too_large" {
		t.Fatalf("expected bounded output, got %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err = runGitContext(ctx, root, []string{"log"}, 1024, false)
	if f, ok := err.(*gitFailure); !ok || f.code != "git_cancelled" {
		t.Fatalf("expected cancelled, got %v", err)
	}
}
