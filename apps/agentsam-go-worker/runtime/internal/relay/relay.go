// Package relay lets agentsamd be reached when it cannot accept inbound
// connections (NAT, laptop on hotel Wi-Fi, no open port). agentsamd dials OUT
// to a relay endpoint (transport `direct_wss`), authenticates with its
// connection credential, and then serves relayed requests by proxying them to
// its own loopback listener — so every relayed call goes through the exact
// same handlers (exec, pty, fs, ...) as a local one.
//
// Reliability: jittered exponential reconnect (shared internal/backoff),
// ping/pong liveness so a half-open socket is detected and replaced, and a
// terminal `auth_failed` state (no hammering) when the relay rejects the
// credential. In-flight work is cancelled when a session ends; the relay
// re-issues on the next session.
//
// Safety: pairing (/v1/pair/*) is never relayable — approving a new client
// must happen physically on this computer. The relay never sees the local
// pairing token; it is attached here, after the relay has authenticated.
package relay

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/backoff"
)

// Frame is the relay wire unit (JSON text frames over the relay socket).
//
//	relay -> daemon: http | stream.open | stream.data | stream.close
//	daemon -> relay: http.response | stream.data | stream.close | error
type Frame struct {
	ID     string            `json:"id"`
	Type   string            `json:"type"`
	Method string            `json:"method,omitempty"`
	Path   string            `json:"path,omitempty"` // path + query
	Header map[string]string `json:"header,omitempty"`
	Status int               `json:"status,omitempty"`
	Body   []byte            `json:"body,omitempty"` // base64 on the wire
	Binary bool              `json:"binary,omitempty"`
	Error  string            `json:"error,omitempty"`
}

// State is the client lifecycle state.
type State string

const (
	StateConnecting State = "connecting"
	StateUp         State = "up"
	StateBackoff    State = "backoff"
	StateAuthFailed State = "auth_failed"
	StateStopped    State = "stopped"
)

// Config wires a relay client to a local agentsamd.
type Config struct {
	URL              string                 // wss://… (ws:// only for loopback)
	Token            func() (string, error) // connection credential, re-read on every dial
	LocalAddr        string                 // agentsamd listen address, e.g. 127.0.0.1:18765
	LocalToken       string                 // agentsamd pairing token (never leaves this process)
	LocalTokenSource func() string          // dynamic token source for in-place pairing/rotation
	Deny             []string               // path prefixes never relayed; default {"/v1/pair"}

	Backoff       backoff.Policy
	PingInterval  time.Duration // default 20s
	PongWait      time.Duration // default 3*PingInterval
	MaxInflight   int           // concurrent http frames, default 32
	MaxStreams    int           // concurrent streams, default 8
	MaxResponse   int64         // bytes, default 8 MiB
	HTTPTimeout   time.Duration // per relayed http call, default 121 min (exec max is 120)
	DialTimeout   time.Duration // default 15s
	HTTPClient    *http.Client  // test seam
	StreamDialer  *websocket.Dialer
	OnStateChange func(Status)
}

// Status is a point-in-time snapshot.
type Status struct {
	State     State     `json:"state"`
	Connects  int       `json:"connects"`
	LastError string    `json:"last_error,omitempty"`
	Since     time.Time `json:"since"`
}

type fatalError struct{ err error }

func (e *fatalError) Error() string { return e.err.Error() }
func (e *fatalError) Unwrap() error { return e.err }

// Client maintains the outbound relay session.
type Client struct {
	cfg Config
	mu  sync.Mutex
	st  Status
}

