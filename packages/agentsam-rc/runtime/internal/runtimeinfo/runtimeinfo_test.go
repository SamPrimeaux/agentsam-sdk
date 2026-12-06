package runtimeinfo

import "testing"

func TestSnapshotIncludesImplementedCoreCapabilities(t *testing.T) {
	got := Snapshot().Capabilities
	seen := make(map[string]bool, len(got))
	for _, capability := range got {
		if seen[capability] {
			t.Fatalf("duplicate capability %q in snapshot: %#v", capability, got)
		}
		seen[capability] = true
	}

	for _, capability := range []string{"hash", "inspect", "runtime", "capabilities"} {
		if !seen[capability] {
			t.Errorf("implemented capability %q missing from runtime snapshot: %#v", capability, got)
		}
	}
}
