package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/execapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimeops"
)

// verifyOperation is the canonical agentsam.runtime.v1 readiness check.
//
// /health proves only that the daemon process is alive. A machine is usable
// remotely when four separate things hold, and the daemon is the only party
// that can honestly report them, so it reports each on its own:
//
//	liveness        the caller reached this authenticated route at all
//	authentication  the caller presented a token this daemon accepts
//	execution       a real command ran through the daemon's exec path and
//	                its output came back intact
//	connectivity    the control plane accepts this machine's credential
//
// Clients (the CLI, the desktop app, RC) consume the result; none of them
// re-implement the probes.
const verifyOperation = "runtime.verify"

const (
	verifyExecTimeout   = 8 * time.Second
	verifyServerTimeout = 6 * time.Second
)

type verifyStage struct {
	OK     bool   `json:"ok"`
	State  string `json:"state,omitempty"`
	Reason string `json:"reason,omitempty"`
	MS     int64  `json:"duration_ms,omitempty"`
}

// serverVerifier asks the control plane whether a credential is currently
// accepted. It is read-only on the server: no heartbeat and no rotation.
type serverVerifier func(ctx context.Context, cfg *machineConfig) (state string)

func registerVerify(registry *runtimeops.Registry, loadConfig func() (*machineConfig, error), verifyServer serverVerifier) {
	registry.Register(verifyOperation, func(ctx context.Context, input json.RawMessage) (any, error) {
		var opts struct {
			// SkipConnectivity limits the check to this machine, for local-only use.
			SkipConnectivity bool `json:"skip_connectivity"`
		}
		_ = json.Unmarshal(input, &opts)
		return runVerify(ctx, loadConfig, verifyServer, opts.SkipConnectivity), nil
	})
}

func runVerify(ctx context.Context, loadConfig func() (*machineConfig, error), verifyServer serverVerifier, skipConnectivity bool) map[string]any {
	execution := verifyExecution(ctx)
	connectivity := verifyStage{State: "skipped", OK: true}
	if !skipConnectivity {
		connectivity = verifyConnectivity(ctx, loadConfig, verifyServer)
	}
	return map[string]any{
		"schema":         "agentsam.runtime.v1",
		"liveness":       verifyStage{OK: true},
		"authentication": verifyStage{OK: true},
		"execution":      execution,
		"connectivity":   connectivity,
		// ready_local: this machine can run work. The daemon deliberately does not
		// claim remote readiness: its connectivity stage is an OUTBOUND request, and
		// only the hosted execution path can show that AgentSam reaches this machine.
		"ready_local": execution.OK,
	}
}

func verifyExecution(ctx context.Context) verifyStage {
	exe, err := os.Executable()
	if err != nil {
		return verifyStage{Reason: "executable_unresolved"}
	}
	nonce := make([]byte, 8)
	if _, err := rand.Read(nonce); err != nil {
		return verifyStage{Reason: "nonce_unavailable"}
	}
	want := hex.EncodeToString(nonce)
	// The daemon runs itself: no shell, no Node, no PATH dependency, but the
	// same fork/exec, environment and output-capture path as /v1/exec.
	result := execapi.Run(ctx, exe, []string{"probe", want}, "", nil, verifyExecTimeout)
	stage := verifyStage{MS: result.DurationMS}
	switch {
	case result.TimedOut:
		stage.Reason = "exec_timeout"
	case !result.OK:
		stage.Reason = "exec_failed"
	case strings.TrimSpace(result.Stdout) != want:
		stage.Reason = "exec_output_mismatch"
	default:
		stage.OK = true
	}
	return stage
}

func verifyConnectivity(ctx context.Context, loadConfig func() (*machineConfig, error), verifyServer serverVerifier) verifyStage {
	cfg, err := loadConfig()
	if err != nil || cfg == nil {
		return verifyStage{State: "unpaired", Reason: "machine_not_paired"}
	}
	started := time.Now()
	ctx, cancel := context.WithTimeout(ctx, verifyServerTimeout)
	defer cancel()
	state := verifyServer(ctx, cfg)
	return verifyStage{OK: state == "valid", State: state, MS: time.Since(started).Milliseconds()}
}

// httpServerVerifier uses the daemon's existing control-plane client. The
// credential travels only in the Authorization header and is never returned.
func httpServerVerifier(client *http.Client) serverVerifier {
	return func(ctx context.Context, cfg *machineConfig) string {
		scoped := *client
		scoped.Timeout = verifyServerTimeout
		out, status, err := postJSON(&scoped, strings.TrimRight(cfg.Server, "/")+"/api/machines/report", cfg.Credential, map[string]any{"verify": true})
		_ = out
		if err != nil {
			return "unreachable"
		}
		switch {
		case status == http.StatusOK:
			return "valid"
		case status == http.StatusUnauthorized || status == http.StatusForbidden:
			return "rejected"
		case status == http.StatusConflict:
			return "superseded"
		default:
			return "unverified"
		}
	}
}
