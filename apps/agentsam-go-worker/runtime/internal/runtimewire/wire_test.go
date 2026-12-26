package runtimewire

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func testSession() Session {
	return Session{
		Authorize:  func() bool { return true },
		Initialize: func(context.Context) any { return map[string]any{"protocol": Protocol} },
		Invoke: func(_ context.Context, method string, params json.RawMessage) (any, *Fault) {
			if method == "echo" {
				return params, nil
			}
			return nil, fault(-32601, "Method not found.")
		},
	}
}
func parse(t *testing.T, b []byte) map[string]any {
	t.Helper()
	var v map[string]any
	if json.Unmarshal(b, &v) != nil {
		t.Fatalf("invalid response %s", b)
	}
	return v
}
func code(v map[string]any) int {
	e, _ := v["error"].(map[string]any)
	n, _ := e["code"].(float64)
	return int(n)
}
func TestStdioFramingAndInitialization(t *testing.T) {
	input := strings.Join([]string{`not-json`, `{"id":1,"method":"echo","params":{}}`, `{"id":2,"method":"initialize"}`, `{"id":3,"method":"echo","params":{"value":"x"}}`, `{"id":4,"method":"missing"}`, `{"method":"echo","params":{"never":"execute"}}`}, "\n") + "\n"
	var out bytes.Buffer
	testSession().Stdio(context.Background(), strings.NewReader(input), &out)
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 5 {
		t.Fatalf("expected 5 messages, got %d: %s", len(lines), out.String())
	}
	seen := map[float64]map[string]any{}
	for _, line := range lines {
		v := parse(t, []byte(line))
		if _, ok := v["jsonrpc"]; ok {
			t.Fatal("wire must omit jsonrpc")
		}
		if id, ok := v["id"].(float64); ok {
			seen[id] = v
		} else if code(v) != -32700 {
			t.Fatalf("invalid parse receipt: %v", v)
		}
	}
	if code(seen[1]) != -32000 || code(seen[4]) != -32601 {
		t.Fatalf("unexpected errors %v", seen)
	}
	if seen[3]["result"].(map[string]any)["value"] != "x" {
		t.Fatal("wrong response")
	}
}
func TestOverloadAndCancel(t *testing.T) {
	in := make(chan []byte, 64)
	out := make(chan []byte, 64)
	done := make(chan struct{})
	gate := make(chan struct{})
	var calls atomic.Int32
	session := testSession()
	session.Invoke = func(ctx context.Context, _ string, _ json.RawMessage) (any, *Fault) {
		calls.Add(1)
		select {
		case <-gate:
			return map[string]any{"ok": true}, nil
		case <-ctx.Done():
			return nil, fault(-32800, "cancelled")
		}
	}
	go func() {
		session.Serve(context.Background(), func() ([]byte, error) {
			b, ok := <-in
			if !ok {
				return nil, io.EOF
			}
			return b, nil
		}, func(b []byte) error { out <- b; return nil }, true)
		close(done)
	}()
	in <- []byte(`{"id":"init","method":"initialize"}`)
	<-out
	for i := 0; i < QueueDepth+Workers+8; i++ {
		in <- []byte(fmt.Sprintf(`{"id":%d,"method":"echo","params":{}}`, i))
	}
	// The barrier is handled by the reader, not by the blocked workers. It
	// proves all burst requests have been admitted/rejected before releasing them.
	in <- []byte(`{"id":"barrier","method":"initialized"}`)
	overloaded := 0
	deadline := time.After(2 * time.Second)
	for {
		select {
		case b := <-out:
			v := parse(t, b)
			if v["id"] == "barrier" {
				goto admitted
			}
			if code(v) == -32001 {
				overloaded++
			}
		case <-deadline:
			t.Fatal("missing admission barrier")
		}
	}
admitted:
	if overloaded < 8 {
		t.Fatalf("expected at least 8 overloaded requests, got %d", overloaded)
	}
	in <- []byte(`{"method":"runtime.cancel","params":{"id":0}}`)

	close(in)
	close(gate)
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("queue did not drain")
	}
	if calls.Load() > QueueDepth+Workers {
		t.Fatalf("overload executed rejected work: %d", calls.Load())
	}
}
func TestConnectionAuthenticationAndHealth(t *testing.T) {
	var authorized atomic.Bool
	authorized.Store(true)
	verify := func(v string) bool { return authorized.Load() && v == "test-token" }
	server := httptest.NewServer(WSHandler(context.Background(), verify, testSession()))
	defer server.Close()
	for _, path := range []string{"/readyz", "/healthz"} {
		res, e := http.Get(server.URL + path)
		if e != nil || res.StatusCode != 200 {
			t.Fatalf("health %s %v", path, e)
		}
		res.Body.Close()
		req, _ := http.NewRequest("GET", server.URL+path, nil)
		req.Header.Set("Origin", "https://untrusted.example")
		res, e = http.DefaultClient.Do(req)
		if e != nil || res.StatusCode != 403 {
			t.Fatalf("origin health %v", e)
		}
		res.Body.Close()
	}
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/rpc"
	_, res, e := websocket.DefaultDialer.Dial(wsURL, nil)
	if e == nil || res.StatusCode != 401 {
		t.Fatalf("unauthed ws: %v", e)
	}
	head := http.Header{"Authorization": []string{"Bearer test-token"}}
	blocked := head.Clone()
	blocked.Set("Origin", "https://untrusted.example")
	_, res, e = websocket.DefaultDialer.Dial(wsURL, blocked)
	if e == nil || res.StatusCode != 403 {
		t.Fatalf("origin ws: %v", e)
	}
	conn, _, e := websocket.DefaultDialer.Dial(wsURL, head)
	if e != nil {
		t.Fatal(e)
	}
	defer conn.Close()
	send := func(value string) map[string]any {
		t.Helper()
		if e := conn.WriteMessage(websocket.TextMessage, []byte(value)); e != nil {
			t.Fatal(e)
		}
		_, b, e := conn.ReadMessage()
		if e != nil {
			t.Fatal(e)
		}
		return parse(t, b)
	}
	if code(send(`{"id":1,"method":"echo","params":{"x":1}}`)) != -32000 {
		t.Fatal("missing handshake gate")
	}
	if send(`{"id":2,"method":"initialize"}`)["result"] == nil {
		t.Fatal("missing initialize result")
	}
	if send(`{"id":3,"method":"echo","params":{"x":1}}`)["result"] == nil {
		t.Fatal("missing echo")
	}
	authorized.Store(false)
	if code(send(`{"id":4,"method":"echo","params":{"x":1}}`)) != -32002 {
		t.Fatal("revoked connection still authenticates")
	}
}
func TestUnixSocketPermissionsAndWebSocketHandshake(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix socket")
	}
	dir, e := os.MkdirTemp("/tmp", "samrpc-")
	if e != nil {
		t.Fatal(e)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "rpc.sock")
	endpoint, e := ParseEndpoint("unix://"+path, "")
	if e != nil {
		t.Fatal(e)
	}
	ln, e := endpoint.Listen()
	if e != nil {
		t.Fatal(e)
	}
	defer ln.Close()
	st, e := os.Stat(path)
	if e != nil || st.Mode().Perm() != 0600 {
		t.Fatalf("socket permissions: %v", e)
	}
	server := &http.Server{Handler: WSHandler(context.Background(), func(v string) bool { return v == "token" }, testSession())}
	defer server.Close()
	go server.Serve(ln)
	dialer := websocket.Dialer{NetDialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", path)
	}}
	conn, _, e := dialer.Dial("ws://localhost/rpc", http.Header{"Authorization": []string{"Bearer token"}})
	if e != nil {
		t.Fatal(e)
	}
	defer conn.Close()
	conn.WriteMessage(websocket.TextMessage, []byte(`{"id":1,"method":"initialize"}`))
	_, b, e := conn.ReadMessage()
	if e != nil || parse(t, b)["result"] == nil {
		t.Fatalf("unix init %v", e)
	}
	if _, e := endpoint.Listen(); e == nil {
		t.Fatal("must not clobber existing socket")
	}
}
func TestListenerModesAndAuthVerifiers(t *testing.T) {
	for _, v := range []string{"stdio://", "off", "ws://127.0.0.1:0", "ws://[::1]:0", "unix://", "127.0.0.1:18765"} {
		if _, e := ParseEndpoint(v, "/tmp/test.sock"); e != nil {
			t.Fatalf("%s: %v", v, e)
		}
	}
	for _, v := range []string{"ws://0.0.0.0:18765", "ws://192.0.2.10:1", "ws://evil.example:1", "unix://relative", "wss://127.0.0.1:1"} {
		if _, e := ParseEndpoint(v, ""); e == nil {
			t.Fatalf("accepted insecure or invalid %s", v)
		}
	}
	token := strings.Repeat("a", 40)
	hash := sha256.Sum256([]byte(token))
	verify, e := (AuthConfig{Mode: "capability-token", TokenSHA256: hex.EncodeToString(hash[:])}).VerifyFunc()
	if e != nil || !verify(token) || verify(token+"x") {
		t.Fatal("hash verifier")
	}
	file := filepath.Join(t.TempDir(), "token")
	if e = os.WriteFile(file, []byte(token), 0600); e != nil {
		t.Fatal(e)
	}
	verify, e = (AuthConfig{Mode: "capability-token", TokenFile: file}).VerifyFunc()
	if e != nil || !verify(token) {
		t.Fatal("file verifier")
	}
	_ = os.WriteFile(file, []byte(strings.Repeat("b", 40)), 0600)
	if verify(token) || !verify(strings.Repeat("b", 40)) {
		t.Fatal("rotation not observed")
	}
	key := bytes.Repeat([]byte{0x2a}, 32)
	_ = os.WriteFile(file, key, 0600)
	now := time.Unix(1700000000, 0)
	verify, e = (AuthConfig{Mode: "signed-bearer-token", SharedSecretFile: file, Issuer: "issuer", Audience: "machine", ClockSkewSeconds: 0, Now: func() time.Time { return now }}).VerifyFunc()
	if e != nil {
		t.Fatal(e)
	}
	sign := func(iss, aud string, exp int64) string {
		header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
		payload, _ := json.Marshal(map[string]any{"iss": iss, "aud": aud, "exp": exp})
		text := header + "." + base64.RawURLEncoding.EncodeToString(payload)
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(text))
		return text + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	}
	if !verify(sign("issuer", "machine", now.Unix()+60)) || verify(sign("wrong", "machine", now.Unix()+60)) || verify(sign("issuer", "other", now.Unix()+60)) || verify(sign("issuer", "machine", now.Unix()-1)) {
		t.Fatal("signed claim verification")
	}
}

