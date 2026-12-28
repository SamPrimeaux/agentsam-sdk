package containerapi

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/dockerapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/execapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimeops"
)

const fakeCLI = `#!/bin/sh
echo "$@" >> "__LOG__"
case "$1" in
  --version) echo "container CLI version 9.9.9 (build: fake)" ;;
  system) mkdir -p "__DIR__" && touch "__DIR__/running" ;;
  ls) if [ ! -f "__DIR__/running" ]; then echo "XPC connection error: service not running" >&2; exit 1; fi
  cat <<'J'
[{"id":"web","configuration":{"id":"web","image":{"reference":"node:22"},"resources":{"cpus":2,"memoryInBytes":4294967296},
"platform":{"os":"linux","architecture":"arm64"},"labels":{"k":"v"},"creationDate":"2026-12-17T22:32:38Z","readOnly":false,
"mounts":[{"source":"/h","destination":"/w","readonly":true}],"publishedPorts":[{"hostAddress":"127.0.0.1","hostPort":8080,"containerPort":80,"proto":"tcp"}]},
"status":{"state":"running","startedDate":"2026-12-17T22:32:39Z","networks":[{"ipv4Address":"192.168.64.4/24"}]}}]
J
  ;;
  inspect) if [ "$2" = "web" ]; then
    cat <<'J'
[{"id":"web","configuration":{"id":"web","image":{"reference":"node:22"},"resources":{"cpus":2,"memoryInBytes":4294967296},"platform":{"os":"linux","architecture":"arm64"}},"status":{"state":"running","networks":[{"ipv4Address":"192.168.64.4/24"}]}}]
J
  else echo "container not found: $2" >&2; exit 1; fi ;;
  create) echo "created-id" ;;
  exec) echo "shell-ready"; exit 0 ;;
  logs) echo "log line for $4" ;;
  *) exit 0 ;;
esac
`

func fakeApple(t *testing.T) (*Apple, string) {
	t.Helper()
	dir := t.TempDir()
	log := filepath.Join(dir, "log")
	state := filepath.Join(dir, "state")
	// The CLI runs with a scrubbed environment, so its paths are baked in.
	script := strings.NewReplacer("__LOG__", log, "__DIR__", state).Replace(fakeCLI)
	bin := filepath.Join(dir, "container")
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("FAKE_DIR", state)
	os.MkdirAll(state, 0o755)
	os.WriteFile(filepath.Join(state, "running"), nil, 0o644)
	return &Apple{Binary: bin, HostInfo: macHost}, log
}

func macHost(context.Context) (string, string, string) { return "darwin", "arm64", "26.1" }

func invoke(t *testing.T, r *runtimeops.Registry, op string, in any) map[string]any {
	t.Helper()
	raw, _ := json.Marshal(in)
	out, err := r.Invoke(context.Background(), op, raw)
	if err != nil {
		t.Fatalf("%s: %v", op, err)
	}
	b, _ := json.Marshal(out)
	var m map[string]any
	json.Unmarshal(b, &m)
	return m
}

func TestOperationsRegisterOnceUnderCanonicalIDs(t *testing.T) {
	r := runtimeops.New()
	(&Service{}).Register(r)
	names := r.Names()
	for _, want := range Operations {
		if !slices.Contains(names, want) {
			t.Fatalf("%s not registered: %v", want, names)
		}
	}
	if len(names) != len(Operations) {
		t.Fatalf("unexpected extra operations: %v", names)
	}
}

func TestAppleListInspectParsing(t *testing.T) {
	apple, _ := fakeApple(t)
	list, err := apple.List(context.Background())
	if err != nil || len(list) != 1 {
		t.Fatalf("%v %v", list, err)
	}
	c := list[0]
	if c.ID != "web" || c.Image != "node:22" || c.State != "running" || c.CPUs != 2 || c.MemoryBytes != 4294967296 ||
		c.IPAddress != "192.168.64.4" || c.Platform != "linux/arm64" || len(c.Mounts) != 1 || !c.Mounts[0].ReadOnly ||
		len(c.Ports) != 1 || c.Ports[0].HostPort != "8080" || c.Ports[0].ContainerPort != "80" {
		t.Fatalf("%+v", c)
	}
	if _, err := apple.Inspect(context.Background(), "nope"); err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("missing container must surface the CLI error: %v", err)
	}
}

