//go:build unix

package execapi

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRunCancellationKillsOrdinaryDescendants(t *testing.T) {
	dir := t.TempDir()
	ready := filepath.Join(dir, "ready")
	leaked := filepath.Join(dir, "escaped")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan Result, 1)
	// The descendant inherits the output pipes, and would create a marker
	// after cancellation if the daemon killed only the parent shell.
	go func() {
		done <- Run(ctx, "/bin/sh", []string{"-c", `(sleep 2; printf leaked > "$1") & printf ready > "$2"; wait`, "sh", leaked, ready}, dir, nil, 10*time.Second)
	}()
	deadline := time.After(5 * time.Second)
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		if _, err := os.Stat(ready); err == nil {
			break
		}
		select {
		case <-deadline:
			t.Fatal("child command did not start")
		case <-ticker.C:
		}
	}
	cancel()
	select {
	case result := <-done:
		if result.OK || result.TimedOut || result.ExitCode == 0 {
			t.Fatalf("cancelled command unexpectedly succeeded: %+v", result)
		}
	case <-time.After(time.Second):
		t.Fatal("process group did not terminate promptly")
	}
	// Observe past the descendant's scheduled write, instead of relying on
	// platform-dependent zombie reaping or PID reuse.
	time.Sleep(2200 * time.Millisecond)
	if _, err := os.Stat(leaked); !os.IsNotExist(err) {
		t.Fatalf("cancelled descendant created its marker: %v", err)
	}
}

func TestRunTimeoutTerminatesGroup(t *testing.T) {
	result := Run(context.Background(), "/bin/sh", []string{"-c", "sleep 10 & wait"}, t.TempDir(), nil, 200*time.Millisecond)
	if result.OK || !result.TimedOut || result.ExitCode == 0 || result.DurationMS > 1500 {
		t.Fatalf("timed-out command did not terminate promptly: %+v", result)
	}
}

func TestRunBoundsInheritedPipesAfterLeaderExit(t *testing.T) {
	// A successfully exited shell may leave a background child holding the
	// capture pipes. The daemon must return rather than wait indefinitely.
	result := Run(context.Background(), "/bin/sh", []string{"-c", "sleep 4 & exit 0"}, t.TempDir(), nil, 10*time.Second)
	if result.OK || result.TimedOut || result.DurationMS > 3500 {
		t.Fatalf("unexpected inherited-pipe result: %+v", result)
	}
}
