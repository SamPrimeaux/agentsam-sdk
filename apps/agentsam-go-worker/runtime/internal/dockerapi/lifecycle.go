package dockerapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// PortBinding publishes one container port on the host.
type PortBinding struct {
	HostIP        string
	HostPort      string
	ContainerPort string
	Proto         string
}

// CreateOptions describes a container to create. Zero values mean engine defaults.
type CreateOptions struct {
	Name, Image string
	Cmd, Env    []string
	Labels      map[string]string
	WorkingDir  string
	Binds       []string
	Ports       []PortBinding
	NetworkMode string
	MemoryBytes int64
	NanoCPUs    int64
	ReadOnly    bool
	AutoRemove  bool
}

type InspectedMount struct {
	Source, Target string
	ReadOnly       bool
}

// Inspected is the subset of the engine's inspect document that agentsamd reports.
type Inspected struct {
	ID, Name, Image, State, Created, StartedAt, IPAddress string
	MemoryBytes, NanoCPUs                                 int64
	ReadOnly                                              bool
	Labels                                                map[string]string
	Mounts                                                []InspectedMount
	Ports                                                 []string
}

// Inspect returns one container's configuration and state.
func (c *Client) Inspect(ctx context.Context, container string) (Inspected, error) {
	if !ValidName(container) {
		return Inspected{}, errors.New("invalid container id")
	}
	var raw struct {
		ID      string `json:"Id"`
		Name    string
		Created string
		Config  struct {
			Image  string
			Labels map[string]string
		}
		State struct {
			Status    string
			StartedAt string
		}
		HostConfig struct {
			Memory         int64
			NanoCpus       int64
			ReadonlyRootfs bool
		}
		NetworkSettings struct {
			IPAddress string
			Ports     map[string][]struct{ HostIp, HostPort string }
		}
		Mounts []struct {
			Source, Destination string
			RW                  bool
		}
	}
	if err := c.json(ctx, http.MethodGet, "/containers/"+container+"/json", nil, &raw); err != nil {
		return Inspected{}, err
	}
	out := Inspected{
		ID: raw.ID, Name: strings.TrimPrefix(raw.Name, "/"), Image: raw.Config.Image, State: raw.State.Status,
		Created: raw.Created, StartedAt: raw.State.StartedAt, IPAddress: raw.NetworkSettings.IPAddress,
		MemoryBytes: raw.HostConfig.Memory, NanoCPUs: raw.HostConfig.NanoCpus, ReadOnly: raw.HostConfig.ReadonlyRootfs,
		Labels: raw.Config.Labels,
	}
	for _, m := range raw.Mounts {
		out.Mounts = append(out.Mounts, InspectedMount{Source: m.Source, Target: m.Destination, ReadOnly: !m.RW})
	}
	for containerPort, bindings := range raw.NetworkSettings.Ports {
		for _, b := range bindings {
			out.Ports = append(out.Ports, fmt.Sprintf("%s:%s:%s", b.HostIp, b.HostPort, containerPort))
		}
	}
	return out, nil
}

// splitImage separates repository and tag; digests stay whole.
func splitImage(image string) (repository, tag string) {
	if strings.Contains(image, "@") {
		return image, ""
	}
	slash := strings.LastIndex(image, "/")
	if colon := strings.LastIndex(image, ":"); colon > slash {
		return image[:colon], image[colon+1:]
	}
	return image, "latest"
}

// PullImage pulls an image and waits for the engine to finish.
func (c *Client) PullImage(ctx context.Context, image string) error {
	repository, tag := splitImage(image)
	query := url.Values{"fromImage": {repository}}
	if tag != "" {
		query.Set("tag", tag)
	}
	resp, err := c.do(ctx, http.MethodPost, "/images/create", query, nil, "")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if resp.StatusCode >= 300 {
		return &EngineError{Status: resp.StatusCode, Message: engineMessage(body)}
	}
	for _, line := range bytes.Split(body, []byte("\n")) {
		var event struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(line, &event) == nil && event.Error != "" {
			return &EngineError{Status: http.StatusBadGateway, Message: event.Error}
		}
	}
	return nil
}

// Create creates a container, pulling the image once when the engine does not have it.
func (c *Client) Create(ctx context.Context, opts CreateOptions) (string, error) {
	host := map[string]any{"AutoRemove": opts.AutoRemove, "ReadonlyRootfs": opts.ReadOnly}
	if opts.MemoryBytes > 0 {
		host["Memory"] = opts.MemoryBytes
	}
	if opts.NanoCPUs > 0 {
		host["NanoCpus"] = opts.NanoCPUs
	}
	if len(opts.Binds) > 0 {
		host["Binds"] = opts.Binds
	}
	if opts.NetworkMode != "" {
		host["NetworkMode"] = opts.NetworkMode
	}
	exposed := map[string]struct{}{}
	bindings := map[string][]map[string]string{}
	for _, p := range opts.Ports {
		proto := p.Proto
		if proto == "" {
			proto = "tcp"
		}
		key := p.ContainerPort + "/" + proto
		exposed[key] = struct{}{}
		bindings[key] = append(bindings[key], map[string]string{"HostIp": p.HostIP, "HostPort": p.HostPort})
	}
	if len(bindings) > 0 {
		host["PortBindings"] = bindings
	}
	body := map[string]any{"Image": opts.Image, "Tty": true, "OpenStdin": true, "HostConfig": host}
	if len(opts.Cmd) > 0 {
		body["Cmd"] = opts.Cmd
	}
	if len(opts.Env) > 0 {
		body["Env"] = opts.Env
	}
	if len(opts.Labels) > 0 {
		body["Labels"] = opts.Labels
	}
	if opts.WorkingDir != "" {
		body["WorkingDir"] = opts.WorkingDir
	}
	if len(exposed) > 0 {
		body["ExposedPorts"] = exposed
	}
	payload, _ := json.Marshal(body)
	query := url.Values{}
	if opts.Name != "" {
		query.Set("name", opts.Name)
	}
	attempt := func() (string, error) {
		resp, err := c.do(ctx, http.MethodPost, "/containers/create", query, bytes.NewReader(payload), "application/json")
		if err != nil {
			return "", err
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
		if resp.StatusCode >= 300 {
			return "", &EngineError{Status: resp.StatusCode, Message: engineMessage(b)}
		}
		var created struct {
			ID string `json:"Id"`
		}
		if err := json.Unmarshal(b, &created); err != nil || created.ID == "" {
			return "", errors.New("docker create returned no id")
		}
		return created.ID, nil
	}
	id, err := attempt()
	var engine *EngineError
	if errors.As(err, &engine) && engine.Status == http.StatusNotFound {
		if pullErr := c.PullImage(ctx, opts.Image); pullErr != nil {
			return "", pullErr
		}
		id, err = attempt()
	}
	return id, err
}

// RemoveContainer deletes a container; force also stops a running one.
func (c *Client) RemoveContainer(ctx context.Context, container string, force bool) error {
	if !ValidName(container) {
		return errors.New("invalid container id")
	}
	query := url.Values{"force": {fmt.Sprint(force)}}
	resp, err := c.do(ctx, http.MethodDelete, "/containers/"+container, query, nil, "")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode >= 300 {
		return &EngineError{Status: resp.StatusCode, Message: engineMessage(b)}
	}
	return nil
}
