package main

import (
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/health"
)

// Placement is an operator-provided description, not an authority or a
// remote reachability claim. A workstation may also have remote connections.
// Unconfigured daemons cannot know which execution lane a caller selected.
func runtimeTarget(value string) (string, error) {
	switch strings.TrimSpace(value) {
	case "":
		return "unspecified", nil
	case "local", "localized":
		// "localized" is the runtime-protocol ownership spelling.
		return "local", nil
	case "remote", "sandbox":
		return strings.TrimSpace(value), nil
	default:
		return "", fmt.Errorf("invalid target %q: choose local (alias localized), remote or sandbox", value)
	}
}

func daemonHealthHandler(target, version string, build health.BuildInfo) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		// Liveness only; runtime.verify checks authenticated execution and
		// control-plane connectivity independently.
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":             true,
			"schema":         "agentsam.runtime.v1",
			"result_schema":  "agentsam.runtime.health.v1",
			"pid":            os.Getpid(),
			"implementation": "agentsamd",
			"role":           "machine",
			"language":       "go",
			"version":        version,
			"service":        "agentsamd",
			"runtime":        "go",
			"target":         target,
			"build":          build,
		})
	}
}

func daemonProcessInfo(startedAt time.Time) map[string]any {
	return map[string]any{
		"pid":               os.Getpid(),
		"ppid":              os.Getppid(),
		"daemon_started_at": startedAt.Format(time.RFC3339Nano),
	}
}
