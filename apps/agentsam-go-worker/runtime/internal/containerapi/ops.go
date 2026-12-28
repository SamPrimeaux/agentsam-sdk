package containerapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/dockerapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/execapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimeops"
)

// Operations is the canonical container operation set this daemon implements.
var Operations = []string{
	"container.list", "container.inspect", "container.create", "container.start",
	"container.stop", "container.delete", "container.connect", "container.logs",
	"container.exec",
}

// Service routes operations to the backends present on this machine.
type Service struct {
	Backends []Backend
	PTY      *execapi.PTYSessionManager

	mu    sync.Mutex
	cache map[string]cachedStatus
}

type cachedStatus struct {
	at     time.Time
	status Status
}

const statusTTL = 2 * time.Second

// status probes a backend, reusing a result younger than statusTTL so one
// operation does not probe the same substrate several times.
func (s *Service) status(ctx context.Context, b Backend) Status {
	s.mu.Lock()
	if c, ok := s.cache[b.Provider()]; ok && time.Since(c.at) < statusTTL {
		s.mu.Unlock()
		return c.status
	}
	s.mu.Unlock()
	st := b.Status(ctx)
	s.mu.Lock()
	if s.cache == nil {
		s.cache = map[string]cachedStatus{}
	}
	s.cache[b.Provider()] = cachedStatus{at: time.Now(), status: st}
	s.mu.Unlock()
	return st
}

func (s *Service) forget(b Backend) {
	s.mu.Lock()
	delete(s.cache, b.Provider())
	s.mu.Unlock()
}

// Statuses reports every substrate, ready or not, with the reason and next step.
func (s *Service) Statuses(ctx context.Context) []Status {
	out := make([]Status, 0, len(s.Backends))
	for _, b := range s.Backends {
		out = append(out, s.status(ctx, b))
	}
	return out
}

// NewDefault returns a service over every supported substrate.
func NewDefault(pty *execapi.PTYSessionManager) *Service {
	return &Service{Backends: []Backend{&Apple{}, &Docker{Client: dockerapi.LocalClient}}, PTY: pty}
}

// Capabilities reports which substrates are usable right now, and why not for the rest.
func (s *Service) Capabilities(ctx context.Context) map[string]any {
	caps := map[string]any{"container": false}
	providers := map[string]Status{}
	for _, st := range s.Statuses(ctx) {
		caps["container."+st.Provider] = st.Ready
		providers[st.Provider] = st
		if st.Ready {
			caps["container"] = true
		}
	}
	caps["container.providers"] = providers
	return caps
}

type input struct {
	Provider  string `json:"provider"`
	ID        string `json:"id"`
	Force     bool   `json:"force"`
	Shell     string `json:"shell"`
	Scope     string `json:"scope"`
	CWD       string `json:"cwd"`
	Cols      int    `json:"cols"`
	Tail      int    `json:"tail"`
	TimeoutMS int    `json:"timeoutMs"`
	Rows      int    `json:"rows"`
	CreateSpec
}

func decode(raw json.RawMessage) (input, error) {
	var in input
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &in); err != nil {
			return in, runtimeops.NewError(http.StatusBadRequest, "invalid_input", err.Error())
		}
	}
	if in.ID == "" {
		in.ID = in.Name
	}
	return in, nil
}

func fail(status int, code, msg string) error { return runtimeops.NewError(status, code, msg) }

func describe(st Status) string {
	msg := st.Provider + " is " + strings.ReplaceAll(st.State, "_", " ")
	if st.Detail != "" {
		msg += ": " + st.Detail
	}
	if st.Remediation != "" {
		msg += " " + st.Remediation
	}
	return msg
}

// pick chooses where a new container goes. It never moves work between
// placements on its own: with several ready substrates the caller must say which.
func (s *Service) pick(ctx context.Context, provider string) (Backend, error) {
	var ready []Backend
	var named *Status
	for _, b := range s.Backends {
		st := s.status(ctx, b)
		if provider != "" && provider == b.Provider() {
			named = &st
		}
		if (provider == "" || provider == b.Provider()) && st.Ready {
			ready = append(ready, b)
		}
	}
	switch {
	case provider != "" && named == nil:
		return nil, fail(http.StatusBadRequest, "container_provider_unknown", "unknown container provider "+provider)
	case provider != "" && len(ready) == 0:
		return nil, fail(http.StatusServiceUnavailable, "container_provider_unavailable", describe(*named))
	case len(ready) == 1:
		return ready[0], nil
	case len(ready) == 0:
		parts := []string{}
		for _, st := range s.Statuses(ctx) {
			parts = append(parts, describe(st))
		}
		return nil, fail(http.StatusServiceUnavailable, "container_provider_unavailable", "no container substrate is ready. "+strings.Join(parts, " "))
	}
	names := []string{}
	for _, b := range ready {
		names = append(names, b.Provider())
	}
	return nil, fail(http.StatusBadRequest, "container_provider_required", "several substrates are ready ("+strings.Join(names, ", ")+"); set provider")
}

