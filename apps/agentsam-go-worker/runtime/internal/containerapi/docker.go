package containerapi

import (
	"context"
	"errors"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/dockerapi"
)

// Docker serves the Docker-compatible engine already used by /v1/docker/*.
type Docker struct {
	// Client opens an engine client; nil means dockerapi.LocalClient.
	Client func() (*dockerapi.Client, error)
}

func (d *Docker) client() (*dockerapi.Client, error) {
	if d.Client != nil {
		return d.Client()
	}
	return dockerapi.LocalClient()
}

func (d *Docker) Provider() string { return ProviderDocker }

func (d *Docker) Status(ctx context.Context) Status {
	st := Status{Provider: ProviderDocker}
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	c, err := d.client()
	if err != nil {
		st.State, st.Detail = "not_installed", "No Docker-compatible engine socket was found."
		st.Remediation = "Install and start Docker Desktop, Colima or another Docker-compatible engine."
		return st
	}
	defer c.CloseIdleConnections()
	v, err := c.Version(ctx)
	if err != nil || v == "" {
		st.State, st.Detail = "unreachable", "The Docker engine did not answer."
		st.Remediation = "Start your Docker engine, then check again."
		return st
	}
	st.State, st.Ready, st.Version = "ready", true, v
	return st
}

// Prepare is not supported: Docker engines are started by their own app.
func (d *Docker) Prepare(ctx context.Context) error {
	return errors.New("the Docker engine is started from its own application")
}

func (d *Docker) with(fn func(*dockerapi.Client) error) error {
	c, err := d.client()
	if err != nil {
		return err
	}
	defer c.CloseIdleConnections()
	return fn(c)
}

func (d *Docker) List(ctx context.Context) ([]Container, error) {
	var out []Container
	err := d.with(func(c *dockerapi.Client) error {
		list, err := c.Containers(ctx)
		for _, item := range list {
			id := item.ID
			if len(item.Names) > 0 {
				id = strings.TrimPrefix(item.Names[0], "/")
			}
			out = append(out, Container{ID: id, Provider: ProviderDocker, Image: item.Image, State: item.State})
		}
		return err
	})
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, err
}

func (d *Docker) Inspect(ctx context.Context, id string) (Container, error) {
	var out Container
	err := d.with(func(c *dockerapi.Client) error {
		in, err := c.Inspect(ctx, id)
		if err != nil {
			return err
		}
		out = Container{
			ID: in.Name, Provider: ProviderDocker, Image: in.Image, State: in.State, IPAddress: in.IPAddress,
			CPUs: float64(in.NanoCPUs) / 1e9, MemoryBytes: in.MemoryBytes, ReadOnly: in.ReadOnly,
			CreatedAt: in.Created, StartedAt: in.StartedAt, Labels: in.Labels, Managed: in.Labels[LabelManaged] == "true",
		}
		if out.ID == "" {
			out.ID = in.ID
		}
		for _, m := range in.Mounts {
			out.Mounts = append(out.Mounts, Mount{Source: m.Source, Target: m.Target, ReadOnly: m.ReadOnly})
		}
		return nil
	})
	return out, err
}

func (d *Docker) Create(ctx context.Context, spec CreateSpec) (string, error) {
	if err := spec.Validate(); err != nil {
		return "", err
	}
	if spec.Labels == nil {
		spec.Labels = map[string]string{}
	}
	spec.Labels[LabelManaged] = "true"
	opts := dockerapi.CreateOptions{
		Name: spec.Name, Image: spec.Image, Cmd: spec.Command, Labels: spec.Labels,
		WorkingDir: spec.WorkingDir, MemoryBytes: spec.MemoryBytes, NanoCPUs: int64(spec.CPUs * 1e9),
		ReadOnly: spec.ReadOnly, AutoRemove: spec.AutoRemove,
	}
	for _, k := range sortedKeys(spec.Env) {
		opts.Env = append(opts.Env, k+"="+spec.Env[k])
	}
	for _, m := range spec.Mounts {
		bind := m.Source + ":" + m.Target
		if m.ReadOnly {
			bind += ":ro"
		}
		opts.Binds = append(opts.Binds, bind)
	}
	for _, p := range spec.Ports {
		if _, err := strconv.Atoi(p.HostPort); err != nil {
			return "", errors.New("port hostPort must be numeric")
		}
		opts.Ports = append(opts.Ports, dockerapi.PortBinding{HostIP: p.HostIP, HostPort: p.HostPort, ContainerPort: p.ContainerPort, Proto: p.Protocol})
	}
	var id string
	err := d.with(func(c *dockerapi.Client) (err error) {
		id, err = c.Create(ctx, opts)
		return err
	})
	if err == nil && spec.Name != "" {
		id = spec.Name
	}
	return id, err
}

func (d *Docker) Start(ctx context.Context, id string) error {
	if err := ValidID(id); err != nil {
		return err
	}
	return d.with(func(c *dockerapi.Client) error { return c.Lifecycle(ctx, id, "start") })
}

func (d *Docker) Stop(ctx context.Context, id string) error {
	if err := ValidID(id); err != nil {
		return err
	}
	return d.with(func(c *dockerapi.Client) error { return c.Lifecycle(ctx, id, "stop") })
}

func (d *Docker) Delete(ctx context.Context, id string, force bool) error {
	if err := ValidID(id); err != nil {
		return err
	}
	return d.with(func(c *dockerapi.Client) error { return c.RemoveContainer(ctx, id, force) })
}

func (d *Docker) Logs(ctx context.Context, id string, tail int) (string, error) {
	if err := ValidID(id); err != nil {
		return "", err
	}
	var out string
	err := d.with(func(c *dockerapi.Client) (err error) {
		out, err = c.Logs(ctx, id, tail)
		return err
	})
	return out, err
}

func (d *Docker) ExecCommand(id string, command []string) []string {
	argv := d.ShellCommand(id, "")
	return append([]string{argv[0], "exec", id}, command...)
}

func (d *Docker) ShellCommand(id, shell string) []string {
	bin := "docker"
	if p, err := exec.LookPath("docker"); err == nil {
		bin = p
	}
	return []string{bin, "exec", "-it", id, shell}
}
