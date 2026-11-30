package sshtunnel

import (
	"context"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// TestHelperProcess is re-executed as a fake `ssh`.
func TestHelperProcess(t *testing.T) {
	mode := os.Getenv("SSHTUNNEL_HELPER")
	if mode == "" {
		return
	}
	var local string
	args := os.Args
	for i, a := range args {
		if a == "-L" && i+1 < len(args) {
			// "<local host:port>:<remote host:port>" -> first host:port pair
			parts := strings.Split(args[i+1], ":")
			local = parts[0] + ":" + parts[1]
		}
	}
	if mode == "denied" {
		os.Stderr.WriteString("user@host: Permission denied (publickey).\n")
		os.Exit(255)
	}
	ln, err := net.Listen("tcp", local)
	if err != nil {
		os.Exit(2)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) })
	go func() { _ = http.Serve(ln, mux) }()
	if mode == "drop_once" {
		marker := os.Getenv("SSHTUNNEL_MARKER")
		if _, err := os.Stat(marker); err != nil {
			_ = os.WriteFile(marker, []byte("x"), 0o600)
			time.Sleep(700 * time.Millisecond)
			os.Exit(255) // simulate a dead link
		}
	}
	time.Sleep(time.Hour)
}

func freeAddr(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().String()
}

func helperSupervisor(t *testing.T, mode string) *Supervisor {
	t.Helper()
	s, err := New(Config{
		Target:       "user@host",
		Local:        freeAddr(t),
		Remote:       "127.0.0.1:18765",
		ReadyTimeout: 5 * time.Second,
		Backoff:      Backoff{Min: 20 * time.Millisecond, Max: 60 * time.Millisecond, StableAfter: time.Hour},
	})
	if err != nil {
		t.Fatal(err)
	}
	marker := t.TempDir() + "/dropped"
	s.newCmd = func(ctx context.Context, args []string) *exec.Cmd {
		cmd := exec.CommandContext(ctx, os.Args[0], append([]string{"-test.run=TestHelperProcess", "--"}, args...)...)
		cmd.Env = append(os.Environ(), "SSHTUNNEL_HELPER="+mode, "SSHTUNNEL_MARKER="+marker)
		return cmd
	}
	return s
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestNewRejectsUnsafeInput(t *testing.T) {
	good := Config{Target: "u@h", Local: "127.0.0.1:2000", Remote: "127.0.0.1:18765"}
	for name, mut := range map[string]func(*Config){
		"option-injection": func(c *Config) { c.Target = "-oProxyCommand=touch /tmp/x" },
		"whitespace":       func(c *Config) { c.Target = "u@h -p 1" },
		"empty":            func(c *Config) { c.Target = "" },
		"bad-local":        func(c *Config) { c.Local = "nope" },
		"bad-port":         func(c *Config) { c.Remote = "127.0.0.1:99999" },
	} {
		c := good
		mut(&c)
		if _, err := New(c); err == nil {
			t.Errorf("%s: expected error", name)
		}
	}
	if _, err := New(good); err != nil {
		t.Fatalf("valid config rejected: %v", err)
	}
}

func TestArgsForwardAndTargetLast(t *testing.T) {
	s, _ := New(Config{Target: "u@h", Local: "127.0.0.1:2000", Remote: "127.0.0.1:18765", ExtraArgs: []string{"-p", "2222"}})
	args := strings.Join(s.Args(), " ")
	for _, want := range []string{"-N", "ExitOnForwardFailure=yes", "ServerAliveInterval=15", "BatchMode=yes", "-L 127.0.0.1:2000:127.0.0.1:18765", "-p 2222"} {
		if !strings.Contains(args, want) {
			t.Errorf("args missing %q: %s", want, args)
		}
	}
	if a := s.Args(); a[len(a)-1] != "u@h" {
		t.Errorf("target must be last, got %v", a)
	}
}

func TestReachesUpThroughRealProbe(t *testing.T) {
	s := helperSupervisor(t, "serve")
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = s.Run(ctx); close(done) }()
	waitFor(t, "up", func() bool { return s.Status().State == StateUp })
	cancel()
	<-done
	if s.Status().State != StateStopped {
		t.Fatalf("expected stopped, got %s", s.Status().State)
	}
}

func TestRecoversAfterDroppedLink(t *testing.T) {
	s := helperSupervisor(t, "drop_once")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = s.Run(ctx) }()
	waitFor(t, "first up", func() bool { return s.Status().State == StateUp })
	waitFor(t, "restart recorded", func() bool { return s.Status().Restarts >= 1 })
	waitFor(t, "up again after drop", func() bool { return s.Status().State == StateUp && s.Status().Restarts >= 1 })
}

func TestSurfacesSSHStderrOnAuthFailure(t *testing.T) {
	s := helperSupervisor(t, "denied")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = s.Run(ctx) }()
	waitFor(t, "backoff with error", func() bool {
		st := s.Status()
		return st.Restarts >= 2 && strings.Contains(st.LastError, "Permission denied")
	})
	if s.Status().State == StateUp {
		t.Fatal("must never report up when ssh was denied")
	}
}

func TestRefusesForeignListenerOnLocalPort(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	s := helperSupervisor(t, "serve")
	s.cfg.Local = ln.Addr().String()
	_, runErr := s.runOnce(context.Background())
	if runErr == nil || !strings.Contains(runErr.Error(), "unavailable") {
		t.Fatalf("expected local-port-unavailable error, got %v", runErr)
	}
}
