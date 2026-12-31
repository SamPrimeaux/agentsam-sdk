package execapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestPTYSessionManagerUsesOrdinaryMachineCWD(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	manager := NewPTYSessionManager()
	defer manager.CloseAll()

	cwd := t.TempDir()
	session, err := manager.Create(cwd, 100, 32)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	if session.cwd != cwd {
		t.Fatalf("expected arbitrary machine cwd %q, got %q", cwd, session.cwd)
	}
	if snapshot := session.snapshot(); snapshot.State != "running" || snapshot.CWD != cwd {
		t.Fatalf("unexpected session snapshot: %#v", snapshot)
	}
	// A session does not need a registered project, workspace, or worktree.
	session.writeInput([]byte("printf 'agentsamd-pty-proof\\n'\n"))
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		session.mu.Lock()
		var output strings.Builder
		for _, chunk := range session.output {
			output.Write(chunk.data)
		}
		session.mu.Unlock()
		if strings.Contains(output.String(), "agentsamd-pty-proof") {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("PTY did not execute a command in the requested machine directory")
}

func TestPTYSessionWebSocketDetachesAndReattachesSameProcess(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	manager := NewPTYSessionManager()
	defer manager.CloseAll()
	cwd := t.TempDir()
	session, err := manager.Create(cwd, 80, 24)
	if err != nil {
		t.Fatal(err)
	}

	handler := PersistentPTYHandler(func(token string) bool { return token == "test-token" }, manager)
	server := httptest.NewServer(handler)
	defer server.Close()
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/pty?token=test-token&session_id=" + url.QueryEscape(session.id)

	first, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("first attach: %v", err)
	}
	_, message, err := first.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	var attached map[string]any
	if err := json.Unmarshal(message, &attached); err != nil {
		t.Fatalf("decode attach message: %v", err)
	}
	if attached["type"] != "session_attached" || attached["session_id"] != session.id {
		t.Fatalf("unexpected attach message: %#v", attached)
	}
	if err := first.WriteMessage(websocket.BinaryMessage, []byte("printf 'reattach-proof\\n'\n")); err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		session.mu.Lock()
		var output strings.Builder
		for _, chunk := range session.output {
			output.Write(chunk.data)
		}
		session.mu.Unlock()
		if strings.Contains(output.String(), "reattach-proof") {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	session.mu.Lock()
	var output strings.Builder
	for _, chunk := range session.output {
		output.Write(chunk.data)
	}
	state := session.state
	session.mu.Unlock()
	if !strings.Contains(output.String(), "reattach-proof") {
		t.Fatal("command output was not retained")
	}
	if state != "running" {
		t.Fatalf("expected running process after command, got %q", state)
	}
	_ = first.Close()

	// A new socket attaches to the same server-owned process and receives the
	// bounded output buffer rather than starting a new shell.
	second, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("reattach: %v", err)
	}
	defer second.Close()
	_, message, err = second.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(message, &attached); err != nil {
		t.Fatal(err)
	}
	if attached["session_id"] != session.id {
		t.Fatalf("reattached a different session: %#v", attached)
	}
	_ = second.SetReadDeadline(time.Now().Add(2 * time.Second))
	for {
		kind, data, readErr := second.ReadMessage()
		if readErr != nil {
			t.Fatalf("expected replayed output: %v", readErr)
		}
		if kind == websocket.BinaryMessage && strings.Contains(string(data), "reattach-proof") {
			break
		}
	}
	if snapshot := session.snapshot(); snapshot.State != "running" {
		t.Fatalf("reattach changed process state: %#v", snapshot)
	}
}

func TestPTYSessionRESTLifecycleRequiresPairingToken(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	manager := NewPTYSessionManager()
	defer manager.CloseAll()
	handler := PTYSessionsHandler(func(r *http.Request) bool { return r.Header.Get("X-Agentsamd-Token") == "ok" }, manager)
	server := httptest.NewServer(handler)
	defer server.Close()

	unauthorized := httptest.NewRequest(http.MethodGet, "/v1/pty/sessions", nil)
	unauthorizedResponse := httptest.NewRecorder()
	handler.ServeHTTP(unauthorizedResponse, unauthorized)
	if unauthorizedResponse.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", unauthorizedResponse.Code)
	}

	cwd := t.TempDir()
	body := `{"cwd":` + mustJSONString(cwd) + `,"cols":90,"rows":30}`
	createRequest := httptest.NewRequest(http.MethodPost, "/v1/pty/sessions", strings.NewReader(body))
	createRequest.Header.Set("X-Agentsamd-Token", "ok")
	createResponse := httptest.NewRecorder()
	handler.ServeHTTP(createResponse, createRequest)
	if createResponse.Code != http.StatusCreated {
		t.Fatalf("create failed: %d %s", createResponse.Code, createResponse.Body.String())
	}
	var payload struct {
		Session PTYSessionSnapshot `json:"session"`
	}
	if err := json.Unmarshal(createResponse.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Session.ID == "" || payload.Session.CWD != cwd {
		t.Fatalf("bad created session: %#v", payload.Session)
	}

	deleteRequest := httptest.NewRequest(http.MethodDelete, "/v1/pty/sessions/"+payload.Session.ID, nil)
	deleteRequest.Header.Set("X-Agentsamd-Token", "ok")
	deleteResponse := httptest.NewRecorder()
	handler.ServeHTTP(deleteResponse, deleteRequest)
	if deleteResponse.Code != http.StatusOK {
		t.Fatalf("delete failed: %d %s", deleteResponse.Code, deleteResponse.Body.String())
	}
	if _, ok := manager.Get(payload.Session.ID); ok {
		t.Fatal("session still registered after delete")
	}
}

