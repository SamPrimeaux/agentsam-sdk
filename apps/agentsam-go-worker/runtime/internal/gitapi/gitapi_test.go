package gitapi

import (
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