// find locates the one backend that owns a container.
func (s *Service) find(ctx context.Context, in input) (Backend, Container, error) {
	if in.ID == "" {
		return nil, Container{}, fail(http.StatusBadRequest, "container_id_required", "id is required")
	}
	if err := ValidID(in.ID); err != nil {
		return nil, Container{}, fail(http.StatusBadRequest, "container_id_invalid", err.Error())
	}
	type match struct {
		b Backend
		c Container
	}
	var matches []match
	var last error
	for _, b := range s.Backends {
		if in.Provider != "" && in.Provider != b.Provider() || !s.status(ctx, b).Ready {
			continue
		}
		c, err := b.Inspect(ctx, in.ID)
		if err != nil {
			last = err
			continue
		}
		matches = append(matches, match{b, c})
	}
	switch len(matches) {
	case 1:
		return matches[0].b, matches[0].c, nil
	case 0:
		msg := "container not found: " + in.ID
		if last != nil {
			msg += " (" + last.Error() + ")"
		}
		return nil, Container{}, fail(http.StatusNotFound, "container_not_found", msg)
	}
	return nil, Container{}, fail(http.StatusConflict, "container_provider_ambiguous", fmt.Sprintf("%s exists on more than one substrate; set provider", in.ID))
}

func (s *Service) lifecycleOp(ctx context.Context, in input, act func(Backend, context.Context, string) error) (any, error) {
	b, _, err := s.find(ctx, in)
	if err != nil {
		return nil, err
	}
	if err := act(b, ctx, in.ID); err != nil {
		return nil, fail(http.StatusBadGateway, "container_provider_error", err.Error())
	}
	c, err := b.Inspect(ctx, in.ID)
	if err != nil {
		return map[string]any{"id": in.ID, "provider": b.Provider()}, nil
	}
	return map[string]any{"container": c}, nil
}

// prepare brings a substrate's own service up. It runs only on an explicit request.
func (s *Service) prepare(ctx context.Context, provider string) (any, error) {
	if provider == "" {
		return nil, fail(http.StatusBadRequest, "container_provider_required", "provider is required to start a substrate")
	}
	for _, b := range s.Backends {
		if b.Provider() != provider {
			continue
		}
		err := b.Prepare(ctx)
		s.forget(b)
		st := s.status(ctx, b)
		if err != nil && !st.Ready {
			return nil, fail(http.StatusBadGateway, "container_provider_prepare_failed", err.Error())
		}
		return map[string]any{"provider": st}, nil
	}
	return nil, fail(http.StatusBadRequest, "container_provider_unknown", "unknown container provider "+provider)
}

