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

	"github.com/inneranimalmedia/agentsam-go-worker/internal/execapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimeops"
)

const fakeCLI = `#!/bin/sh
echo "$@" >> "$FAKE_LOG"
case "$1" in
  ls) cat <<'J'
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
  *) exit 0 ;;
esac
`

func fakeApple(t *testing.T) (*Apple, string) {
	t.Helper()
	dir := t.TempDir()
	bin := filepath.Join(dir, "container")
	if err := os.WriteFile(bin, []byte(fakeCLI), 0o755); err != nil {
		t.Fatal(err)
	}
	log := filepath.Join(dir, "log")
	t.Setenv("FAKE_LOG", log)
	return &Apple{Binary: bin}, log
}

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
	if strings.Join(args, " ") != "create --name dev node:22 tail -f /dev/null" {
		t.Fatalf("defaults must add no mounts, ports, read-only or limits: %v", args)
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
	for _, want := range []string{"create --name web node:22 tail -f /dev/null", "start created-id", "stop web", "delete --force web"} {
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

func TestUnavailableProviderIsReportedNotGuessed(t *testing.T) {
	r := runtimeops.New()
	(&Service{Backends: []Backend{&Apple{Binary: "/nonexistent/container"}}}).Register(r)
	_, err := r.Invoke(context.Background(), "container.create", json.RawMessage(`{"image":"x"}`))
	if e, ok := err.(*runtimeops.Error); !ok || e.Code != "container_provider_unavailable" {
		t.Fatalf("%#v", err)
	}
	caps := (&Service{Backends: []Backend{&Apple{Binary: "/nonexistent/container"}}}).Capabilities(context.Background())
	if caps["container"] != false || caps["container.apple_container"] != false {
		t.Fatalf("%v", caps)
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
