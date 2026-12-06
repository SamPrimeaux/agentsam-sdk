package hostpath

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLookBinaryFindsNVMManagedGlobalToolsForLaunchAgent(t *testing.T) {
	home := t.TempDir()
	binDir := filepath.Join(home, ".nvm", "versions", "node", "v24.22.1", "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(binDir, "pyright-langserver")
	if err := os.WriteFile(want, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("PATH", "/usr/bin:/bin")

	got, err := LookBinary("pyright-langserver")
	if err != nil {
		t.Fatalf("LookBinary() error = %v", err)
	}
	if got != want {
		t.Fatalf("LookBinary() = %q, want %q", got, want)
	}
}

func TestEnrichPATHIncludesNVMNodeBinsNewestFirst(t *testing.T) {
	home := t.TempDir()
	for _, version := range []string{"v20.1.0", "v24.22.1"} {
		if err := os.MkdirAll(filepath.Join(home, ".nvm", "versions", "node", version, "bin"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("HOME", home)
	t.Setenv("PATH", "/usr/bin")
	got := strings.Split(EnrichPATH(), string(os.PathListSeparator))
	newest := filepath.Join(home, ".nvm", "versions", "node", "v24.22.1", "bin")
	older := filepath.Join(home, ".nvm", "versions", "node", "v20.1.0", "bin")
	newIndex, oldIndex := -1, -1
	for i, entry := range got {
		if entry == newest {
			newIndex = i
		}
		if entry == older {
			oldIndex = i
		}
	}
	if newIndex < 0 || oldIndex < 0 {
		t.Fatalf("EnrichPATH() missing nvm bins: %v", got)
	}
	if newIndex >= oldIndex {
		t.Fatalf("newest Node bin should precede older versions: %v", got)
	}
}