func TestAppleCreateArgsAreOpenByDefault(t *testing.T) {
	a := &Apple{}
	args := a.createArgs(CreateSpec{Name: "dev", Image: "node:22", Command: []string{"tail", "-f", "/dev/null"}})
	if strings.Join(args, " ") != "create --name dev -l agentsam.managed=true node:22 tail -f /dev/null" {
		t.Fatalf("defaults must add no mounts, ports, read-only or limits, only the managed label: %v", args)
	}
	full := a.createArgs(CreateSpec{Name: "dev", Image: "i", CPUs: 1.5, MemoryBytes: 2 << 30, ReadOnly: true, WorkingDir: "/w",
		Env: map[string]string{"B": "2", "A": "1"}, Mounts: []Mount{{Source: "/h", Target: "/w", ReadOnly: true}},
		Ports: []Port{{HostIP: "127.0.0.1", HostPort: "8080", ContainerPort: "80", Protocol: "tcp"}}})
	got := strings.Join(full, " ")
	for _, want := range []string{"-c 2", "-m 2048M", "--read-only", "-w /w", "-e A=1 -e B=2",
		"--mount type=bind,source=/h,target=/w,readonly", "-p 127.0.0.1:8080:80/tcp"} {
		if !strings.Contains(got, want) {
			t.Fatalf("missing %q in %s", want, got)
		}
	}
	if full[len(full)-1] != "i" {
		t.Fatalf("image must come last when there is no command: %v", full)
	}
}

func TestCreateStartDeleteThroughOperations(t *testing.T) {
	apple, log := fakeApple(t)
	r := runtimeops.New()
	(&Service{Backends: []Backend{apple}}).Register(r)

	invoke(t, r, "container.create", map[string]any{"name": "web", "image": "node:22"})
	invoke(t, r, "container.stop", map[string]any{"id": "web"})
	invoke(t, r, "container.delete", map[string]any{"id": "web", "force": true})
	b, _ := os.ReadFile(log)
	text := string(b)
	for _, want := range []string{"create --name web -l agentsam.managed=true node:22 tail -f /dev/null", "start created-id", "stop web", "delete --force web"} {
		if !strings.Contains(text, want) {
			t.Fatalf("missing %q in CLI log:\n%s", want, text)
		}
	}
	listed := invoke(t, r, "container.list", map[string]any{})
	if len(listed["containers"].([]any)) != 1 {
		t.Fatalf("%v", listed)
	}
	if _, err := r.Invoke(context.Background(), "container.inspect", json.RawMessage(`{"id":"ghost"}`)); err == nil {
		t.Fatal("unknown container must fail")
	} else if e, ok := err.(*runtimeops.Error); !ok || e.Code != "container_not_found" || e.Status != 404 {
		t.Fatalf("%#v", err)
	}
	if _, err := r.Invoke(context.Background(), "container.create", json.RawMessage(`{}`)); err == nil {
		t.Fatal("image is required")
	}
}