// New validates cfg and fills defaults.
func New(cfg Config) (*Client, error) {
	u, err := url.Parse(cfg.URL)
	if err != nil || u.Host == "" {
		return nil, fmt.Errorf("relay: invalid url %q", cfg.URL)
	}
	switch u.Scheme {
	case "wss":
	case "ws":
		if h := u.Hostname(); h != "127.0.0.1" && h != "localhost" && h != "::1" {
			return nil, errors.New("relay: plain ws:// is only allowed for loopback; use wss://")
		}
	default:
		return nil, fmt.Errorf("relay: unsupported scheme %q", u.Scheme)
	}
	if cfg.Token == nil {
		return nil, errors.New("relay: token source is required")
	}
	if cfg.LocalAddr == "" || (cfg.LocalToken == "" && cfg.LocalTokenSource == nil) {
		return nil, errors.New("relay: local address and token source are required")
	}
	if cfg.Deny == nil {
		cfg.Deny = []string{"/v1/pair"}
	}
	cfg.Backoff = cfg.Backoff.Default()
	if cfg.PingInterval <= 0 {
		cfg.PingInterval = 20 * time.Second
	}
	if cfg.PongWait <= 0 {
		cfg.PongWait = 3 * cfg.PingInterval
	}
	if cfg.MaxInflight <= 0 {
		cfg.MaxInflight = 32
	}
	if cfg.MaxStreams <= 0 {
		cfg.MaxStreams = 8
	}
	if cfg.MaxResponse <= 0 {
		cfg.MaxResponse = 8 << 20
	}
	if cfg.HTTPTimeout <= 0 {
		cfg.HTTPTimeout = 121 * time.Minute
	}
	if cfg.DialTimeout <= 0 {
		cfg.DialTimeout = 15 * time.Second
	}
	if cfg.HTTPClient == nil {
		cfg.HTTPClient = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	if cfg.StreamDialer == nil {
		cfg.StreamDialer = &websocket.Dialer{HandshakeTimeout: 5 * time.Second}
	}
	c := &Client{cfg: cfg}
	c.st = Status{State: StateConnecting, Since: time.Now()}
	return c, nil
}

// Status returns the current snapshot.
func (c *Client) Status() Status {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.st
}

func (c *Client) localToken() string {
	if c.cfg.LocalTokenSource != nil {
		return strings.TrimSpace(c.cfg.LocalTokenSource())
	}
	return strings.TrimSpace(c.cfg.LocalToken)
}

func (c *Client) set(state State, err error) {
	c.mu.Lock()
	c.st.State = state
	c.st.Since = time.Now()
	if err != nil {
		c.st.LastError = err.Error()
	}
	if state == StateUp {
		c.st.Connects++
		c.st.LastError = "" // a healthy link must not look unhealthy
	}
	snap := c.st
	c.mu.Unlock()
	if c.cfg.OnStateChange != nil {
		c.cfg.OnStateChange(snap)
	}
}

// Run blocks until ctx ends or the relay rejects the credential.
func (c *Client) Run(ctx context.Context) error {
	attempt := 0
	for ctx.Err() == nil {
		c.set(StateConnecting, nil)
		upFor, err := c.session(ctx)
		var fatal *fatalError
		if errors.As(err, &fatal) {
			c.set(StateAuthFailed, err)
			return err
		}
		if ctx.Err() != nil {
			break
		}
		if upFor >= c.cfg.Backoff.StableAfter {
			attempt = 0
		}
		delay := c.cfg.Backoff.Delay(attempt)
		attempt++
		c.set(StateBackoff, err)
		if !backoff.Sleep(ctx, delay) {
			break
		}
	}
	c.set(StateStopped, nil)
	return ctx.Err()
}

// session runs one relay connection and returns how long it was up.
func (c *Client) session(ctx context.Context) (time.Duration, error) {
	tok, err := c.cfg.Token()
	if err != nil || strings.TrimSpace(tok) == "" {
		return 0, &fatalError{fmt.Errorf("relay credential unavailable: %v", err)}
	}
	dctx, dcancel := context.WithTimeout(ctx, c.cfg.DialTimeout)
	defer dcancel()
	hdr := http.Header{"Authorization": []string{"Bearer " + strings.TrimSpace(tok)}}
	conn, resp, err := (&websocket.Dialer{HandshakeTimeout: c.cfg.DialTimeout}).DialContext(dctx, c.cfg.URL, hdr)
	if err != nil {
		if resp != nil && (resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden) {
			return 0, &fatalError{fmt.Errorf("relay rejected credential (%d)", resp.StatusCode)}
		}
		return 0, fmt.Errorf("relay dial: %w", err)
	}

	sctx, cancel := context.WithCancel(ctx)
	s := &session{c: c, conn: conn, ctx: sctx, streams: map[string]*stream{},
		inflight: make(chan struct{}, c.cfg.MaxInflight)}
	var wg sync.WaitGroup
	defer func() {
		cancel()
		_ = conn.Close()
		wg.Wait()
		s.closeStreams()
	}()

	_ = conn.SetReadDeadline(time.Now().Add(c.cfg.PongWait))
	conn.SetPongHandler(func(string) error { return conn.SetReadDeadline(time.Now().Add(c.cfg.PongWait)) })
	conn.SetPingHandler(func(m string) error {
		_ = conn.SetReadDeadline(time.Now().Add(c.cfg.PongWait))
		return conn.WriteControl(websocket.PongMessage, []byte(m), time.Now().Add(5*time.Second))
	})
	conn.SetReadLimit(4 << 20)

	wg.Add(1)
	go func() {
		defer wg.Done()
		t := time.NewTicker(c.cfg.PingInterval)
		defer t.Stop()
		for {
			select {
			case <-sctx.Done():
				_ = conn.Close() // unblocks the read loop on shutdown
				return
			case <-t.C:
				if err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)); err != nil {
					_ = conn.Close() // unblocks the read loop
					return
				}
			}
		}
	}()

	c.set(StateUp, nil)
	upSince := time.Now()
	for {
		var f Frame
		if err := conn.ReadJSON(&f); err != nil {
			if sctx.Err() != nil {
				return time.Since(upSince), sctx.Err()
			}
			return time.Since(upSince), fmt.Errorf("relay read: %w", err)
		}
		_ = conn.SetReadDeadline(time.Now().Add(c.cfg.PongWait))
		switch f.Type {
		case "http":
			select {
			case s.inflight <- struct{}{}:
				wg.Add(1)
				go func(f Frame) {
					defer wg.Done()
					defer func() { <-s.inflight }()
					s.serveHTTP(f)
				}(f)
			default:
				s.send(Frame{ID: f.ID, Type: "http.response", Status: http.StatusTooManyRequests, Error: "too_many_inflight"})
			}
		case "stream.open":
			s.openStream(&wg, f)
		case "stream.data":
			s.streamData(f)
		case "stream.close":
			s.closeStream(f.ID)
		default:
			s.send(Frame{ID: f.ID, Type: "error", Error: "unknown_frame_type"})
		}
	}
}

