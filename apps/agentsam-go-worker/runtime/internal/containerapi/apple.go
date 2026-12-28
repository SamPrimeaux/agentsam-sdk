package containerapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Apple drives the Apple `container` CLI. All reads use its JSON output.
type Apple struct {
	// Binary is the CLI path; empty means a trusted install location.
	Binary string
	// HostInfo reports the host platform; nil means the real host.
	HostInfo func(ctx context.Context) (goos, goarch, macVersion string)
}

func (a *Apple) Provider() string { return ProviderApple }

var appleInstallPaths = []string{"/opt/homebrew/bin/container", "/usr/local/bin/container", "/usr/bin/container"}

// trustedFile is true for a regular executable that neither it nor its
// directory lets group or others modify.
func trustedFile(p string) bool {
	info, err := os.Stat(p)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o111 == 0 || info.Mode().Perm()&0o022 != 0 {
		return false
	}
	dir, err := os.Stat(filepath.Dir(p))
	return err == nil && dir.Mode().Perm()&0o002 == 0
}

// bin resolves the CLI to an absolute, trusted path. It never runs whatever
// happens to be first on a caller-influenced PATH.
func (a *Apple) bin() string {
	if a.Binary != "" {
		return a.Binary
	}
	for _, candidate := range appleInstallPaths {
		if trustedFile(candidate) {
			return candidate
		}
	}
	if found, err := exec.LookPath("container"); err == nil {
		if resolved, err := filepath.EvalSymlinks(found); err == nil && filepath.IsAbs(resolved) && trustedFile(resolved) {
			return resolved
		}
	}
	return ""
}

// cliEnv is the only environment the CLI sees: no inherited tokens or keys.
func cliEnv() []string {
	env := []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"}
	for _, key := range []string{"HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "TERM"} {
		if v := os.Getenv(key); v != "" {
			env = append(env, key+"="+v)
		}
	}
	return env
}

func (a *Apple) run(ctx context.Context, args ...string) ([]byte, error) {
	bin := a.bin()
	if bin == "" {
		return nil, errors.New("Apple container CLI is not installed")
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = cliEnv()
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

func realHostInfo(ctx context.Context) (string, string, string) {
	version := ""
	if runtime.GOOS == "darwin" {
		if out, err := exec.CommandContext(ctx, "/usr/bin/sw_vers", "-productVersion").Output(); err == nil {
			version = strings.TrimSpace(string(out))
		}
	}
	return runtime.GOOS, runtime.GOARCH, version
}

const appleRemedyInstall = "Install Apple's container tool from https://github.com/apple/container/releases, then check again."

// Status reports readiness and, when not ready, the exact reason and next step.
func (a *Apple) Status(ctx context.Context) Status {
	st := Status{Provider: ProviderApple}
	info := a.HostInfo
	if info == nil {
		info = realHostInfo
	}
	goos, goarch, mac := info(ctx)
	if goos != "darwin" || goarch != "arm64" {
		st.State, st.Detail = "unsupported_host", "Apple Container runs on Macs with Apple silicon."
		return st
	}
	if major, err := strconv.Atoi(strings.SplitN(mac, ".", 2)[0]); err != nil || major < 26 {
		st.State, st.Detail = "unsupported_host", "Apple Container needs macOS 26 or later (this Mac reports "+strings.TrimSpace(mac)+")."
		return st
	}
	if a.bin() == "" {
		st.State, st.Detail, st.Remediation = "not_installed", "Apple's container tool was not found.", appleRemedyInstall
		return st
	}
	probe, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if out, err := a.run(probe, "--version"); err == nil {
		if i := strings.Index(string(out), "version "); i >= 0 {
			st.Version = strings.Fields(string(out)[i+len("version "):])[0]
		}
	}
	if _, err := a.run(probe, "ls", "--format", "json"); err != nil {
		st.State, st.Detail, st.CanPrepare = "service_stopped", err.Error(), true
		st.Remediation = "Start the container service from Machines & Runtimes. The first start downloads a Linux kernel."
		return st
	}
	st.State, st.Ready = "ready", true
	return st
}

// Prepare starts the container service. It also installs Apple's default Linux
// kernel on first run, which is why it only runs on an explicit request.
func (a *Apple) Prepare(ctx context.Context) error {
	if st := a.Status(ctx); st.State == "ready" {
		return nil
	} else if !st.CanPrepare {
		return errors.New(st.Detail)
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	_, err := a.run(ctx, "system", "start", "--enable-kernel-install", "--timeout", "120")
	return err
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
		Managed: c.Labels[LabelManaged] == "true",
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
	if err := ValidID(id); err != nil {
		return Container{}, err
	}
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
	args = append(args, "-l", LabelManaged+"=true")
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
	if err := spec.Validate(); err != nil {
		return "", err
	}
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
	if err := ValidID(id); err != nil {
		return err
	}
	_, err := a.run(ctx, "start", id)
	return err
}

func (a *Apple) Stop(ctx context.Context, id string) error {
	if err := ValidID(id); err != nil {
		return err
	}
	_, err := a.run(ctx, "stop", id)
	return err
}

func (a *Apple) Delete(ctx context.Context, id string, force bool) error {
	if err := ValidID(id); err != nil {
		return err
	}
	args := []string{"delete"}
	if force {
		args = append(args, "--force")
	}
	_, err := a.run(ctx, append(args, id)...)
	return err
}

// Logs returns the last tail lines of the container's stdio (`container logs -n`).
func (a *Apple) Logs(ctx context.Context, id string, tail int) (string, error) {
	if err := ValidID(id); err != nil {
		return "", err
	}
	if tail <= 0 {
		tail = 250
	}
	b, err := a.run(ctx, "logs", "-n", strconv.Itoa(tail), id)
	return string(b), err
}

func (a *Apple) ExecCommand(id string, command []string) []string {
	return append([]string{a.bin(), "exec", id}, command...)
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
