package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"
)

func TestParseTunnelURL(t *testing.T) {
	line := "2026-12-02T20:00:00Z INF |  https://quiet-river-1234.trycloudflare.com  |"
	if got := parseTunnelURL(line); got != "https://quiet-river-1234.trycloudflare.com" {
		t.Fatalf("got %q", got)
	}
	if parseTunnelURL("INF Registered tunnel connection") != "" {
		t.Fatal("matched a line without an address")
	}
}

func TestReportToServerSendsCredentialAndTunnelStates(t *testing.T) {
	var bodies []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("authorization") != "Bearer agsc_x" || r.URL.Path != "/api/machines/report" {
			t.Errorf("bad request %s auth=%q", r.URL.Path, r.Header.Get("authorization"))
		}
		var b map[string]any
		_ = json.NewDecoder(r.Body).Decode(&b)
		bodies = append(bodies, b)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	cfg := &machineConfig{Server: srv.URL, Credential: "agsc_x"}
	_ = reportToServer(srv.Client(), cfg, "https://a.trycloudflare.com", false)
	_ = reportToServer(srv.Client(), cfg, "", false)
	_ = reportToServer(srv.Client(), cfg, "", true)
	if _, ok := bodies[0]["tunnel"].(map[string]any); !ok {
		t.Fatalf("tunnel up not sent: %v", bodies[0])
	}
	if _, present := bodies[1]["tunnel"]; present {
		t.Fatalf("heartbeat must not touch tunnel: %v", bodies[1])
	}
	if v, present := bodies[2]["tunnel"]; !present || v != nil {
		t.Fatalf("stop must send null: %v", bodies[2])
	}
}

func TestReportToServerIdentifiesRevokedMachineCredential(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"ok":false,"error":"machine_credential_invalid"}`))
	}))
	defer srv.Close()
	cfg := &machineConfig{Server: srv.URL, Credential: "agsc_old"}
	err := reportToServer(srv.Client(), cfg, "https://a.trycloudflare.com", false)
	if !errors.Is(err, errMachineCredentialRejected) {
		t.Fatalf("expected revoked-credential sentinel, got %v", err)
	}
}

func TestQuickTunnelConfigIsIsolated(t *testing.T) {
	name, err := quickTunnelConfig()
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(name)
	raw, err := os.ReadFile(name)
	if err != nil || string(raw) != "{}\n" {
		t.Fatalf("bad isolated config: %q / %v", raw, err)
	}
}

func TestWaitTunnelHealthyRetries404AndRejectsNonDaemon(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/health" || r.Header.Get("Authorization") != "" {
			t.Error("unexpected health request")
		}
		n := calls.Add(1)
		if n == 1 {
			w.WriteHeader(404)
			return
		}
		if n == 2 {
			_, _ = w.Write([]byte(`{"ok":true,"service":"other"}`))
			return
		}
		_, _ = w.Write([]byte(`{"ok":true,"service":"agentsamd"}`))
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := waitTunnelHealthy(ctx, srv.Client(), srv.URL, time.Millisecond); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 3 {
		t.Fatalf("unexpected attempts: %d", calls.Load())
	}
}
func TestWaitTunnelHealthyFailsClosed(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(404) }))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if err := waitTunnelHealthy(ctx, srv.Client(), srv.URL, time.Millisecond); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected timeout, got %v", err)
	}
}

func TestExposeExitBeforeVerificationPreservesExistingEndpoint(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	var reports atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reports.Add(1); _, _ = w.Write([]byte(`{"ok":true}`)) }))
	defer srv.Close()
	home := t.TempDir()
	t.Setenv("AGENTSAM_HOME", home)
	t.Setenv("AGENTSAMD_CONNECTION_ID", "")
	config, err := machineConfigPath()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(config), 0700); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(machineConfig{Server: srv.URL, ConnectionID: "conn_test", Credential: "test-only"})
	if err := os.WriteFile(config, raw, 0600); err != nil {
		t.Fatal(err)
	}
	binDir := t.TempDir()
	observed := filepath.Join(binDir, "observed")
	t.Setenv("TEST_TUNNEL_CONFIG", observed)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	script := `#!/bin/sh
[ "$1" = tunnel ] && [ "$2" = --config ] && [ "$(cat "$3")" = '{}' ] || exit 3
printf '%s' "$3" > "$TEST_TUNNEL_CONFIG"
exit 1
`
	if err := os.WriteFile(filepath.Join(binDir, "cloudflared"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	if code := runExpose(nil); code != 1 {
		t.Fatalf("expected launch failure, got %d", code)
	}
	if reports.Load() != 0 {
		t.Fatalf("unregistered endpoint was reported or cleared: %d", reports.Load())
	}
	path, err := os.ReadFile(observed)
	if err != nil {
		t.Fatalf("isolated config not passed to executable: %v", err)
	}
	if _, err := os.Stat(string(path)); !os.IsNotExist(err) {
		t.Fatalf("temporary config not cleaned: %v", err)
	}
}
