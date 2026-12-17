package execapi

import (
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"testing"
	"time"
)

func TestParseProcessTable(t *testing.T) {
	rows := parseProcessTable("  1     0 root       0.0  0.1    05-02:11:09 /sbin/launchd\n 4242   1 sam       12.5  3.0       00:05 node server.js --port 80\nbad line\n")
	if len(rows) != 2 || rows[1].PID != 4242 || rows[1].CPU != 12.5 || rows[1].Command != "node server.js --port 80" {
		t.Fatalf("unexpected rows: %#v", rows)
	}
}

func TestProcHandlerListsFiltersAndKillsOwnChild(t *testing.T) {
	h := ProcHandler(func(*http.Request) bool { return true })
	child := exec.Command("sleep", "30")
	if err := child.Start(); err != nil {
		t.Skip("sleep unavailable")
	}
	waited := make(chan struct{})
	go func() { _ = child.Wait(); close(waited) }()
	pid := child.Process.Pid

	_, out := ptyCall(t, h, http.MethodGet, "/v1/proc?q=sleep%2030", "")
	found := false
	for _, p := range out["processes"].([]any) {
		if int(p.(map[string]any)["pid"].(float64)) == pid {
			found = true
		}
	}
	if !found {
		t.Fatalf("child %d not listed: %v", pid, out)
	}

	if code, _ := ptyCall(t, h, http.MethodPost, "/v1/proc", `{"pid":1,"signal":"kill"}`); code != 400 {
		t.Fatalf("pid 1 must be protected, got %d", code)
	}
	if code, _ := ptyCall(t, h, http.MethodPost, "/v1/proc", `{"pid":`+strconv.Itoa(os.Getpid())+`}`); code != 400 {
		t.Fatalf("daemon pid must be protected, got %d", code)
	}
	if code, _ := ptyCall(t, h, http.MethodPost, "/v1/proc", `{"pid":`+strconv.Itoa(pid)+`,"signal":"nope"}`); code != 400 {
		t.Fatalf("bad signal must be 400, got %d", code)
	}
	if code, out := ptyCall(t, h, http.MethodPost, "/v1/proc", `{"pid":`+strconv.Itoa(pid)+`,"signal":"term"}`); code != 200 {
		t.Fatalf("term: %d %v", code, out)
	}
	select {
	case <-waited:
	case <-time.After(3 * time.Second):
		t.Fatal("child survived SIGTERM")
	}
}

func TestProcHandlerRequiresAuth(t *testing.T) {
	h := ProcHandler(func(*http.Request) bool { return false })
	if code, _ := ptyCall(t, h, http.MethodGet, "/v1/proc", ""); code != 401 {
		t.Fatalf("expected 401, got %d", code)
	}
}
