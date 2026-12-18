package execapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func ptyCall(t *testing.T, h http.Handler, method, path, body string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestPTYSessionHTTPInputOutputSignal(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	manager := NewPTYSessionManager()
	defer manager.CloseAll()
	h := PTYSessionsHandler(func(*http.Request) bool { return true }, manager)

	code, created := ptyCall(t, h, http.MethodPost, "/v1/pty/sessions", `{"cwd":"`+t.TempDir()+`"}`)
	if code != 201 {
		t.Fatalf("create: %d %v", code, created)
	}
	id := created["session"].(map[string]any)["id"].(string)
	base := "/v1/pty/sessions/" + id

	if code, out := ptyCall(t, h, http.MethodPost, base+"/input", `{"data":"printf 'proof-%s' one","enter":true}`); code != 200 || out["written"].(float64) < 1 {
		t.Fatalf("input: %d %v", code, out)
	}
	var next int64
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		_, out := ptyCall(t, h, http.MethodGet, base+"/output?offset=0", "")
		if strings.Contains(out["data"].(string), "proof-one") {
			next = int64(out["next_offset"].(float64))
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if next == 0 {
		t.Fatal("output never contained the command result")
	}

	// A second command: reading from next_offset must not replay the first result.
	ptyCall(t, h, http.MethodPost, base+"/input", `{"data":"printf 'proof-%s' two","enter":true}`)
	seen := false
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		_, out := ptyCall(t, h, http.MethodGet, base+"/output?offset="+strconv.FormatInt(next, 10), "")
		data := out["data"].(string)
		if strings.Contains(data, "proof-two") {
			seen = true
			if strings.Contains(data, "proof-one") {
				t.Fatalf("offset read replayed old output: %q", data)
			}
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !seen {
		t.Fatal("second command output never arrived")
	}

	if _, out := ptyCall(t, h, http.MethodGet, base+"/output?limit=8", ""); len(out["data"].(string)) > 8 {
		t.Fatalf("tail ignored limit: %v", out["data"])
	}
	if code, _ := ptyCall(t, h, http.MethodGet, base+"/output?offset=-3", ""); code != 400 {
		t.Fatalf("negative offset should be 400, got %d", code)
	}
	if code, _ := ptyCall(t, h, http.MethodPost, base+"/signal", `{"signal":"bogus"}`); code != 400 {
		t.Fatalf("bogus signal should be 400, got %d", code)
	}
	if code, out := ptyCall(t, h, http.MethodPost, base+"/signal", `{"signal":"kill"}`); code != 200 {
		t.Fatalf("kill: %d %v", code, out)
	}
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if _, out := ptyCall(t, h, http.MethodGet, base+"/output", ""); out["state"] == "exited" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if code, out := ptyCall(t, h, http.MethodPost, base+"/input", `{"data":"x"}`); code != 409 {
		t.Fatalf("input after exit should be 409, got %d %v", code, out)
	}
	if code, _ := ptyCall(t, h, http.MethodGet, "/v1/pty/sessions/missing/output", ""); code != 404 {
		t.Fatalf("missing session should be 404, got %d", code)
	}
}

func TestPTYReadOutputFromReportsTruncation(t *testing.T) {
	s := &managedPTYSession{}
	feed := func(v string) {
		s.mu.Lock()
		s.output = append(s.output, ptyOutputChunk{data: []byte(v)})
		s.outputSize += len(v)
		s.outputTotal += int64(len(v))
		for s.outputSize > ptyOutputBufferBytes && len(s.output) > 1 {
			s.outputSize -= len(s.output[0].data)
			s.output = s.output[1:]
		}
		s.mu.Unlock()
	}
	feed(strings.Repeat("a", ptyOutputBufferBytes))
	feed("tail")
	_, start, _, total, truncated := s.readOutputFrom(0, 16)
	if !truncated || start == 0 || total != int64(ptyOutputBufferBytes+4) {
		t.Fatalf("expected truncation, start=%d total=%d truncated=%v", start, total, truncated)
	}
}

func TestPTYSignalIntInterruptsForegroundProgram(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	manager := NewPTYSessionManager()
	defer manager.CloseAll()
	h := PTYSessionsHandler(func(*http.Request) bool { return true }, manager)

	_, created := ptyCall(t, h, http.MethodPost, "/v1/pty/sessions", `{"cwd":"`+t.TempDir()+`"}`)
	id := created["session"].(map[string]any)["id"].(string)
	base := "/v1/pty/sessions/" + id

	waitFor := func(substr string) bool {
		deadline := time.Now().Add(4 * time.Second)
		for time.Now().Before(deadline) {
			_, out := ptyCall(t, h, http.MethodGet, base+"/output?offset=0", "")
			if strings.Contains(out["data"].(string), substr) {
				return true
			}
			time.Sleep(25 * time.Millisecond)
		}
		return false
	}

	// A foreground program that only exits on SIGINT; the shell is waiting on it.
	ptyCall(t, h, http.MethodPost, base+"/input", `{"data":"sh -c 'trap \"echo got-$((1+1))-int; exit 0\" INT; echo fg-$((3*3))-ready; while :; do sleep 0.1; done'","enter":true}`)
	if !waitFor("fg-9-ready") {
		t.Fatal("foreground program never started")
	}
	if code, out := ptyCall(t, h, http.MethodPost, base+"/signal", `{"signal":"int"}`); code != 200 {
		t.Fatalf("signal: %d %v", code, out)
	}
	if !waitFor("got-2-int") {
		t.Fatal("int never reached the foreground program")
	}
	// The shell must survive and still run commands.
	ptyCall(t, h, http.MethodPost, base+"/input", `{"data":"echo alive-$((6*7))","enter":true}`)
	if !waitFor("alive-42") {
		t.Fatal("session did not survive the interrupt")
	}
}