type session struct {
	c        *Client
	conn     *websocket.Conn
	ctx      context.Context
	wmu      sync.Mutex
	inflight chan struct{}

	smu     sync.Mutex
	streams map[string]*stream
}

type stream struct {
	local  *websocket.Conn
	wmu    sync.Mutex
	cancel context.CancelFunc
}

func (s *session) send(f Frame) {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_ = s.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	if err := s.conn.WriteJSON(f); err != nil {
		_ = s.conn.Close()
	}
}

// target validates a relayed path and returns the cleaned local URL.
func (s *session) target(rawPath string) (*url.URL, error) {
	u, err := url.Parse(rawPath)
	if err != nil || u.Scheme != "" || u.Host != "" || !strings.HasPrefix(u.Path, "/") {
		return nil, errors.New("invalid_path")
	}
	clean := path.Clean(u.Path)
	for _, d := range s.c.cfg.Deny {
		if clean == d || strings.HasPrefix(clean, strings.TrimSuffix(d, "/")+"/") {
			return nil, errors.New("path_not_relayable")
		}
	}
	// What we checked is exactly what we send.
	return &url.URL{Scheme: "http", Host: s.c.cfg.LocalAddr, Path: clean, RawQuery: u.RawQuery}, nil
}

func (s *session) serveHTTP(f Frame) {
	reply := func(status int, body []byte, ct, errCode string) {
		r := Frame{ID: f.ID, Type: "http.response", Status: status, Body: body, Error: errCode}
		if ct != "" {
			r.Header = map[string]string{"content-type": ct}
		}
		s.send(r)
	}
	u, err := s.target(f.Path)
	if err != nil {
		reply(http.StatusForbidden, nil, "", err.Error())
		return
	}
	method := strings.ToUpper(f.Method)
	if method == "" {
		method = http.MethodGet
	}
	ctx, cancel := context.WithTimeout(s.ctx, s.c.cfg.HTTPTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, u.String(), bytes.NewReader(f.Body))
	if err != nil {
		reply(http.StatusBadRequest, nil, "", "invalid_request")
		return
	}
	for k, v := range f.Header {
		switch strings.ToLower(k) {
		case "content-type", "accept":
			req.Header.Set(k, v)
		}
	}
	localToken := s.c.localToken()
	if localToken == "" {
		reply(http.StatusUnauthorized, nil, "", "local_auth_unavailable")
		return
	}
	req.Header.Set("X-Agentsamd-Token", localToken)
	resp, err := s.c.cfg.HTTPClient.Do(req)
	if err != nil {
		reply(http.StatusBadGateway, nil, "", "local_unreachable")
		return
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, s.c.cfg.MaxResponse+1))
	if err != nil {
		reply(http.StatusBadGateway, nil, "", "local_read_failed")
		return
	}
	if int64(len(body)) > s.c.cfg.MaxResponse {
		reply(http.StatusBadGateway, nil, "", "response_too_large")
		return
	}
	reply(resp.StatusCode, body, resp.Header.Get("Content-Type"), "")
}

