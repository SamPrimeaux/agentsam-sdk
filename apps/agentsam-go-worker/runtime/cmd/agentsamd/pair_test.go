package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPairMachineExchangesCodeForCredential(t *testing.T) {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/machines/pair" || r.Method != http.MethodPost {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"ok":true,"connectionId":"conn_1","instanceId":"tinst_1","credential":"agsc_secret","endpointUrl":"http://127.0.0.1:18765"}`))
	}))
	defer srv.Close()
	cfg, err := pairMachine(srv.Client(), srv.URL, " agsm-AAAA-BBBB-CCCC ", "http://127.0.0.1:18765")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Credential != "agsc_secret" || cfg.ConnectionID != "conn_1" || cfg.Server != srv.URL {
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
