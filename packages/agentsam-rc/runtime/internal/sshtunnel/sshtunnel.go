// Package sshtunnel keeps an SSH local port-forward to a remote agentsamd
// alive. It drives the system `ssh` binary (so ~/.ssh/config, agents,
// ProxyJump and hardware keys all work) and supervises it: readiness is
// proven with a real request through the tunnel, a dropped or wedged link is
// replaced, and restarts use jittered exponential backoff that resets once a
// connection has proven stable.
//
// This is the `ssh` transport of agentsam.runtime.v1: the remote end still
// speaks agentsamd on its own loopback; SSH only carries the bytes.
package sshtunnel

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/backoff"
)

// State is the supervisor lifecycle state.
type State string

const (
	StateConnecting State = "connecting"
	StateUp         State = "up"
	StateBackoff    State = "backoff"
	StateStopped    State = "stopped"
)

// Backoff is the shared reconnect policy.
type Backoff = backoff.Policy

// Config describes one forward: Local (this computer) -> Remote (as seen from
// the SSH server).
type Config struct {
	Target       string   // user@host or an ssh_config alias
	Local        string   // host:port to listen on locally
	Remote       string   // host:port reached from the SSH server
	SSHBin       string   // default "ssh"
	ExtraArgs    []string // e.g. -p 2222 -i key -J jump
	ReadyTimeout time.Duration
	Backoff      Backoff
	// Probe proves the far end answers through the tunnel. Default: GET /health == 200.
	Probe func(ctx context.Context, local string) error
}

// Status is a point-in-time snapshot.
type Status struct {
	State     State     `json:"state"`
	Restarts  int       `json:"restarts"`
	LastError string    `json:"last_error,omitempty"`
	Since     time.Time `json:"since"`
}

// Supervisor runs and restarts one ssh forward.
type Supervisor struct {
	cfg    Config
	newCmd func(ctx context.Context, args []string) *exec.Cmd

	mu sync.Mutex
	st Status
}

// New validates cfg and fills defaults.
func New(cfg Config) (*Supervisor, error) {
	cfg.Target = strings.TrimSpace(cfg.Target)
	if cfg.Target == "" {
		return nil, errors.New("sshtunnel: target is required")
	}
	// A leading '-' would be parsed by ssh as an option (e.g. -oProxyCommand=...).
	if strings.HasPrefix(cfg.Target, "-") || strings.ContainsAny(cfg.Target, " \t\r\n") {
		return nil, fmt.Errorf("sshtunnel: invalid target %q", cfg.Target)
	}
	if err := validHostPort(cfg.Local); err != nil {
		return nil, fmt.Errorf("sshtunnel: local: %w", err)
	}
	if err := validHostPort(cfg.Remote); err != nil {
		return nil, fmt.Errorf("sshtunnel: remote: %w", err)
	}
	if cfg.SSHBin == "" {
		cfg.SSHBin = "ssh"
	}
	if cfg.ReadyTimeout <= 0 {
		cfg.ReadyTimeout = 20 * time.Second
	}
	cfg.Backoff = cfg.Backoff.Default()
	if cfg.Probe == nil {
		cfg.Probe = httpHealthProbe
	}
	s := &Supervisor{cfg: cfg}
	s.newCmd = func(ctx context.Context, args []string) *exec.Cmd {
		return exec.CommandContext(ctx, cfg.SSHBin, args...)
	}
	s.st = Status{State: StateConnecting, Since: time.Now()}
	return s, nil
}

func validHostPort(v string) error {
	_, p, err := net.SplitHostPort(v)
	if err != nil {
		return err
	}
	n, err := strconv.Atoi(p)
	if err != nil || n < 1 || n > 65535 {
		return fmt.Errorf("bad port in %q", v)
	}
	return nil
}

// Args returns the ssh argument vector. Exposed for tests.
func (s *Supervisor) Args() []string {
	args := []string{
		"-N", "-T",
		"-o", "ExitOnForwardFailure=yes",
		"-o", "ServerAliveInterval=15",
		"-o", "ServerAliveCountMax=3",
		"-o", "BatchMode=yes", // never block a daemon on a password prompt
		"-o", "ConnectTimeout=10",
		"-L", s.cfg.Local + ":" + s.cfg.Remote,
	}
	args = append(args, s.cfg.ExtraArgs...)
	return append(args, s.cfg.Target)
}