func (s *session) openStream(wg *sync.WaitGroup, f Frame) {
	fail := func(code string) { s.send(Frame{ID: f.ID, Type: "stream.close", Error: code}) }
	u, err := s.target(f.Path)
	if err != nil {
		fail(err.Error())
		return
	}
	s.smu.Lock()
	if _, dup := s.streams[f.ID]; dup || len(s.streams) >= s.c.cfg.MaxStreams {
		s.smu.Unlock()
		fail("stream_limit")
		return
	}
	s.smu.Unlock()

	localToken := s.c.localToken()
	if localToken == "" {
		fail("local_auth_unavailable")
		return
	}
	q := u.Query()
	q.Set("token", localToken) // relay-supplied token is always overwritten
	u.RawQuery = q.Encode()
	u.Scheme = "ws"
	local, _, err := s.c.cfg.StreamDialer.DialContext(s.ctx, u.String(), nil)
	if err != nil {
		fail("local_unreachable")
		return
	}
	sctx, cancel := context.WithCancel(s.ctx)
	st := &stream{local: local, cancel: cancel}
	s.smu.Lock()
	s.streams[f.ID] = st
	s.smu.Unlock()

	wg.Add(1)
	go func() {
		defer wg.Done()
		defer s.closeStream(f.ID)
		go func() { <-sctx.Done(); _ = local.Close() }()
		for {
			mt, data, err := local.ReadMessage()
			if err != nil {
				return
			}
			s.send(Frame{ID: f.ID, Type: "stream.data", Body: data, Binary: mt == websocket.BinaryMessage})
		}
	}()
}

func (s *session) streamData(f Frame) {
	s.smu.Lock()
	st := s.streams[f.ID]
	s.smu.Unlock()
	if st == nil {
		s.send(Frame{ID: f.ID, Type: "stream.close", Error: "unknown_stream"})
		return
	}
	mt := websocket.TextMessage
	if f.Binary {
		mt = websocket.BinaryMessage
	}
	st.wmu.Lock()
	defer st.wmu.Unlock()
	_ = st.local.SetWriteDeadline(time.Now().Add(10 * time.Second))
	if err := st.local.WriteMessage(mt, f.Body); err != nil {
		st.cancel()
	}
}

func (s *session) closeStream(id string) {
	s.smu.Lock()
	st := s.streams[id]
	delete(s.streams, id)
	s.smu.Unlock()
	if st != nil {
		st.cancel()
		_ = st.local.Close()
		s.send(Frame{ID: id, Type: "stream.close"})
	}
}

func (s *session) closeStreams() {
	s.smu.Lock()
	ids := make([]string, 0, len(s.streams))
	for id := range s.streams {
		ids = append(ids, id)
	}
	s.smu.Unlock()
	for _, id := range ids {
		s.smu.Lock()
		st := s.streams[id]
		delete(s.streams, id)
		s.smu.Unlock()
		if st != nil {
			st.cancel()
			_ = st.local.Close()
		}
	}
}

// ReadTokenFile returns a Token source that re-reads path on every dial, so a
// rotated credential is picked up without restarting the daemon.
func ReadTokenFile(path string) func() (string, error) {
	return func() (string, error) {
		b, err := os.ReadFile(path)
		return strings.TrimSpace(string(b)), err
	}
}
