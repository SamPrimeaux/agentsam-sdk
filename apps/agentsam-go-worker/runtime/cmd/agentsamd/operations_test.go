package main

import (
	"slices"
	"testing"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/containerapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/gitapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimeops"
)

func TestAdvertisedOperationsFollowCapabilityReadiness(t *testing.T) {
	registry := runtimeops.New()
	gitapi.Register(registry)
	ready := advertisedOperations(registry, map[string]any{"git": true})
	if !slices.Contains(ready, "git.execute") || !slices.Contains(ready, "git.blame") {
		t.Fatalf("ready Git must advertise its operations: %v", ready)
	}
	if missing := advertisedOperations(registry, map[string]any{"git": false}); len(missing) != 0 {
		t.Fatalf("a machine without Git must not advertise Git operations: %v", missing)
	}
}

func TestContainerOperationsAdvertisedOnlyWithASubstrate(t *testing.T) {
	registry := runtimeops.New()
	(&containerapi.Service{}).Register(registry)
	ready := advertisedOperations(registry, map[string]any{"container": true})
	if !slices.Contains(ready, "container.create") || !slices.Contains(ready, "container.connect") {
		t.Fatalf("a machine with a substrate must advertise container operations: %v", ready)
	}
	if none := advertisedOperations(registry, map[string]any{"container": false}); len(none) != 0 {
		t.Fatalf("a machine without a substrate must not advertise container operations: %v", none)
	}
}
