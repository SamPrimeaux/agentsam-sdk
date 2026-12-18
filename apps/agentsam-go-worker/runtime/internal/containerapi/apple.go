package containerapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"sort"
	"strings"
	"time"
)

// Apple drives the Apple `container` CLI. All reads use its JSON output.
type Apple struct {
	// Binary is the CLI path; empty means `container` on PATH.
	Binary string
}

func (a *Apple) bin() string {
	if a.Binary != "" {
		return a.Binary
	}
	return "container"
}

func (a *Apple) Provider() string { return ProviderApple }

func (a *Apple) run(ctx context.Context, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, a.bin(), args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	cmd.WaitDelay = 2 * time.Second
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return stdout.Bytes(), errors.New(msg)
	}
	return stdout.Bytes(), nil
}

// Available is true when the CLI exists and its system service answers.
func (a *Apple) Available(ctx context.Context) bool {
	if _, err := exec.LookPath(a.bin()); err != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	_, err := a.run(ctx, "ls", "--format", "json")
	return err == nil
}

type appleRecord struct {
	ID            string `json:"id"`
	Configuration struct {
		ID    string `json:"id"`
		Image struct {
			Reference string `json:"reference"`
		} `json:"image"`
		Resources struct {
			CPUs          float64 `json:"cpus"`
			MemoryInBytes int64   `json:"memoryInBytes"`
		} `json:"resources"`
		Platform struct {
			OS           string `json:"os"`
			Architecture string `json:"architecture"`
		} `json:"platform"`
		Labels        map[string]string `json:"labels"`
		CreationDate  string            `json:"creationDate"`
		ReadOnly      bool              `json:"readOnly"`
		Mounts        []map[string]any  `json:"mounts"`
		PublishedPort []map[string]any  `json:"publishedPorts"`
	} `json:"configuration"`
	Status struct {
		State       string `json:"state"`
		StartedDate string `json:"startedDate"`
		Networks    []struct {
			IPv4Address string `json:"ipv4Address"`
		} `json:"networks"`
	} `json:"status"`
}

func str(m map[string]any, keys ...string) string {
	for _, k := range keys {
		switch v := m[k].(type) {
		case string:
			if v != "" {
				return v
			}
		case float64:
			return fmt.Sprintf("%d", int64(v))
		}
	}
	return ""
}

func (r appleRecord) container() Container {
	c := r.Configuration
	id := c.ID
	if id == "" {
		id = r.ID
	}
	out := Container{
		ID: id, Provider: ProviderApple, Image: c.Image.Reference, State: r.Status.State,
		CPUs: c.Resources.CPUs, MemoryBytes: c.Resources.MemoryInBytes, ReadOnly: c.ReadOnly,
		CreatedAt: c.CreationDate, StartedAt: r.Status.StartedDate, Labels: c.Labels,
	}
	if c.Platform.OS != "" {
		out.Platform = c.Platform.OS + "/" + c.Platform.Architecture
	}
	if len(r.Status.Networks) > 0 {
		out.IPAddress = strings.SplitN(r.Status.Networks[0].IPv4Address, "/", 2)[0]
	}
	for _, m := range c.Mounts {
		out.Mounts = append(out.Mounts, Mount{
			Source: str(m, "source"), Target: str(m, "destination", "target"),
			ReadOnly: m["readonly"] == true || m["readOnly"] == true,
		})
	}
	for _, p := range c.PublishedPort {
		out.Ports = append(out.Ports, Port{
			HostIP: str(p, "hostAddress", "hostIp"), HostPort: str(p, "hostPort"),
			ContainerPort: str(p, "containerPort"), Protocol: str(p, "proto", "protocol"),
		})
	}
	return out
}

func (a *Apple) List(ctx context.Context) ([]Container, error) {
	b, err := a.run(ctx, "ls", "-a", "--format", "json")
	if err != nil {
		return nil, err
	}
	var records []appleRecord
	if err := json.Unmarshal(b, &records); err != nil {
		return nil, fmt.Errorf("container ls: unreadable JSON: %w", err)
	}
	out := make([]Container, 0, len(records))
	for _, r := range records {
		out = append(out, r.container())
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, nil
}

func (a *Apple) Inspect(ctx context.Context, id string) (Container, error) {
	b, err := a.run(ctx, "inspect", id)
	if err != nil {
		return Container{}, err
	}
	var records []appleRecord
	if json.Unmarshal(b, &records) != nil || len(records) == 0 {
		var single appleRecord
		if err := json.Unmarshal(b, &single); err != nil {
			return Container{}, fmt.Errorf("container inspect: unreadable JSON: %w", err)
		}
		records = []appleRecord{single}
	}
	return records[0].container(), nil
}

func (a *Apple) createArgs(spec CreateSpec) []string {
	args := []string{"create"}
	if spec.Name != "" {
		args = append(args, "--name", spec.Name)
	}
	if spec.CPUs > 0 {
		args = append(args, "-c", fmt.Sprint(int(spec.CPUs+0.999)))
	}
	if spec.MemoryBytes > 0 {
		args = append(args, "-m", fmt.Sprintf("%dM", (spec.MemoryBytes+(1<<20)-1)>>20))
	}
	if spec.WorkingDir != "" {
		args = append(args, "-w", spec.WorkingDir)
	}
	if spec.ReadOnly {
		args = append(args, "--read-only")
	}
	if spec.AutoRemove {
		args = append(args, "--rm")
	}
	for _, k := range sortedKeys(spec.Env) {
		args = append(args, "-e", k+"="+spec.Env[k])
	}
	for _, k := range sortedKeys(spec.Labels) {
		args = append(args, "-l", k+"="+spec.Labels[k])
	}
	for _, m := range spec.Mounts {
		v := "type=bind,source=" + m.Source + ",target=" + m.Target
		if m.ReadOnly {
			v += ",readonly"
		}
		args = append(args, "--mount", v)
	}
	for _, p := range spec.Ports {
		v := p.HostPort + ":" + p.ContainerPort
		if p.HostIP != "" {
			v = p.HostIP + ":" + v
		}
		if p.Protocol != "" {
			v += "/" + p.Protocol
		}
		args = append(args, "-p", v)
	}
	args = append(args, spec.Image)
	return append(args, spec.Command...)
}

func (a *Apple) Create(ctx context.Context, spec CreateSpec) (string, error) {
	b, err := a.run(ctx, a.createArgs(spec)...)
	if err != nil {
		return "", err
	}
	id := strings.TrimSpace(string(b))
	if i := strings.LastIndex(id, "\n"); i >= 0 {
		id = strings.TrimSpace(id[i+1:])
	}
	if id == "" {
		id = spec.Name
	}
	if id == "" {
		return "", errors.New("container create returned no id")
	}
	return id, nil
}

func (a *Apple) Start(ctx context.Context, id string) error {
	_, err := a.run(ctx, "start", id)
	return err
}

func (a *Apple) Stop(ctx context.Context, id string) error {
	_, err := a.run(ctx, "stop", id)
	return err
}

func (a *Apple) Delete(ctx context.Context, id string, force bool) error {
	args := []string{"delete"}
	if force {
		args = append(args, "--force")
	}
	_, err := a.run(ctx, append(args, id)...)
	return err
}

func (a *Apple) ShellCommand(id, shell string) []string {
	return []string{a.bin(), "exec", "-it", id, shell}
}

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