func TestCancellationAndEvents(t *testing.T) {
	in := make(chan []byte, 8)
	out := make(chan []byte, 8)
	done := make(chan struct{})
	session := testSession()
	session.Invoke = func(ctx context.Context, _ string, _ json.RawMessage) (any, *Fault) {
		<-ctx.Done()
		return nil, fault(-32800, "cancelled")
	}
	go func() {
		session.Serve(context.Background(), func() ([]byte, error) {
			b, ok := <-in
			if !ok {
				return nil, io.EOF
			}
			return b, nil
		}, func(b []byte) error { out <- b; return nil }, true)
		close(done)
	}()
	defer func() {
		close(in)
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Error("session did not drain")
		}
	}()
	next := func() map[string]any {
		t.Helper()
		select {
		case b := <-out:
			return parse(t, b)
		case <-time.After(2 * time.Second):
			t.Fatal("missing RPC receipt")
			return nil
		}
	}
	in <- []byte(`{"id":"init","method":"initialize","params":{"events":true}}`)
	if next()["result"] == nil {
		t.Fatal("initialization failed")
	}
	in <- []byte(`{"id":"work","method":"echo","params":{}}`)
	start := next()
	if start["method"] != "runtime.event" || start["params"].(map[string]any)["phase"] != "started" {
		t.Fatalf("expected started event: %v", start)
	}
	in <- []byte(`{"id":"cancel","method":"runtime.cancel","params":{"id":"work"}}`)
	seen := map[string]bool{}
	for i := 0; i < 3; i++ {
		v := next()
		switch {
		case v["id"] == "cancel":
			seen["cancel"] = v["result"].(map[string]any)["cancelled"] == true
		case v["id"] == "work":
			seen["work"] = code(v) == -32800
		case v["method"] == "runtime.event":
			p := v["params"].(map[string]any)
			seen["event"] = p["id"] == "work" && p["phase"] == "completed" && p["ok"] == false
		}
	}
	if !seen["cancel"] || !seen["work"] || !seen["event"] {
		t.Fatalf("wrong cancellation receipts: %v", seen)
	}
}
