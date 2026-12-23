package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/health"
)

func TestRuntimeTarget(t *testing.T) {
	for input, expected := range map[string]string{"": "unspecified", "local": "local", "remote": "remote", "sandbox": "sandbox"} {
		got, err := runtimeTarget(input)
		if err != nil || got != expected {
			t.Fatalf("runtimeTarget(%q) = %q, %v; want %q", input, got, err, expected)
		}
	}
	if _, err := runtimeTarget("cloudflare"); err == nil {
		t.Fatal("provider label must not masquerade as an execution target")
	}
}

func TestDaemonHealthDoesNotInventBuildTimeOrProcessIdentity(t *testing.T) {
	handler := daemonHealthHandler("sandbox", "2.6.21", health.BuildInfo{Go: "go-test"})
	for i := 0; i < 2; i++ {
		w := httptest.NewRecorder()
		handler(w, httptest.NewRequest(http.MethodGet, "/health", nil))
		var body map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if w.Code != http.StatusOK || body["target"] != "sandbox" || body["version"] != "2.6.21" {
			t.Fatalf("unexpected health: %d %v", w.Code, body)
		}
		if _, ok := body["build"].(map[string]any)["built_at"]; ok {
			t.Fatal("unstamped build must not fabricate a build time")
		}
		if _, ok := body["process"]; ok {
			t.Fatal("public health must not disclose process identity")
		}
	}
	w := httptest.NewRecorder()
	handler(w, httptest.NewRequest(http.MethodPost, "/health", nil))
	if w.Code != http.StatusMethodNotAllowed {
		t.Fatalf("unexpected method status %d", w.Code)
	}
}

func TestDaemonProcessInfo(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	info := daemonProcessInfo(start)
	if info["pid"] != os.Getpid() || info["ppid"] != os.Getppid() || info["daemon_started_at"] != start.Format(time.RFC3339Nano) {
		t.Fatalf("unexpected process info: %v", info)
	}
}
