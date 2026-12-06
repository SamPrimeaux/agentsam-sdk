package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestExplicitRelaySupervisorStartsWithItsCredentialAndRestartsAfterRotation(t *testing.T) {
	home := t.TempDir()
	t.Setenv("AGENTSAM_HOME", home)

	var expected atomic.Value
	expected.Store("relay-credential-one")
	var accepted atomic.Int32
	var authHeaders atomic.Value
	authHeaders.Store([]string{})
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	relayServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/machines/relay/conn_test" {
			http.NotFound(w, r)
			return
		}
		auth := r.Header.Get("Authorization")
		headers := append(authHeaders.Load().([]string), auth)
		authHeaders.Store(headers)
		if auth != "Bearer "+expected.Load().(string) {
			http.Error(w, "invalid credential", http.StatusUnauthorized)
			return
		}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		accepted.Add(1)
		defer conn.Close()
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}))
	defer relayServer.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	relayURL := strings.Replace(relayServer.URL, "http://", "ws://", 1) + "/api/machines/relay/conn_test"
	supervisor := startRelaySupervisor(ctx, "127.0.0.1:18765", func() string { return "local-runtime-token" }, relayURL, filepath.Join(home, "relay.token"))
	if accepted.Load() != 0 {
		t.Fatal("relay started before its credential was configured")
	}

	cfg := machineConfig{Server: relayServer.URL, ConnectionID: "conn_test", Credential: "relay-credential-one"}
	raw, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "machine.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "relay.token"), []byte("relay-credential-one\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	waitForRelayTest(t, func() bool { return accepted.Load() >= 1 })
	if string(supervisor.Status().State) != "up" {
		t.Fatalf("relay did not reach connected state: %+v", supervisor.Status())
	}

	expected.Store("relay-credential-two")
	if err := os.WriteFile(filepath.Join(home, "relay.token"), []byte("relay-credential-two\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	waitForRelayTest(t, func() bool { return accepted.Load() >= 2 })
	seenNewCredential := false
	for _, header := range authHeaders.Load().([]string) {
		if header == "Bearer relay-credential-two" {
			seenNewCredential = true
			break
		}
	}
	if !seenNewCredential {
		t.Fatalf("supervisor did not reconnect with the rotated relay credential: %v", authHeaders.Load())
	}
}

func waitForRelayTest(t *testing.T, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(7 * time.Second)
	for !condition() {
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for AgentSam relay supervisor")
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func TestPairingDoesNotConfigureAnOutboundRelay(t *testing.T) {
	home := t.TempDir()
	t.Setenv("AGENTSAM_HOME", home)
	var accepted atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		accepted.Add(1)
		w.WriteHeader(http.StatusForbidden)
	}))
	defer srv.Close()
	cfg := machineConfig{Server: srv.URL, ConnectionID: "conn_test", Credential: "paired"}
	raw, err := json.Marshal(cfg)
	if err != nil { t.Fatal(err) }
	if err := os.WriteFile(filepath.Join(home, "machine.json"), raw, 0o600); err != nil { t.Fatal(err) }
	if err := os.WriteFile(filepath.Join(home, "relay.token"), []byte("old-paired-credential\n"), 0o600); err != nil { t.Fatal(err) }
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	supervisor := startRelaySupervisor(ctx, "127.0.0.1:18765", func() string { return "local-runtime-token" }, "", "")
	time.Sleep(100 * time.Millisecond)
	if accepted.Load() != 0 || string(supervisor.Status().State) != "stopped" {
		t.Fatal("pairing silently configured a relay")
	}
}
