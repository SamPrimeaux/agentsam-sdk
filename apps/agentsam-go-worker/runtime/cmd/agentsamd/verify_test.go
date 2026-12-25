package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimeops"
)

// The verification probe re-executes the daemon binary as `agentsamd probe <x>`.
// Under `go test` that binary is the test binary, so it answers the probe the
// way main() does; the real fork/exec path is still exercised end to end.
func TestMain(m *testing.M) {
	if len(os.Args) > 2 && os.Args[1] == "probe" {
		os.Stdout.WriteString(os.Args[2])
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func pairedConfig() (*machineConfig, error) {
	return &machineConfig{Server: "https://studio.example", ConnectionID: "conn_x", Credential: "agsmc_secret_value"}, nil
}

func staticVerifier(state string) serverVerifier {
	return func(context.Context, *machineConfig) verifyStage {
		return verifyStage{State: state, OK: state == "valid"}
	}
}

func TestVerifyReportsEachStageSeparately(t *testing.T) {
	got := runVerify(context.Background(), pairedConfig, staticVerifier("valid"), false)
	exec := got["execution"].(verifyStage)
	if !exec.OK || exec.Reason != "" || exec.MS == nil || exec.ExitCode == nil || *exec.ExitCode != 0 || exec.ChallengeBytes == nil || *exec.ChallengeBytes != 16 || exec.OutputBytes == nil || *exec.OutputBytes != 16 {
		t.Fatalf("execution should pass through the real exec path: %+v", exec)
	}
	if _, claimed := got["ready_remote"]; claimed || got["connectivity"].(verifyStage).State != "valid" || got["ready_local"] != true {
		t.Fatalf("paired, accepted machine must be remotely ready: %+v", got)
	}
}

func TestVerifyDistinguishesConnectivityStates(t *testing.T) {
	for _, state := range []string{"rejected", "superseded", "unreachable", "unverified"} {
		got := runVerify(context.Background(), pairedConfig, staticVerifier(state), false)
		if got["ready_local"] != true {
			t.Fatalf("%s: a server problem must not make local execution unready", state)
		}
		if _, claimed := got["ready_remote"]; claimed || got["connectivity"].(verifyStage).State != state {
			t.Fatalf("%s: remote readiness must be false with the state named: %+v", state, got["connectivity"])
		}
	}
}

func TestVerifyUnpairedAndLocalOnly(t *testing.T) {
	unpaired := func() (*machineConfig, error) { return nil, errors.New("not paired") }
	got := runVerify(context.Background(), unpaired, staticVerifier("valid"), false)
	if got["connectivity"].(verifyStage).State != "unpaired" || got["ready_local"] != true {
		t.Fatalf("unpaired machine is locally ready, not remotely ready: %+v", got)
	}
	called := false
	skip := runVerify(context.Background(), pairedConfig, func(context.Context, *machineConfig) verifyStage {
		called = true
		return verifyStage{State: "valid", OK: true}
	}, true)
	if called || skip["connectivity"].(verifyStage).OK || skip["connectivity"].(verifyStage).State != "skipped" || skip["ready_local"] != true {
		t.Fatalf("skip_connectivity must not contact the control plane: %+v", skip)
	}
}

func TestVerifyServerStatesMapFromHTTP(t *testing.T) {
	cases := map[int]string{200: "valid", 401: "rejected", 403: "rejected", 409: "superseded", 500: "unverified"}
	for status, want := range cases {
		var sawAuth, sawVerify bool
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			sawAuth = r.Header.Get("authorization") == "Bearer agsmc_secret_value"
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			sawVerify = body["verify"] == true && r.URL.Path == "/api/machines/report"
			w.WriteHeader(status)
			if status == 200 {
				_, _ = w.Write([]byte(`{"ok":true,"verified":true,"connectionId":"conn_x"}`))
			} else {
				_, _ = w.Write([]byte(`{"ok":false}`))
			}
		}))
		cfg := &machineConfig{Server: server.URL, Credential: "agsmc_secret_value", ConnectionID: "conn_x"}
		got := httpServerVerifier(server.Client())(context.Background(), cfg)
		server.Close()
		if got.State != want || got.HTTPStatus == nil || *got.HTTPStatus != status || !sawAuth || !sawVerify {
			t.Fatalf("status %d: got %+v want %q (auth=%v verify=%v)", status, got, want, sawAuth, sawVerify)
		}
	}
	if got := httpServerVerifier(http.DefaultClient)(context.Background(), &machineConfig{Server: "http://127.0.0.1:1", Credential: "x"}); got.State != "unreachable" {
		t.Fatalf("a refused connection is unreachable, got %+v", got)
	}
}

func TestVerifyIsServedAsACanonicalOperationAndNeverLeaksTheCredential(t *testing.T) {
	registry := runtimeops.New()
	registerVerify(registry, pairedConfig, staticVerifier("valid"))
	if !registry.Has("runtime.verify") {
		t.Fatal("runtime.verify must be a registered canonical operation")
	}
	handler := registry.Handler(func(r *http.Request) bool { return r.Header.Get("X-Agentsamd-Token") == "tok" })
	call := func(token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/v1/runtime/invoke", strings.NewReader(`{"operation":"runtime.verify","input":{}}`))
		req.Header.Set("X-Agentsamd-Token", token)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	if call("wrong").Code != http.StatusUnauthorized {
		t.Fatal("an unauthenticated caller must be refused")
	}
	ok := call("tok")
	if ok.Code != http.StatusOK || strings.Contains(ok.Body.String(), "agsmc_secret_value") {
		t.Fatalf("authenticated call must succeed without exposing the credential: %d %s", ok.Code, ok.Body.String())
	}
	var envelope struct {
		Result map[string]any `json:"result"`
	}
	if err := json.Unmarshal(ok.Body.Bytes(), &envelope); err != nil || envelope.Result["ready_local"] != true {
		t.Fatalf("unexpected envelope: %v %s", err, ok.Body.String())
	}
}

func TestVerifyExecutionTimesOutInsteadOfHanging(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Nanosecond)
	defer cancel()
	time.Sleep(time.Millisecond)
	if stage := verifyExecution(ctx); stage.OK {
		t.Fatalf("an expired context cannot report execution as verified: %+v", stage)
	}
}

func TestVerifyRejectsInvalidSuccessBodies(t *testing.T) {
	for _, body := range []string{`{"ok":false}`, `{}`, `not json`, `{"ok":true,"verified":false,"connectionId":"conn_x"}`, `{"ok":true,"verified":true,"connectionId":"wrong"}`} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(body)) }))
		stage := httpServerVerifier(srv.Client())(context.Background(), &machineConfig{Server: srv.URL, ConnectionID: "conn_x", Credential: "test"})
		srv.Close()
		if stage.OK || stage.State == "valid" || stage.HTTPStatus == nil || *stage.HTTPStatus != 200 {
			t.Fatalf("invalid success %q accepted: %+v", body, stage)
		}
	}
}
