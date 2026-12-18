package containerapi

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strings"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/dockerapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/execapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimeops"
)

// Operations is the canonical container operation set this daemon implements.
var Operations = []string{
	"container.list", "container.inspect", "container.create", "container.start",
	"container.stop", "container.delete", "container.connect",
}

// Service routes operations to the backends present on this machine.
type Service struct {
	Backends []Backend
	PTY      *execapi.PTYSessionManager
}

// NewDefault returns a service over every supported substrate.
func NewDefault(pty *execapi.PTYSessionManager) *Service {
	return &Service{Backends: []Backend{&Apple{}, &Docker{Client: dockerapi.LocalClient}}, PTY: pty}
}

// Capabilities reports which substrates are usable right now.
func (s *Service) Capabilities(ctx context.Context) map[string]any {
	caps := map[string]any{"container": false}
	for _, b := range s.Backends {
		ok := b.Available(ctx)
		caps["container."+b.Provider()] = ok
		if ok {
			caps["container"] = true
		}
	}
	return caps
}

type input struct {
	Provider string `json:"provider"`
	ID       string `json:"id"`
	Force    bool   `json:"force"`
	Shell    string `json:"shell"`
	CWD      string `json:"cwd"`
	Cols     int    `json:"cols"`
	Rows     int    `json:"rows"`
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

func (s *Service) pick(ctx context.Context, provider string) (Backend, error) {
	for _, b := range s.Backends {
		if (provider == "" || provider == b.Provider()) && b.Available(ctx) {
			return b, nil
		}
	}
	if provider != "" {
		return nil, fail(http.StatusServiceUnavailable, "container_provider_unavailable", provider+" is not available on this machine")
	}
	return nil, fail(http.StatusServiceUnavailable, "container_provider_unavailable", "no container substrate is available on this machine")
}

// find locates the backend that owns a container.
func (s *Service) find(ctx context.Context, in input) (Backend, Container, error) {
	if in.ID == "" {
		return nil, Container{}, fail(http.StatusBadRequest, "container_id_required", "id is required")
	}
	var last error
	for _, b := range s.Backends {
		if in.Provider != "" && in.Provider != b.Provider() || !b.Available(ctx) {
			continue
		}
		c, err := b.Inspect(ctx, in.ID)
		if err == nil {
			return b, c, nil
		}
		last = err
	}
	msg := "container not found: " + in.ID
	if last != nil {
		msg += " (" + last.Error() + ")"
	}
	return nil, Container{}, fail(http.StatusNotFound, "container_not_found", msg)
}

func (s *Service) Register(r *runtimeops.Registry) {
	r.Register("container.list", func(ctx context.Context, raw json.RawMessage) (any, error) {
		in, err := decode(raw)
		if err != nil {
			return nil, err
		}
		all := []Container{}
		for _, b := range s.Backends {
			if (in.Provider != "" && in.Provider != b.Provider()) || !b.Available(ctx) {
				continue
			}
			list, err := b.List(ctx)
			if err != nil {
				return nil, fail(http.StatusBadGateway, "container_provider_error", b.Provider()+": "+err.Error())
			}
			all = append(all, list...)
		}
		return map[string]any{"containers": all}, nil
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
	lifecycle := func(name string, act func(Backend, context.Context, string) error) {
		r.Register(name, func(ctx context.Context, raw json.RawMessage) (any, error) {
			in, err := decode(raw)
			if err != nil {
				return nil, err
			}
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
		})
	}
	lifecycle("container.start", func(b Backend, ctx context.Context, id string) error { return b.Start(ctx, id) })
	lifecycle("container.stop", func(b Backend, ctx context.Context, id string) error { return b.Stop(ctx, id) })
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
