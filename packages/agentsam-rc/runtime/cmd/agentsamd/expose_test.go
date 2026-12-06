package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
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
