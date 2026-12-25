package execapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestEnsureShellStartsThenReusesTheSameBashSession(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash is not installed")
	}
	manager := NewPTYSessionManager()
	defer manager.CloseAll()
	cwd := t.TempDir()

	first, reused, err := manager.EnsureShell(cwd, 80, 24, "bash", true)
	if err != nil || reused {
		t.Fatalf("first call must start a session: reused=%v err=%v", reused, err)
	}
	if first.Shell != bash {
		t.Fatalf("expected %s, got %s", bash, first.Shell)
	}
	again, reused, err := manager.EnsureShell(cwd, 80, 24, "bash", true)
	if err != nil || !reused || again.ID != first.ID || again.PID != first.PID {
		t.Fatalf("second call must reuse the same process: %#v reused=%v err=%v", again, reused, err)
	}
	fresh, reused, err := manager.EnsureShell(cwd, 80, 24, "bash", false)
	if err != nil || reused || fresh.ID == first.ID {
		t.Fatalf("reuse=false must start a new session: %#v reused=%v err=%v", fresh, reused, err)
	}
	other, reused, err := manager.EnsureShell(t.TempDir(), 80, 24, "bash", true)
	if err != nil || reused || other.ID == first.ID {
		t.Fatalf("a different directory must not reuse: %#v reused=%v err=%v", other, reused, err)
	}
}

func TestEnsureShellDoesNotReuseAnotherShellOrAnExitedSession(t *testing.T) {
	if _, err := exec.LookPath("bash"); err != nil {
		t.Skip("bash is not installed")
	}
	manager := NewPTYSessionManager()
	defer manager.CloseAll()
	cwd := t.TempDir()
	bash, _, err := manager.EnsureShell(cwd, 80, 24, "bash", true)
	if err != nil {
		t.Fatal(err)
	}
	sh, reused, err := manager.EnsureShell(cwd, 80, 24, "sh", true)
	if err != nil || reused || sh.ID == bash.ID {
		t.Fatalf("a different shell must start its own session: %#v reused=%v err=%v", sh, reused, err)
	}
	session, _ := manager.Get(bash.ID)
	session.writeInput([]byte("exit\n"))
	waitForState(t, manager, bash.ID, "exited")
	restarted, reused, err := manager.EnsureShell(cwd, 80, 24, "bash", true)
	if err != nil || reused || restarted.ID == bash.ID {
		t.Fatalf("an exited shell must be replaced, not reused: %#v reused=%v err=%v", restarted, reused, err)
	}
}

func TestEnsureShellRejectsUnknownShellsAndKeepsTheDefault(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	manager := NewPTYSessionManager()
	defer manager.CloseAll()
	if _, _, err := manager.EnsureShell(t.TempDir(), 80, 24, "definitely-not-a-shell", true); err == nil || err.Error() != "terminal_shell_unavailable" {
		t.Fatalf("unknown shell must be refused, got %v", err)
	}
	def, _, err := manager.EnsureShell(t.TempDir(), 80, 24, "", false)
	if err != nil || filepath.Base(def.Shell) != "sh" {
		t.Fatalf("no shell named keeps the $SHELL default: %#v %v", def, err)
	}
}

func TestPTYSessionsRouteAcceptsShellAndReuse(t *testing.T) {
	if _, err := exec.LookPath("bash"); err != nil {
		t.Skip("bash is not installed")
	}
	manager := NewPTYSessionManager()
	defer manager.CloseAll()
	handler := PTYSessionsHandler(func(*http.Request) bool { return true }, manager)
	cwd := t.TempDir()
	post := func() (int, map[string]any) {
		body, _ := json.Marshal(map[string]any{"cwd": cwd, "shell": "bash", "reuse": true})
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/pty/sessions", bytes.NewReader(body)))
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	code1, one := post()
	code2, two := post()
	if code1 != 201 || one["reused"] != false {
		t.Fatalf("first POST must create: %d %v", code1, one)
	}
	if code2 != 200 || two["reused"] != true {
		t.Fatalf("second POST must reuse: %d %v", code2, two)
	}
	if one["session"].(map[string]any)["id"] != two["session"].(map[string]any)["id"] {
		t.Fatalf("the same session id is expected: %v %v", one, two)
	}
}

func waitForState(t *testing.T, manager *PTYSessionManager, id, want string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if session, ok := manager.Get(id); ok && session.snapshot().State == want {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("session %s never reached state %s", id, want)
}