// Status returns the current snapshot.
func (s *Supervisor) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.st
}

func (s *Supervisor) set(state State, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.st.State = state
	s.st.Since = time.Now()
	if err != nil {
		s.st.LastError = err.Error()
	} else if state == StateUp {
		s.st.LastError = "" // a healthy link must not look unhealthy
	}
	if state == StateBackoff {
		s.st.Restarts++
	}
}

// Run blocks until ctx is cancelled, keeping the forward alive.
func (s *Supervisor) Run(ctx context.Context) error {
	attempt := 0
	for ctx.Err() == nil {
		s.set(StateConnecting, nil)
		upFor, err := s.runOnce(ctx)
		if ctx.Err() != nil {
			break
		}
		if upFor >= s.cfg.Backoff.StableAfter {
			attempt = 0
		}
		delay := s.cfg.Backoff.Delay(attempt)
		attempt++
		s.set(StateBackoff, err)
		if !backoff.Sleep(ctx, delay) {
			break
		}
	}
	s.set(StateStopped, nil)
	return ctx.Err()
}

// runOnce starts ssh, waits for a proven-ready tunnel, then blocks until ssh
// exits. It returns how long the tunnel was up and why it ended.
func (s *Supervisor) runOnce(ctx context.Context) (time.Duration, error) {
	// ssh with ExitOnForwardFailure exits on a busy port, but a foreign
	// listener could satisfy our readiness probe first; refuse up front.
	ln, err := net.Listen("tcp", s.cfg.Local)
	if err != nil {
		return 0, fmt.Errorf("local address %s unavailable: %w", s.cfg.Local, err)
	}
	_ = ln.Close()

	cctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := s.newCmd(cctx, s.Args())
	tail := &tailBuffer{max: 512}
	cmd.Stderr = tail
	if err := cmd.Start(); err != nil {
		return 0, fmt.Errorf("start ssh: %w", err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()

	readyCtx, readyCancel := context.WithTimeout(cctx, s.cfg.ReadyTimeout)
	defer readyCancel()
	var lastProbe error
	for ready := false; !ready; {
		select {
		case werr := <-done:
			return 0, exitError(werr, tail)
		case <-readyCtx.Done():
			cancel()
			<-done
			if ctx.Err() != nil {
				return 0, ctx.Err()
			}
			return 0, fmt.Errorf("tunnel not ready within %s: %v", s.cfg.ReadyTimeout, lastProbe)
		case <-time.After(250 * time.Millisecond):
			pctx, pc := context.WithTimeout(readyCtx, 3*time.Second)
			lastProbe = s.cfg.Probe(pctx, s.cfg.Local)
			pc()
			ready = lastProbe == nil
		}
	}

	s.set(StateUp, nil)
	upSince := time.Now()
	werr := <-done
	return time.Since(upSince), exitError(werr, tail)
}

func exitError(werr error, tail *tailBuffer) error {
	msg := strings.TrimSpace(tail.String())
	switch {
	case werr != nil && msg != "":
		return fmt.Errorf("ssh exited: %v: %s", werr, msg)
	case werr != nil:
		return fmt.Errorf("ssh exited: %v", werr)
	case msg != "":
		return fmt.Errorf("ssh exited: %s", msg)
	}
	return errors.New("ssh exited")
}

func httpHealthProbe(ctx context.Context, local string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+local+"/health", nil)
	if err != nil {
		return err
	}
	resp, err := (&http.Client{}).Do(req)
	if err != nil {
		return err
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("health returned %d", resp.StatusCode)
	}
	return nil
}

// tailBuffer keeps the last max bytes written (ssh's own diagnostics).
type tailBuffer struct {
	mu  sync.Mutex
	max int
	b   []byte
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.b = append(t.b, p...)
	if len(t.b) > t.max {
		t.b = t.b[len(t.b)-t.max:]
	}
	return len(p), nil
}

func (t *tailBuffer) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return string(t.b)
}
