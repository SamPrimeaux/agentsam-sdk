package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/localauth"
)

func TestPairMachineExchangesCodeForCredential(t *testing.T) {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/machines/pair" || r.Method != http.MethodPost {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"ok":true,"connectionId":"conn_1","instanceId":"tinst_1","credential":"agsc_secret","runtimeToken":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","endpointUrl":"http://127.0.0.1:18765"}`))
	}))
	defer srv.Close()
	cfg, err := pairMachine(srv.Client(), srv.URL, " agsm-AAAA-BBBB-CCCC ", "http://127.0.0.1:18765")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Credential != "agsc_secret" || cfg.RuntimeToken != "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" || cfg.ConnectionID != "conn_1" || cfg.Server != srv.URL {
		t.Fatalf("unexpected config %+v", cfg)
	}
	if got["code"] != "agsm-AAAA-BBBB-CCCC" || got["endpointUrl"] != "http://127.0.0.1:18765" || got["platform"] == "" {
		t.Fatalf("unexpected payload %+v", got)
	}
}

func TestPairMachineExplainsUsedCodeAndBadServer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"ok":false,"error":"machine_code_invalid_or_used"}`))
	}))
	defer srv.Close()
	if _, err := pairMachine(srv.Client(), srv.URL, "x", ""); err == nil || !strings.Contains(err.Error(), "already used") {
		t.Fatalf("expected used-code message, got %v", err)
	}
	if _, err := pairMachine(srv.Client(), "ftp://nope", "x", ""); err == nil {
		t.Fatal("expected server validation error")
	}
}

func TestRunPairInstallsRuntimeTokenAndKeepsItOutOfMachineConfig(t *testing.T) {
	home := t.TempDir()
	t.Setenv("AGENTSAM_HOME", home)
	runtimeToken := "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/machines/pair" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"ok":true,"connectionId":"conn_1","instanceId":"tinst_1","credential":"agsc_secret","runtimeToken":"` + runtimeToken + `","endpointUrl":null}`))
	}))
	defer srv.Close()

	if code := runPair([]string{"--server", srv.URL, "--code", "agsm-AAAA-BBBB-CCCC"}); code != 0 {
		t.Fatalf("runPair returned %d", code)
	}
	store, err := localauth.LoadOrCreate()
	if err != nil {
		t.Fatal(err)
	}
	if store.Token() != runtimeToken {
		t.Fatal("server runtime token was not installed")
	}
	path := filepath.Join(home, "machine.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), runtimeToken) {
		t.Fatal("runtime token leaked into machine.json")
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("machine config permissions = %o, want 600", info.Mode().Perm())
	}
	var cfg machineConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.Credential != "agsc_secret" || cfg.ConnectionID != "conn_1" {
		t.Fatalf("unexpected machine config %+v", cfg)
	}
	relayTokenPath := filepath.Join(home, "relay.token")
	relayToken, err := os.ReadFile(relayTokenPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(relayToken)) != "agsc_secret" {
		t.Fatal("machine connection credential was not installed as the relay token")
	}
	relayInfo, err := os.Stat(relayTokenPath)
	if err != nil || relayInfo.Mode().Perm() != 0o600 {
		t.Fatalf("relay token permissions should be 600; info=%v err=%v", relayInfo, err)
	}
	wantRelayURL := strings.Replace(srv.URL, "http://", "ws://", 1) + "/api/machines/relay/conn_1"
	if got := configuredMachineRelayURL(); got != wantRelayURL {
		t.Fatalf("configured relay URL = %q, want %q", got, wantRelayURL)
	}
}