func mustJSONString(value string) string {
	data, _ := json.Marshal(value)
	return string(data)
}

var _ = os.ErrNotExist

func TestPTYSessionSnapshotCarriesPIDAndStartedAt(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	manager := NewPTYSessionManager()
	defer manager.CloseAll()
	session, err := manager.Create(t.TempDir(), 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	snapshot := session.snapshot()
	if snapshot.PID <= 0 {
		t.Fatalf("snapshot must carry the shell pid, got %#v", snapshot)
	}
	if snapshot.StartedAt.IsZero() || !snapshot.StartedAt.Equal(snapshot.CreatedAt) {
		t.Fatalf("started_at must be the process start time, got %#v", snapshot)
	}
	if session.cmd == nil || session.cmd.Process == nil || snapshot.PID != session.cmd.Process.Pid {
		t.Fatalf("snapshot pid %d does not match process %#v", snapshot.PID, session.cmd)
	}
}

func TestPTYSessionUnknownIDReportsGoneInsteadOfSubstitutingShell(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	manager := NewPTYSessionManager()
	defer manager.CloseAll()
	handler := PersistentPTYHandler(func(token string) bool { return token == "test-token" }, manager)
	server := httptest.NewServer(handler)
	defer server.Close()
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/pty?token=test-token&session_id=pty_gone_after_restart"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	_, message, err := conn.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	var frame map[string]any
	if err := json.Unmarshal(message, &frame); err != nil {
		t.Fatal(err)
	}
	if frame["type"] != "error" || frame["code"] != "pty_session_not_found" {
		t.Fatalf("unknown session must report gone, got %#v", frame)
	}
	if len(manager.List()) != 0 {
		t.Fatalf("no substitute shell may be created, sessions=%#v", manager.List())
	}
}

func TestPTYSessionDetachKeepsProcessCloseKillsIt(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	manager := NewPTYSessionManager()
	defer manager.CloseAll()
	session, err := manager.Create(t.TempDir(), 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	handler := PersistentPTYHandler(func(token string) bool { return token == "test-token" }, manager)
	server := httptest.NewServer(handler)
	defer server.Close()
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/pty?token=test-token&session_id=" + url.QueryEscape(session.id)
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, message, err := conn.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	var attached map[string]any
	if err := json.Unmarshal(message, &attached); err != nil {
		t.Fatal(err)
	}
	if attached["pid"] == nil || attached["started_at"] == nil {
		t.Fatalf("session_attached must carry pid and started_at, got %#v", attached)
	}
	// Detach: socket close only.
	_ = conn.Close()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if snap := session.snapshot(); snap.State == "running" && !snap.Attached {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if snap := session.snapshot(); snap.State != "running" {
		t.Fatalf("detach must not kill the process, state=%q", snap.State)
	}
	if _, ok := manager.Get(session.id); !ok {
		t.Fatal("detach must keep the session registered for reattach")
	}
	// Close: kill + unregister.
	if !manager.Close(session.id) {
		t.Fatal("close should report the session existed")
	}
	if _, ok := manager.Get(session.id); ok {
		t.Fatal("close must unregister the session")
	}
	if snap := session.snapshot(); snap.State != "closed" {
		t.Fatalf("close must mark closed, state=%q", snap.State)
	}
}

func TestPTYWebSocketSelectsRequestedShell(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	manager := NewPTYSessionManager()
	defer manager.CloseAll()
	server := httptest.NewServer(PersistentPTYHandler(func(token string) bool { return token == "test-token" }, manager))
	defer server.Close()
	exercised := 0
	for _, name := range []string{"bash", "fish", "nu"} {
		executable, err := exec.LookPath(name)
		if err != nil {
			continue
		}
		t.Run(name, func(t *testing.T) {
			endpoint := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/pty?token=test-token&cwd=" + url.QueryEscape(t.TempDir()) + "&shell=" + url.QueryEscape(executable)
			conn, _, err := websocket.DefaultDialer.Dial(endpoint, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
			_, message, err := conn.ReadMessage()
			if err != nil {
				t.Fatal(err)
			}
			var attached map[string]any
			if err := json.Unmarshal(message, &attached); err != nil {
				t.Fatal(err)
			}
			if attached["type"] != "session_attached" || attached["shell"] != executable {
				t.Fatalf("requested %s, received %#v", executable, attached)
			}
			id, ok := attached["session_id"].(string)
			if !ok || !manager.Close(id) {
				t.Fatal("new PTY was not recorded")
			}
		})
		exercised++
	}
	if exercised == 0 {
		t.Skip("none of the tested shells are installed")
	}
}