func (s *Service) Register(r *runtimeops.Registry) {
	r.Register("container.list", func(ctx context.Context, raw json.RawMessage) (any, error) {
		in, err := decode(raw)
		if err != nil {
			return nil, err
		}
		all := []Container{}
		for _, b := range s.Backends {
			if (in.Provider != "" && in.Provider != b.Provider()) || !s.status(ctx, b).Ready {
				continue
			}
			list, err := b.List(ctx)
			if err != nil {
				return nil, fail(http.StatusBadGateway, "container_provider_error", b.Provider()+": "+err.Error())
			}
			all = append(all, list...)
		}
		return map[string]any{"containers": all, "providers": s.Statuses(ctx)}, nil
	})
	r.Register("container.inspect", func(ctx context.Context, raw json.RawMessage) (any, error) {
		in, err := decode(raw)
		if err != nil {
			return nil, err
		}
		_, c, err := s.find(ctx, in)
		if err != nil {
			return nil, err
		}
		return map[string]any{"container": c}, nil
	})
	r.Register("container.create", func(ctx context.Context, raw json.RawMessage) (any, error) {
		in, err := decode(raw)
		if err != nil {
			return nil, err
		}
		if strings.TrimSpace(in.Image) == "" {
			return nil, fail(http.StatusBadRequest, "container_image_required", "image is required")
		}
		b, err := s.pick(ctx, in.Provider)
		if err != nil {
			return nil, err
		}
		spec := in.CreateSpec
		spec.Name = in.Name
		if err := spec.Validate(); err != nil {
			return nil, fail(http.StatusBadRequest, "container_invalid_input", err.Error())
		}
		if len(spec.Command) == 0 && (spec.KeepAlive == nil || *spec.KeepAlive) {
			spec.Command = []string{"tail", "-f", "/dev/null"}
		}
		id, err := b.Create(ctx, spec)
		if err != nil {
			return nil, fail(http.StatusBadGateway, "container_create_failed", err.Error())
		}
		if spec.Start == nil || *spec.Start {
			if err := b.Start(ctx, id); err != nil {
				return nil, fail(http.StatusBadGateway, "container_start_failed", "created "+id+" but start failed: "+err.Error())
			}
		}
		c, err := b.Inspect(ctx, id)
		if err != nil {
			return map[string]any{"container": Container{ID: id, Provider: b.Provider()}}, nil
		}
		return map[string]any{"container": c}, nil
	})
	r.Register("container.start", func(ctx context.Context, raw json.RawMessage) (any, error) {
		in, err := decode(raw)
		if err != nil {
			return nil, err
		}
		if in.Scope == "provider" {
			return s.prepare(ctx, in.Provider)
		}
		return s.lifecycleOp(ctx, in, func(b Backend, ctx context.Context, id string) error { return b.Start(ctx, id) })
	})
	r.Register("container.stop", func(ctx context.Context, raw json.RawMessage) (any, error) {
		in, err := decode(raw)
		if err != nil {
			return nil, err
		}
		return s.lifecycleOp(ctx, in, func(b Backend, ctx context.Context, id string) error { return b.Stop(ctx, id) })
	})
	r.Register("container.delete", func(ctx context.Context, raw json.RawMessage) (any, error) {
		in, err := decode(raw)
		if err != nil {
			return nil, err
		}
		b, _, err := s.find(ctx, in)
		if err != nil {
			return nil, err
		}
		if err := b.Delete(ctx, in.ID, in.Force); err != nil {
			return nil, fail(http.StatusBadGateway, "container_delete_failed", err.Error())
		}
		return map[string]any{"deleted": true, "id": in.ID, "provider": b.Provider()}, nil
	})
	r.Register("container.logs", func(ctx context.Context, raw json.RawMessage) (any, error) {
		in, err := decode(raw)
		if err != nil {
			return nil, err
		}
		b, c, err := s.find(ctx, in)
		if err != nil {
			return nil, err
		}
		tail := in.Tail
		if tail <= 0 {
			tail = 250
		}
		if tail > 1000 {
			tail = 1000
		}
		logs, err := b.Logs(ctx, in.ID, tail)
		if err != nil {
			return nil, fail(http.StatusBadGateway, "container_logs_failed", err.Error())
		}
		const maxLogBytes = 64 << 10
		truncated := false
		if len(logs) > maxLogBytes {
			logs, truncated = logs[len(logs)-maxLogBytes:], true
		}
		return map[string]any{"logs": logs, "tail": tail, "truncated": truncated,
			"container": map[string]any{"id": c.ID, "provider": b.Provider(), "state": c.State}}, nil
	})
	r.Register("container.exec", func(ctx context.Context, raw json.RawMessage) (any, error) {
		in, err := decode(raw)
		if err != nil {
			return nil, err
		}
		if err := validCommand(in.Command); err != nil {
			return nil, fail(http.StatusBadRequest, "container_invalid_input", err.Error())
		}
		b, c, err := s.find(ctx, in)
		if err != nil {
			return nil, err
		}
		if c.State != "running" {
			return nil, fail(http.StatusConflict, "container_not_running", "container "+in.ID+" is "+c.State+"; start it first")
		}
		res, err := runExec(ctx, b.ExecCommand(in.ID, in.Command), execTimeout(in.TimeoutMS))
		if err != nil {
			return nil, fail(http.StatusBadGateway, "container_exec_failed", err.Error())
		}
		return map[string]any{"exitCode": res.ExitCode, "stdout": res.Stdout, "stderr": res.Stderr,
			"truncated": res.Truncated, "timedOut": res.TimedOut,
			"container": map[string]any{"id": c.ID, "provider": b.Provider(), "state": c.State}}, nil
	})
	r.Register("container.connect", func(ctx context.Context, raw json.RawMessage) (any, error) {
		in, err := decode(raw)
		if err != nil {
			return nil, err
		}
		b, c, err := s.find(ctx, in)
		if err != nil {
			return nil, err
		}
		if c.State != "running" {
			return nil, fail(http.StatusConflict, "container_not_running", "container "+in.ID+" is "+c.State+"; start it first")
		}
		if s.PTY == nil {
			return nil, fail(http.StatusServiceUnavailable, "terminal_unavailable", "terminal sessions are not available")
		}
		shell := in.Shell
		if shell == "" {
			shell = "/bin/sh"
		}
		if err := validShell(shell); err != nil {
			return nil, fail(http.StatusBadRequest, "container_invalid_input", err.Error())
		}
		cwd := in.CWD
		if cwd == "" {
			cwd, _ = os.UserHomeDir()
		}
		session, err := s.PTY.CreateCommand(cwd, in.Cols, in.Rows, b.ShellCommand(in.ID, shell))
		if err != nil {
			return nil, fail(http.StatusBadGateway, "container_connect_failed", err.Error())
		}
		return map[string]any{"session": session, "container": c, "attach": "/v1/pty/sessions/" + session.ID}, nil
	})
}
