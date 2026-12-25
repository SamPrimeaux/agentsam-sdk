package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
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
	OK             bool   `json:"ok"`
	State          string `json:"state,omitempty"`
	Reason         string `json:"reason,omitempty"`
	MS             *int64 `json:"duration_ms"`
	ExitCode       *int   `json:"exit_code"`
	OutputBytes    *int   `json:"output_bytes"`
	ChallengeBytes *int   `json:"challenge_bytes"`
	HTTPStatus     *int   `json:"http_status"`
	ObservedAtMS   int64  `json:"observed_at_unix_ms"`
}

// MarshalJSON preserves absence without inventing a measurement. Each null
// has an explicit cause; not_applicable is distinct from a failed probe.
func (stage verifyStage) MarshalJSON() ([]byte, error) {
	type wire verifyStage
	unavailable := map[string]string{}
	reason := stage.Reason
	if reason == "" {
		reason = "not_applicable"
	}
	if stage.MS == nil {
		unavailable["duration_ms"] = reason
	}
	if stage.ExitCode == nil {
		unavailable["exit_code"] = reason
	}
	if stage.OutputBytes == nil {
		unavailable["output_bytes"] = reason
	}
	if stage.ChallengeBytes == nil {
		unavailable["challenge_bytes"] = reason
	}
	if stage.HTTPStatus == nil {
		unavailable["http_status"] = reason
	}
	return json.Marshal(struct {
		wire
		Unavailable map[string]string `json:"unavailable"`
	}{wire(stage), unavailable})
}

// serverVerifier asks the control plane whether a credential is currently
// accepted. It is read-only on the server: no heartbeat and no rotation.
type serverVerifier func(ctx context.Context, cfg *machineConfig) verifyStage

func registerVerify(registry *runtimeops.Registry, loadConfig func() (*machineConfig, error), verifyServer serverVerifier) {
	registry.Register(verifyOperation, func(ctx context.Context, input json.RawMessage) (any, error) {
		var opts struct {
			// SkipConnectivity limits the check to this machine, for local-only use.
			SkipConnectivity bool `json:"skip_connectivity"`
		}
		if len(input) > 0 {
			if err := json.Unmarshal(input, &opts); err != nil {
				return nil, err
			}
		}
		return runVerify(ctx, loadConfig, verifyServer, opts.SkipConnectivity), nil
	})
}

func runVerify(ctx context.Context, loadConfig func() (*machineConfig, error), verifyServer serverVerifier, skipConnectivity bool) map[string]any {
	execution := verifyExecution(ctx)
	connectivity := verifyStage{State: "skipped", Reason: "connectivity_not_requested", ObservedAtMS: time.Now().UnixMilli()}
	if !skipConnectivity {
		connectivity = verifyConnectivity(ctx, loadConfig, verifyServer)
	}
	return map[string]any{
		"schema":         "agentsam.runtime.v1",
		"result_schema":  "agentsam.runtime.verify.v1",
		"unavailable":    map[string]string{},
		"liveness":       verifyStage{OK: true, State: "responded", ObservedAtMS: time.Now().UnixMilli()},
		"pid":            os.Getpid(),
		"ppid":           os.Getppid(),
		"authentication": verifyStage{OK: true, State: "accepted", ObservedAtMS: time.Now().UnixMilli()},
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
		return verifyStage{State: "unverified", Reason: "executable_unresolved", ObservedAtMS: time.Now().UnixMilli()}
	}
	nonce := make([]byte, 8)
	if _, err := rand.Read(nonce); err != nil {
		return verifyStage{State: "unverified", Reason: "nonce_unavailable", ObservedAtMS: time.Now().UnixMilli()}
	}
	want := hex.EncodeToString(nonce)
	// The daemon runs itself: no shell, no Node, no PATH dependency, but the
	// same fork/exec, environment and output-capture path as /v1/exec.
	result := execapi.Run(ctx, exe, []string{"probe", want}, "", nil, verifyExecTimeout)
	outputBytes := len(result.Stdout)
	challengeBytes := len(want)
	stage := verifyStage{MS: &result.DurationMS, ExitCode: &result.ExitCode, OutputBytes: &outputBytes, ChallengeBytes: &challengeBytes, State: "failed", ObservedAtMS: time.Now().UnixMilli()}
	// Exec uses -1 as a sentinel for timeout/spawn/signal, not an observed exit code.
	if result.ExitCode < 0 {
		stage.ExitCode = nil
	}
	switch {
	case result.TimedOut:
		stage.Reason = "exec_timeout"
	case !result.OK:
		stage.Reason = "exec_failed"
	case strings.TrimSpace(result.Stdout) != want:
		stage.Reason = "exec_output_mismatch"
	default:
		stage.OK = true
		stage.State = "verified"
	}
	return stage
}

func verifyConnectivity(ctx context.Context, loadConfig func() (*machineConfig, error), verifyServer serverVerifier) verifyStage {
	cfg, err := loadConfig()
	if err != nil || cfg == nil {
		return verifyStage{State: "unpaired", Reason: "machine_not_paired", ObservedAtMS: time.Now().UnixMilli()}
	}
	started := time.Now()
	ctx, cancel := context.WithTimeout(ctx, verifyServerTimeout)
	defer cancel()
	stage := verifyServer(ctx, cfg)
	elapsed := time.Since(started).Milliseconds()
	stage.MS = &elapsed
	stage.ObservedAtMS = time.Now().UnixMilli()
	return stage
}

// httpServerVerifier uses the daemon's existing control-plane client. The
// credential travels only in the Authorization header and is never returned.
func httpServerVerifier(client *http.Client) serverVerifier {
	return func(ctx context.Context, cfg *machineConfig) verifyStage {
		stage := verifyStage{State: "unverified", Reason: "upstream_invalid_response"}
		scoped := *client
		scoped.Timeout = verifyServerTimeout
		// A redirect is not credential verification. Never follow it with a credential.
		scoped.CheckRedirect = func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(cfg.Server, "/")+"/api/machines/report", bytes.NewBufferString(`{"verify":true}`))
		if err != nil {
			return stage
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+cfg.Credential)
		res, err := scoped.Do(req)
		if err != nil {
			stage.State = "unreachable"
			stage.Reason = "transport_unreachable"
			if ctx.Err() != nil {
				stage.Reason = "transport_timeout"
			}
			return stage
		}
		defer res.Body.Close()
		stage.HTTPStatus = &res.StatusCode
		switch res.StatusCode {
		case http.StatusOK:
			// The control plane explicitly attests to the selected connection.
			// Transport success, malformed data or another connection are not proof.
			raw, err := io.ReadAll(io.LimitReader(res.Body, 65537))
			var out struct {
				OK           bool   `json:"ok"`
				Verified     bool   `json:"verified"`
				ConnectionID string `json:"connectionId"`
			}
			if err != nil || len(raw) > 65536 || json.Unmarshal(raw, &out) != nil || !out.OK || !out.Verified {
				return stage
			}
			if cfg.ConnectionID == "" || out.ConnectionID != cfg.ConnectionID {
				stage.Reason = "identity_mismatch"
				return stage
			}
			stage.OK, stage.State, stage.Reason = true, "valid", ""
		case http.StatusUnauthorized:
			stage.State, stage.Reason = "rejected", "device_credential_invalid"
		case http.StatusForbidden:
			stage.State, stage.Reason = "rejected", "permission_denied"
		case http.StatusConflict:
			stage.State, stage.Reason = "superseded", "connection_revoked"
		default:
			stage.Reason = "upstream_invalid_response"
		}
		return stage
	}
}
