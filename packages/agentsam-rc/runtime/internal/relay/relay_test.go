package relay

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/backoff"
)

const (
	localToken = "local-secret"
	connToken  = "conn-secret"
)

// fakeLocal stands in for agentsamd's own loopback listener.
type fakeLocal struct {
	srv           *httptest.Server
	pairHits      atomic.Int32
	lastToken     atomic.Value // string seen on /v1/exec
	ptyToken      atomic.Value // string seen on /v1/pty
	expectedToken atomic.Value // current local daemon token
}

func newFakeLocal(t *testing.T) *fakeLocal {
	f := &fakeLocal{}
	f.expectedToken.Store(localToken)
	up := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/exec", func(w http.ResponseWriter, r *http.Request) {
		f.lastToken.Store(r.Header.Get("X-Agentsamd-Token"))
		if r.Header.Get("X-Agentsamd-Token") != f.expectedToken.Load().(string) {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		b, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"echo":` + string(b) + `}`))
	})
	mux.HandleFunc("/v1/pair/request", func(w http.ResponseWriter, r *http.Request) { f.pairHits.Add(1) })
	mux.HandleFunc("/v1/pty", func(w http.ResponseWriter, r *http.Request) {
		f.ptyToken.Store(r.URL.Query().Get("token"))
		if r.URL.Query().Get("token") != f.expectedToken.Load().(string) {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		c, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer c.Close()
		for {
			mt, d, err := c.ReadMessage()
			if err != nil {
				return
			}
			_ = c.WriteMessage(mt, append([]byte("pty:"), d...))
		}
	})
	f.srv = httptest.NewServer(mux)
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeLocal) addr() string { return strings.TrimPrefix(f.srv.URL, "http://") }

// fakeRelay is the control-plane side of the socket.
type fakeRelay struct {
	srv     *httptest.Server
	dials   atomic.Int32
	pings   atomic.Int32
	reject  atomic.Bool
	conns   chan *relayConn
	authHdr atomic.Value
}

type relayConn struct {
	c      *websocket.Conn
	frames chan Frame
	wmu    sync.Mutex
}

func (rc *relayConn) send(t *testing.T, f Frame) {
	t.Helper()
	rc.wmu.Lock()
	defer rc.wmu.Unlock()
	if err := rc.c.WriteJSON(f); err != nil {
		t.Fatalf("relay send: %v", err)
	}
}

func (rc *relayConn) recv(t *testing.T) Frame {
	t.Helper()
	select {
	case f := <-rc.frames:
		return f
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for frame from daemon")
		return Frame{}
	}
}

func newFakeRelay(t *testing.T) *fakeRelay {
	r := &fakeRelay{conns: make(chan *relayConn, 8)}
	up := websocket.Upgrader{}
	r.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		r.dials.Add(1)
		r.authHdr.Store(req.Header.Get("Authorization"))
		if r.reject.Load() || req.Header.Get("Authorization") != "Bearer "+connToken {
			http.Error(w, "nope", http.StatusUnauthorized)
			return
		}
		c, err := up.Upgrade(w, req, nil)
		if err != nil {
			return
		}
		c.SetPingHandler(func(m string) error {
			r.pings.Add(1)
			return c.WriteControl(websocket.PongMessage, []byte(m), time.Now().Add(time.Second))
		})
		rc := &relayConn{c: c, frames: make(chan Frame, 64)}
		r.conns <- rc
		go func() {
			defer close(rc.frames)
			for {
				var f Frame
				if err := c.ReadJSON(&f); err != nil {
					return
				}
				rc.frames <- f
			}
		}()
	}))
	t.Cleanup(r.srv.Close)
	return r
}

func (r *fakeRelay) wsURL() string { return "ws" + strings.TrimPrefix(r.srv.URL, "http") }

func (r *fakeRelay) accept(t *testing.T) *relayConn {
	t.Helper()
	select {
	case rc := <-r.conns:
		return rc
	case <-time.After(5 * time.Second):
		t.Fatal("daemon never connected to relay")
		return nil
	}
}

func startClient(t *testing.T, r *fakeRelay, l *fakeLocal, mut func(*Config)) (*Client, context.CancelFunc, chan error) {
	t.Helper()
	cfg := Config{
		URL:          r.wsURL(),
		Token:        func() (string, error) { return connToken, nil },
		LocalAddr:    l.addr(),
		LocalToken:   localToken,
		Backoff:      backoff.Policy{Min: 10 * time.Millisecond, Max: 40 * time.Millisecond, StableAfter: time.Hour},
		PingInterval: time.Hour, // tests that need heartbeats override
	}
	if mut != nil {
		mut(&cfg)
	}
	c, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- c.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return c, cancel, done
}

func TestRelaysExecWithLocalTokenAttachedLocally(t *testing.T) {
	l, r := newFakeLocal(t), newFakeRelay(t)
	startClient(t, r, l, nil)
	rc := r.accept(t)
	if got := r.authHdr.Load(); got != "Bearer "+connToken {
		t.Fatalf("relay saw auth %v", got)
	}
	rc.send(t, Frame{ID: "1", Type: "http", Method: "POST", Path: "/v1/exec",
		Header: map[string]string{"content-type": "application/json", "X-Agentsamd-Token": "relay-forged"},
		Body:   []byte(`{"command":"hostname"}`)})
	f := rc.recv(t)
	if f.Type != "http.response" || f.ID != "1" || f.Status != 200 {
		t.Fatalf("unexpected response %+v", f)
	}
	var out struct {
		OK   bool           `json:"ok"`
		Echo map[string]any `json:"echo"`
	}
	if err := json.Unmarshal(f.Body, &out); err != nil || !out.OK || out.Echo["command"] != "hostname" {
		t.Fatalf("bad body %s (%v)", f.Body, err)
	}
	if got := l.lastToken.Load(); got != localToken {
		t.Fatalf("local daemon saw token %v; relay-supplied token must be ignored", got)
	}
}

func TestPairingIsNeverRelayable(t *testing.T) {
	l, r := newFakeLocal(t), newFakeRelay(t)
	startClient(t, r, l, nil)
	rc := r.accept(t)
	for i, p := range []string{"/v1/pair/request", "/v1/pair", "/v1/exec/../pair/request", "/v1/./pair/request?x=1", "//v1/pair/request"} {
		rc.send(t, Frame{ID: string(rune('a' + i)), Type: "http", Method: "POST", Path: p})
		f := rc.recv(t)
		if f.Status == 200 {
			t.Fatalf("%s must not be relayed, got %+v", p, f)
		}
	}
	if n := l.pairHits.Load(); n != 0 {
		t.Fatalf("pairing endpoint reached %d times through relay", n)
	}
}

func TestRejectsAbsoluteURLsAndBadPaths(t *testing.T) {
	l, r := newFakeLocal(t), newFakeRelay(t)
	startClient(t, r, l, nil)
	rc := r.accept(t)
	for _, p := range []string{"http://evil.example/v1/exec", "v1/exec", ""} {
		rc.send(t, Frame{ID: "x", Type: "http", Path: p})
		if f := rc.recv(t); f.Status != http.StatusForbidden || f.Error != "invalid_path" {
			t.Fatalf("path %q: got %+v", p, f)
		}
	}
}

func TestLocalTokenSourceReloadsAfterInPlacePairingRotation(t *testing.T) {
	l, r := newFakeLocal(t), newFakeRelay(t)
	currentToken := localToken
	client, err := New(Config{
		URL: strings.Replace(r.srv.URL, "http://", "ws://", 1), Token: func() (string, error) { return connToken, nil }, LocalAddr: l.addr(),
		LocalTokenSource: func() string { return currentToken },
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = client.Run(ctx) }()
	rc := r.accept(t)

	rc.send(t, Frame{ID: "before-rotation", Type: "http", Method: http.MethodPost, Path: "/v1/exec", Body: []byte(`{"command":"pwd"}`)})
	if got := rc.recv(t); got.Status != http.StatusOK {
		t.Fatalf("initial local token rejected: %+v", got)
	}

	currentToken = "rotated-local-token"
	l.expectedToken.Store(currentToken)
	rc.send(t, Frame{ID: "after-rotation", Type: "http", Method: http.MethodPost, Path: "/v1/exec", Body: []byte(`{"command":"pwd"}`)})
	if got := rc.recv(t); got.Status != http.StatusOK {
		t.Fatalf("rotated local token was not reloaded: %+v", got)
	}
	if got := l.lastToken.Load().(string); got != currentToken {
		t.Fatalf("local request token = %q, want freshly rotated token", got)
	}
}

func TestStreamsPTYAndOverwritesRelaySuppliedToken(t *testing.T) {
	l, r := newFakeLocal(t), newFakeRelay(t)
	startClient(t, r, l, nil)
	rc := r.accept(t)
	rc.send(t, Frame{ID: "s1", Type: "stream.open", Path: "/v1/pty?cwd=/tmp&token=evil"})
	rc.send(t, Frame{ID: "s1", Type: "stream.data", Body: []byte("ls\n"), Binary: true})
	f := rc.recv(t)
	if f.Type != "stream.data" || string(f.Body) != "pty:ls\n" || !f.Binary {
		t.Fatalf("bad stream frame %+v", f)
	}
	if got := l.ptyToken.Load(); got != localToken {
		t.Fatalf("pty saw token %v, want local token", got)
	}
	rc.send(t, Frame{ID: "s1", Type: "stream.close"})
	if f := rc.recv(t); f.Type != "stream.close" || f.ID != "s1" {
		t.Fatalf("expected stream.close, got %+v", f)
	}
}

func TestReconnectsAfterDroppedSocket(t *testing.T) {
	l, r := newFakeLocal(t), newFakeRelay(t)
	c, _, _ := startClient(t, r, l, nil)
	first := r.accept(t)
	_ = first.c.Close() // relay drops us
	second := r.accept(t)
	second.send(t, Frame{ID: "after", Type: "http", Method: "POST", Path: "/v1/exec", Body: []byte(`{"command":"x"}`)})
	if f := second.recv(t); f.Status != 200 {
		t.Fatalf("relay unusable after reconnect: %+v", f)
	}
	if got := c.Status().Connects; got < 2 {
		t.Fatalf("connects=%d, want >=2", got)
	}
}

func TestAuthRejectionIsTerminalAndNotHammered(t *testing.T) {
	l, r := newFakeLocal(t), newFakeRelay(t)
	r.reject.Store(true)
	c, _, done := startClient(t, r, l, nil)
	select {
	case err := <-done:
		if err == nil || !strings.Contains(err.Error(), "rejected credential") {
			t.Fatalf("expected credential rejection, got %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("client kept retrying after auth rejection")
	}
	time.Sleep(150 * time.Millisecond)
	if n := r.dials.Load(); n != 1 {
		t.Fatalf("dialed %d times after 401; want exactly 1", n)
	}
	if c.Status().State != StateAuthFailed {
		t.Fatalf("state=%s", c.Status().State)
	}
}

func TestHeartbeatPings(t *testing.T) {
	l, r := newFakeLocal(t), newFakeRelay(t)
	startClient(t, r, l, func(c *Config) { c.PingInterval = 30 * time.Millisecond })
	r.accept(t)
	deadline := time.Now().Add(3 * time.Second)
	for r.pings.Load() < 3 {
		if time.Now().After(deadline) {
			t.Fatalf("only %d pings", r.pings.Load())
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestDetectsDeadPeerViaMissingPong(t *testing.T) {
	l := newFakeLocal(t)
	dials := atomic.Int32{}
	// A relay that accepts, then goes silent: it never reads, so it never pongs.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		dials.Add(1)
		c, err := (&websocket.Upgrader{}).Upgrade(w, req, nil)
		if err != nil {
			return
		}
		time.Sleep(2 * time.Second)
		_ = c.Close()
	}))
	defer srv.Close()
	c, err := New(Config{
		URL: "ws" + strings.TrimPrefix(srv.URL, "http"), Token: func() (string, error) { return connToken, nil },
		LocalAddr: l.addr(), LocalToken: localToken,
		Backoff:      backoff.Policy{Min: 10 * time.Millisecond, Max: 20 * time.Millisecond, StableAfter: time.Hour},
		PingInterval: 40 * time.Millisecond, PongWait: 120 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = c.Run(ctx) }()
	deadline := time.Now().Add(3 * time.Second)
	for dials.Load() < 2 {
		if time.Now().After(deadline) {
			t.Fatal("half-open socket was never detected and replaced")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestNewValidation(t *testing.T) {
	tok := func() (string, error) { return "x", nil }
	base := Config{URL: "wss://relay.example/ws", Token: tok, LocalAddr: "127.0.0.1:1", LocalToken: "t"}
	if _, err := New(base); err != nil {
		t.Fatalf("valid config rejected: %v", err)
	}
	dynamic := base
	dynamic.LocalToken = ""
	dynamic.LocalTokenSource = func() string { return "dynamic" }
	if _, err := New(dynamic); err != nil {
		t.Fatalf("dynamic local token source rejected: %v", err)
	}
	for name, mut := range map[string]func(*Config){
		"plain-ws-remote": func(c *Config) { c.URL = "ws://relay.example/ws" },
		"http-scheme":     func(c *Config) { c.URL = "https://relay.example" },
		"no-token":        func(c *Config) { c.Token = nil },
		"no-local-token":  func(c *Config) { c.LocalToken = "" },
		"garbage-url":     func(c *Config) { c.URL = "::" },
	} {
		c := base
		mut(&c)
		if _, err := New(c); err == nil {
			t.Errorf("%s: expected error", name)
		}
	}
}
