package imessage

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

type call struct {
	name string
	args []string
}

// fakeRun records calls and answers from a map keyed by the binary name.
type fakeRun struct {
	calls []call
	reply map[string]func(args []string) ([]byte, []byte, error)
}

func (f *fakeRun) run(_ context.Context, name string, args ...string) ([]byte, []byte, error) {
	f.calls = append(f.calls, call{name, args})
	if fn, ok := f.reply[name]; ok {
		return fn(args)
	}
	return nil, nil, nil
}

func newSvc(t *testing.T, goos string, f *fakeRun) *Service {
	t.Helper()
	dir := t.TempDir()
	chat := filepath.Join(dir, "chat.db")
	if err := os.WriteFile(chat, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := New(Config{GOOS: goos, ChatDB: chat, StatePath: filepath.Join(dir, "imessage.json"), Run: f.run})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func selfReply(login string) func([]string) ([]byte, []byte, error) {
	return func([]string) ([]byte, []byte, error) {
		return []byte(fmt.Sprintf(`[{"login":%q}]`, login)), nil, nil
	}
}

func TestSendPassesHandleAndTextAsArgvNotScript(t *testing.T) {
	f := &fakeRun{reply: map[string]func([]string) ([]byte, []byte, error){"sqlite3": selfReply("E:Me@Example.com")}}
	s := newSvc(t, "darwin", f)
	evil := "hi\" & do shell script \"touch /tmp/pwn\" & \"\nline two"
	if err := s.Send(context.Background(), "", evil); err != nil {
		t.Fatal(err)
	}
	var osa *call
	for i := range f.calls {
		if f.calls[i].name == "osascript" {
			osa = &f.calls[i]
		}
	}
	if osa == nil {
		t.Fatal("osascript not invoked")
	}
	// -e <script> <handle> <text>: untrusted values are the last two argv entries.
	if len(osa.args) != 4 || osa.args[0] != "-e" || osa.args[1] != sendScript {
		t.Fatalf("unexpected argv %q", osa.args)
	}
	if osa.args[2] != "me@example.com" || osa.args[3] != strings.TrimSpace(evil) {
		t.Fatalf("handle/text not passed verbatim: %q", osa.args[2:])
	}
	if strings.Contains(osa.args[1], "touch") {
		t.Fatal("untrusted text leaked into the script")
	}
	if s.Status(context.Background()).Automation != "granted" {
		t.Fatal("successful send should record automation as granted")
	}
}

func TestSendRefusesHandlesOutsideSelfAndAllowlist(t *testing.T) {
	f := &fakeRun{reply: map[string]func([]string) ([]byte, []byte, error){"sqlite3": selfReply("E:me@example.com")}}
	s := newSvc(t, "darwin", f)
	if err := s.Send(context.Background(), "+13375550100", "hello"); !errors.Is(err, ErrHandleNotAllowed) {
		t.Fatalf("want ErrHandleNotAllowed, got %v", err)
	}
	for _, c := range f.calls {
		if c.name == "osascript" {
			t.Fatal("osascript must not run for a disallowed handle")
		}
	}
	if _, err := s.SetAllowedHandles([]string{"+1 (337) 555-0100"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Send(context.Background(), "+13375550100", "hello"); err != nil {
		t.Fatalf("allowlisted handle should send: %v", err)
	}
	if _, err := s.SetAllowedHandles([]string{"not a handle"}); !errors.Is(err, ErrInvalidHandle) {
		t.Fatalf("want ErrInvalidHandle, got %v", err)
	}
}

func TestSendClassifiesAutomationDenied(t *testing.T) {
	f := &fakeRun{reply: map[string]func([]string) ([]byte, []byte, error){
		"sqlite3": selfReply("E:me@example.com"),
		"osascript": func([]string) ([]byte, []byte, error) {
			return nil, []byte("execution error: Not authorized to send Apple events to Messages. (-1743)"), errors.New("exit 1")
		},
	}}
	s := newSvc(t, "darwin", f)
	if err := s.Send(context.Background(), "", "hi"); !errors.Is(err, ErrAutomation) {
		t.Fatalf("want ErrAutomation, got %v", err)
	}
	st := s.Status(context.Background())
	if st.Automation != "denied" || st.CanSend {
		t.Fatalf("status should report send blocked: %+v", st)
	}
}

func TestSendValidatesText(t *testing.T) {
	s := newSvc(t, "darwin", &fakeRun{reply: map[string]func([]string) ([]byte, []byte, error){"sqlite3": selfReply("E:me@example.com")}})
	for _, bad := range []string{"", "   ", strings.Repeat("x", maxTextBytes+1), "a\x00b"} {
		if err := s.Send(context.Background(), "", bad); !errors.Is(err, ErrInvalidText) {
			t.Fatalf("text %q: want ErrInvalidText, got %v", bad, err)
		}
	}
}

func TestFullDiskAccessDeniedIsReportedNotFatal(t *testing.T) {
	f := &fakeRun{reply: map[string]func([]string) ([]byte, []byte, error){
		"sqlite3": func([]string) ([]byte, []byte, error) {
			return nil, []byte(`Error: unable to open database "chat.db": authorization denied`), errors.New("exit 1")
		},
	}}
	s := newSvc(t, "darwin", f)
	st := s.Status(context.Background())
	if st.FullDiskAccess != "denied" || st.CanReceive {
		t.Fatalf("expected FDA denied: %+v", st)
	}
	found := false
	for _, b := range st.Blockers {
		if b == "needs_full_disk_access" {
			found = true
		}
	}
	if !found {
		t.Fatalf("blocker missing: %+v", st.Blockers)
	}
	if _, _, err := s.Inbound(context.Background(), 0, 10); !errors.Is(err, ErrFullDiskAccess) {
		t.Fatalf("want ErrFullDiskAccess, got %v", err)
	}
	if got := s.CapabilityState(context.Background()); got != "needs_permission" {
		t.Fatalf("capability = %q", got)
	}
}

func TestNonDarwinIsUnavailable(t *testing.T) {
	s := newSvc(t, "linux", &fakeRun{})
	if got := s.CapabilityState(context.Background()); got != "unavailable" {
		t.Fatalf("capability = %q", got)
	}
	if err := s.Send(context.Background(), "", "hi"); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("want ErrUnsupported, got %v", err)
	}
}

func typedstream(text string) string {
	b := []byte("\x04\x0bstreamtyped\x81\xe8\x03\x84\x01@\x84\x84\x84\x12NSAttributedString\x00\x84\x84\x08NSObject\x00\x85\x92\x84\x84\x84\x08NSString\x01\x94\x84\x01+")
	if len(text) < 0x80 {
		b = append(b, byte(len(text)))
	} else {
		b = append(b, 0x81, byte(len(text)), byte(len(text)>>8))
	}
	b = append(b, []byte(text)...)
	b = append(b, 0x86, 0x84, 0x02, 'i', 'I', 0x01, 0x05, 0x92)
	return hex.EncodeToString(b)
}

func TestDecodeAttributedBody(t *testing.T) {
	short := "approve 1a2b3c4d"
	long := strings.Repeat("long ", 60)
	for _, want := range []string{short, long, "emoji 🦍 ok"} {
		if got := decodeAttributedBody(typedstream(want)); got != strings.TrimSpace(want) {
			t.Fatalf("decode(%q) = %q", want, got)
		}
	}
	for _, bad := range []string{"", "zz", hex.EncodeToString([]byte("no marker here"))} {
		if got := decodeAttributedBody(bad); got != "" {
			t.Fatalf("decode(%q) = %q, want empty", bad, got)
		}
	}
}

func sqlite(t *testing.T, db, sql string) {
	t.Helper()
	if out, err := exec.Command("sqlite3", db, sql).CombinedOutput(); err != nil {
		t.Fatalf("sqlite3: %v\n%s", err, out)
	}
}

// TestInboundAgainstRealSQLite runs the real sqlite3 CLI against a fixture that
// matches the chat.db columns the query touches.
func TestInboundAgainstRealSQLite(t *testing.T) {
	if _, err := exec.LookPath("sqlite3"); err != nil {
		t.Skip("sqlite3 not installed")
	}
	dir := t.TempDir()
	db := filepath.Join(dir, "chat.db")
	sqlite(t, db, `
CREATE TABLE handle(ROWID INTEGER PRIMARY KEY, id TEXT);
CREATE TABLE chat(ROWID INTEGER PRIMARY KEY, account_login TEXT);
CREATE TABLE message(ROWID INTEGER PRIMARY KEY, text TEXT, attributedBody BLOB, handle_id INTEGER, is_from_me INTEGER, service TEXT, date INTEGER);
INSERT INTO handle VALUES (1,'+1 (337) 555-0100'),(2,'Friend@Example.com');
INSERT INTO chat VALUES (1,'E:Me@Example.com'),(2,'E:Me@Example.com'),(3,'P:+13375550100');
INSERT INTO message VALUES
 (10,'approve 1a2b3c4d',NULL,1,0,'iMessage',770000000000000000),
 (11,'mine, outgoing',NULL,1,1,'iMessage',770000001000000000),
 (12,NULL,x'`+typedstream("no 1a2b3c4d")+`',2,0,'iMessage',770000002000000000),
 (13,NULL,NULL,2,0,'iMessage',770000003000000000);`)
	s, err := New(Config{GOOS: "darwin", ChatDB: db, StatePath: filepath.Join(dir, "imessage.json"), Run: execRunner})
	if err != nil {
		t.Fatal(err)
	}
	msgs, next, err := s.Inbound(context.Background(), 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 2 {
		t.Fatalf("want 2 text messages (outgoing and empty skipped), got %+v", msgs)
	}
	if msgs[0].RowID != 10 || msgs[0].Handle != "+13375550100" || msgs[0].Text != "approve 1a2b3c4d" {
		t.Fatalf("first message wrong: %+v", msgs[0])
	}
	if msgs[1].RowID != 12 || msgs[1].Handle != "friend@example.com" || msgs[1].Text != "no 1a2b3c4d" {
		t.Fatalf("attributedBody not decoded: %+v", msgs[1])
	}
	if next != 13 {
		t.Fatalf("next must pass rows without text; got %d", next)
	}
	if msgs[0].At <= coreDataEpoch {
		t.Fatalf("timestamp not converted: %d", msgs[0].At)
	}
	if err := s.Ack(next); err != nil {
		t.Fatal(err)
	}
	again, _, err := s.Inbound(context.Background(), s.loadState().Checkpoint, 50)
	if err != nil || len(again) != 0 {
		t.Fatalf("checkpoint did not suppress replay: %v %+v", err, again)
	}
	st := s.Status(context.Background())
	if st.SelfHandle != "me@example.com" || !st.CanReceive || st.FullDiskAccess != "granted" {
		t.Fatalf("status wrong: %+v", st)
	}
}

func TestHandlerRequiresAuthAndMapsErrors(t *testing.T) {
	f := &fakeRun{reply: map[string]func([]string) ([]byte, []byte, error){
		"sqlite3": selfReply("E:me@example.com"),
		"osascript": func([]string) ([]byte, []byte, error) {
			return nil, []byte("(-1743)"), errors.New("exit 1")
		},
	}}
	s := newSvc(t, "darwin", f)
	authed := func(r *http.Request) bool { return r.Header.Get("X-Agentsamd-Token") == "tok" }
	h := Handler(s, authed)

	do := func(method, path, body string, auth bool) (*httptest.ResponseRecorder, map[string]any) {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if auth {
			req.Header.Set("X-Agentsamd-Token", "tok")
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec, out
	}

	if rec, _ := do("GET", "/v1/imessage/status", "", false); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status = %d", rec.Code)
	}
	if rec, out := do("GET", "/v1/imessage/status", "", true); rec.Code != 200 || out["ok"] != true {
		t.Fatalf("status: %d %v", rec.Code, out)
	}
	if rec, out := do("POST", "/v1/imessage/send", `{"text":"hi"}`, true); rec.Code != http.StatusFailedDependency || out["error"] != "needs_automation_permission" {
		t.Fatalf("automation denial should be 424: %d %v", rec.Code, out)
	}
	if rec, out := do("POST", "/v1/imessage/send", `{"to":"+13375550100","text":"hi"}`, true); rec.Code != http.StatusForbidden || out["error"] != "handle_not_allowed" {
		t.Fatalf("disallowed handle should be 403: %d %v", rec.Code, out)
	}
	if rec, out := do("POST", "/v1/imessage/send", `{bad`, true); rec.Code != 400 || out["error"] != "invalid_json" {
		t.Fatalf("bad json: %d %v", rec.Code, out)
	}
	if rec, out := do("PUT", "/v1/imessage/config", `{"allowed_handles":["+13375550100"]}`, true); rec.Code != 200 || out["ok"] != true {
		t.Fatalf("config put: %d %v", rec.Code, out)
	}
	if rec, _ := do("GET", "/v1/imessage/nope", "", true); rec.Code != 404 {
		t.Fatalf("unknown route = %d", rec.Code)
	}
}