func TestConnectReturnsAPTYSessionRunningTheContainerShell(t *testing.T) {
	apple, log := fakeApple(t)
	pty := execapi.NewPTYSessionManager()
	defer pty.CloseAll()
	r := runtimeops.New()
	(&Service{Backends: []Backend{apple}, PTY: pty}).Register(r)
	out := invoke(t, r, "container.connect", map[string]any{"id": "web", "cwd": t.TempDir()})
	session := out["session"].(map[string]any)
	if session["id"] == "" || out["attach"] == "" {
		t.Fatalf("%v", out)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if b, _ := os.ReadFile(log); strings.Contains(string(b), "exec -it web /bin/sh") {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	b, _ := os.ReadFile(log)
	t.Fatalf("container shell was never launched:\n%s", b)
}

type stub struct {
	name   string
	status Status
	have   map[string]bool
	made   []CreateSpec
}

func (b *stub) Provider() string                          { return b.name }
func (b *stub) Status(context.Context) Status             { return b.status }
func (b *stub) Prepare(context.Context) error             { return nil }
func (b *stub) List(context.Context) ([]Container, error) { return nil, nil }
func (b *stub) Inspect(_ context.Context, id string) (Container, error) {
	if b.have[id] {
		return Container{ID: id, Provider: b.name, State: "running"}, nil
	}
	return Container{}, os.ErrNotExist
}
func (b *stub) Create(_ context.Context, spec CreateSpec) (string, error) {
	b.made = append(b.made, spec)
	b.have[spec.Name] = true
	return spec.Name, nil
}
func (b *stub) Start(context.Context, string) error        { return nil }
func (b *stub) Stop(context.Context, string) error         { return nil }
func (b *stub) Delete(context.Context, string, bool) error { return nil }
func (b *stub) Logs(_ context.Context, id string, tail int) (string, error) {
	return "stub logs " + id, nil
}
func (b *stub) ShellCommand(id, shell string) []string { return []string{"true"} }
func (b *stub) ExecCommand(id string, command []string) []string {
	return append([]string{"/bin/echo", b.name, id}, command...)
}

func ready(name string) *stub {
	return &stub{name: name, status: Status{Provider: name, Ready: true, State: "ready"}, have: map[string]bool{}}
}

func codeOf(t *testing.T, err error) string {
	t.Helper()
	e, ok := err.(*runtimeops.Error)
	if !ok {
		t.Fatalf("expected a typed error, got %#v", err)
	}
	return e.Code
}

func TestInjectionShapedValuesAreRejectedBeforeAnyCLICall(t *testing.T) {
	apple, log := fakeApple(t)
	r := runtimeops.New()
	(&Service{Backends: []Backend{apple}}).Register(r)
	for op, in := range map[string]string{
		"container.delete":  `{"id":"--all","force":true}`,
		"container.stop":    `{"id":"-a"}`,
		"container.inspect": `{"id":"../x"}`,
		"container.connect": `{"id":"web","shell":"--help"}`,
		"container.create":  `{"image":"--volume=/:/host"}`,
	} {
		if _, err := r.Invoke(context.Background(), op, json.RawMessage(in)); err == nil {
			t.Fatalf("%s %s must be rejected", op, in)
		}
	}
	for name, spec := range map[string]CreateSpec{
		"comma mount":    {Image: "i", Mounts: []Mount{{Source: "/a,target=/etc", Target: "/w"}}},
		"relative mount": {Image: "i", Mounts: []Mount{{Source: "a", Target: "/w"}}},
		"bad env key":    {Image: "i", Env: map[string]string{"A=B": "1"}},
		"bad port":       {Image: "i", Ports: []Port{{HostPort: "99999", ContainerPort: "80"}}},
		"managed label":  {Image: "i", Labels: map[string]string{LabelManaged: "false"}},
		"dash name":      {Image: "i", Name: "-x"},
	} {
		if err := spec.Validate(); err == nil {
			t.Fatalf("%s must be rejected", name)
		}
	}
	if b, _ := os.ReadFile(log); strings.Contains(string(b), "delete") || strings.Contains(string(b), "--all") {
		t.Fatalf("rejected input reached the CLI:\n%s", b)
	}
}

func TestNoSilentFallbackBetweenSubstrates(t *testing.T) {
	apple := &stub{name: ProviderApple, status: Status{Provider: ProviderApple, State: "service_stopped", Detail: "not running"}, have: map[string]bool{}}
	docker := ready(ProviderDocker)
	r := runtimeops.New()
	(&Service{Backends: []Backend{apple, docker}}).Register(r)

	_, err := r.Invoke(context.Background(), "container.create", json.RawMessage(`{"provider":"apple_container","image":"i","name":"a"}`))
	if codeOf(t, err) != "container_provider_unavailable" || len(docker.made) != 0 {
		t.Fatalf("asking for an unavailable substrate must fail, not run elsewhere: %v / %v", err, docker.made)
	}
	// With exactly one ready substrate and no provider named, it is unambiguous.
	invoke(t, r, "container.create", map[string]any{"image": "i", "name": "b"})
	if len(docker.made) != 1 {
		t.Fatalf("single ready substrate should be used: %v", docker.made)
	}

	both := runtimeops.New()
	(&Service{Backends: []Backend{ready(ProviderApple), ready(ProviderDocker)}}).Register(both)
	_, err = both.Invoke(context.Background(), "container.create", json.RawMessage(`{"image":"i","name":"c"}`))
	if codeOf(t, err) != "container_provider_required" {
		t.Fatalf("several ready substrates need an explicit choice: %v", err)
	}
}

func TestSameIdOnTwoSubstratesIsAmbiguous(t *testing.T) {
	a, d := ready(ProviderApple), ready(ProviderDocker)
	a.have["web"], d.have["web"] = true, true
	r := runtimeops.New()
	(&Service{Backends: []Backend{a, d}}).Register(r)
	_, err := r.Invoke(context.Background(), "container.delete", json.RawMessage(`{"id":"web"}`))
	if codeOf(t, err) != "container_provider_ambiguous" {
		t.Fatalf("%v", err)
	}
	invoke(t, r, "container.inspect", map[string]any{"id": "web", "provider": ProviderDocker})
}

func TestAppleStatusExplainsEachFirstRunState(t *testing.T) {
	ctx := context.Background()
	intel := &Apple{Binary: "/x", HostInfo: func(context.Context) (string, string, string) { return "darwin", "amd64", "26.0" }}
	if st := intel.Status(ctx); st.State != "unsupported_host" || st.Ready {
		t.Fatalf("%+v", st)
	}
	old := &Apple{Binary: "/x", HostInfo: func(context.Context) (string, string, string) { return "darwin", "arm64", "15.4" }}
	if st := old.Status(ctx); st.State != "unsupported_host" || !strings.Contains(st.Detail, "macOS 26") {
		t.Fatalf("%+v", st)
	}

	t.Setenv("PATH", t.TempDir())
	saved := appleInstallPaths
	appleInstallPaths = []string{"/nonexistent/container"}
	defer func() { appleInstallPaths = saved }()
	missing := &Apple{HostInfo: macHost}
	if st := missing.Status(ctx); st.State != "not_installed" || !strings.Contains(st.Remediation, "github.com/apple/container") || st.CanPrepare {
		t.Fatalf("%+v", st)
	}
}

func TestStoppedServiceCanBeStartedOnRequestOnly(t *testing.T) {
	apple, log := fakeApple(t)
	os.Remove(filepath.Join(os.Getenv("FAKE_DIR"), "running"))
	svc := &Service{Backends: []Backend{apple}}
	r := runtimeops.New()
	svc.Register(r)

	st := apple.Status(context.Background())
	if st.State != "service_stopped" || !st.CanPrepare || st.Version != "9.9.9" {
		t.Fatalf("%+v", st)
	}
	listed := invoke(t, r, "container.list", map[string]any{})
	if len(listed["containers"].([]any)) != 0 || len(listed["providers"].([]any)) != 1 {
		t.Fatalf("a stopped substrate lists nothing and says why: %v", listed)
	}
	if b, _ := os.ReadFile(log); strings.Contains(string(b), "system") {
		t.Fatalf("nothing may start the service on its own:\n%s", b)
	}
	caps := svc.Capabilities(context.Background())
	if caps["container"] != false || caps["container.providers"].(map[string]Status)[ProviderApple].State != "service_stopped" {
		t.Fatalf("%v", caps)
	}

	out := invoke(t, r, "container.start", map[string]any{"provider": ProviderApple, "scope": "provider"})
	if out["provider"].(map[string]any)["state"] != "ready" {
		t.Fatalf("%v", out)
	}
	if b, _ := os.ReadFile(log); !strings.Contains(string(b), "system start --enable-kernel-install") {
		t.Fatalf("explicit start must run system start:\n%s", b)
	}
	if _, err := r.Invoke(context.Background(), "container.start", json.RawMessage(`{"scope":"provider"}`)); codeOf(t, err) != "container_provider_required" {
		t.Fatalf("starting a substrate needs a named provider: %v", err)
	}
}

func TestCLIRunsWithScrubbedEnvironmentAndTrustedPath(t *testing.T) {
	t.Setenv("AGENTSAM_API_KEY", "aak_secret")
	t.Setenv("GITHUB_TOKEN", "ghp_secret")
	for _, kv := range cliEnv() {
		if strings.Contains(kv, "secret") || strings.HasPrefix(kv, "AGENTSAM_") || strings.HasPrefix(kv, "GITHUB_") {
			t.Fatalf("credential leaked into the CLI environment: %s", kv)
		}
	}
	dir := t.TempDir()
	file := filepath.Join(dir, "container")
	os.WriteFile(file, []byte("#!/bin/sh\n"), 0o755)
	if !trustedFile(file) {
		t.Fatal("a private executable must be trusted")
	}
	os.Chmod(file, 0o777)
	if trustedFile(file) {
		t.Fatal("a world-writable executable must not be trusted")
	}
	os.Chmod(file, 0o755)
	os.Chmod(dir, 0o777)
	if trustedFile(file) {
		t.Fatal("an executable in a world-writable directory must not be trusted")
	}
}

func TestDockerStatusSaysHowToFix(t *testing.T) {
	d := &Docker{Client: func() (*dockerapi.Client, error) { return nil, os.ErrNotExist }}
	if st := d.Status(context.Background()); st.State != "not_installed" || st.Ready || st.Remediation == "" {
		t.Fatalf("%+v", st)
	}
}

func TestAppleLogsThroughOperations(t *testing.T) {
	apple, log := fakeApple(t)
	r := runtimeops.New()
	(&Service{Backends: []Backend{apple}}).Register(r)
	out := invoke(t, r, "container.logs", map[string]any{"provider": ProviderApple, "id": "web", "tail": 50})
	if !strings.Contains(out["logs"].(string), "log line for web") || out["tail"] != float64(50) {
		t.Fatalf("logs result: %v", out)
	}
	b, _ := os.ReadFile(log)
	if !strings.Contains(string(b), "logs -n 50 web") {
		t.Fatalf("CLI must be asked for a bounded tail:\n%s", b)
	}
	// Tail is clamped, never unbounded.
	out = invoke(t, r, "container.logs", map[string]any{"provider": ProviderApple, "id": "web", "tail": 99999})
	if out["tail"] != float64(1000) {
		t.Fatalf("tail not clamped: %v", out)
	}
}

func TestExecRunsOnTheOwningSubstrate(t *testing.T) {
	d := ready(ProviderDocker)
	d.have["web"] = true
	r := runtimeops.New()
	(&Service{Backends: []Backend{ready(ProviderApple), d}}).Register(r)
	res, err := r.Invoke(context.Background(), "container.exec", json.RawMessage(`{"id":"web","command":["ls","-la"]}`))
	if err != nil {
		t.Fatal(err)
	}
	out, _ := json.Marshal(res)
	if !strings.Contains(string(out), `"stdout":"docker web ls -la\n"`) {
		t.Fatalf("command did not run on the owning substrate: %s", out)
	}
	_, err = r.Invoke(context.Background(), "container.exec", json.RawMessage(`{"id":"web","command":[]}`))
	if codeOf(t, err) != "container_invalid_input" {
		t.Fatalf("%v", err)
	}
}
