package runtimewire

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

type Endpoint struct{ Mode, Address string }

// Plain host:port preserves the existing HTTP daemon contract. RPC URI modes
// are explicit; a plain ws:// endpoint never binds a non-loopback interface.
func ParseEndpoint(value, defaultSocket string) (Endpoint, error) {
	switch value {
	case "off":
		return Endpoint{Mode: "off"}, nil
	case "stdio://":
		return Endpoint{Mode: "stdio"}, nil
	case "unix://":
		return Endpoint{Mode: "unix", Address: defaultSocket}, nil
	}
	if !strings.Contains(value, "://") {
		if _, _, e := net.SplitHostPort(value); e != nil {
			return Endpoint{}, e
		}
		return Endpoint{Mode: "http", Address: value}, nil
	}
	u, e := url.Parse(value)
	if e != nil {
		return Endpoint{}, e
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return Endpoint{}, errors.New("invalid listener URI")
	}
	switch u.Scheme {
	case "unix":
		if u.Host != "" || !filepath.IsAbs(u.Path) {
			return Endpoint{}, errors.New("Unix socket requires an absolute path")
		}
		return Endpoint{Mode: "unix", Address: u.Path}, nil
	case "ws":
		if u.Path != "" && u.Path != "/" {
			return Endpoint{}, errors.New("WebSocket listener must not include a path")
		}
		host, port, e := net.SplitHostPort(u.Host)
		if e != nil || port == "" {
			return Endpoint{}, errors.New("WebSocket listener requires host and port")
		}
		// Constrain the actual bind address, including localhost DNS bypass.
		if host == "localhost" {
			host = "127.0.0.1"
		}
		ip := net.ParseIP(host)
		if ip == nil || !ip.IsLoopback() {
			return Endpoint{}, errors.New("plain WebSocket listener must be loopback; use the existing authenticated TLS tunnel or SSH forwarding")
		}
		return Endpoint{Mode: "websocket", Address: net.JoinHostPort(host, port)}, nil
	default:
		return Endpoint{}, fmt.Errorf("unsupported transport %q", u.Scheme)
	}
}
func (e Endpoint) Listen() (net.Listener, error) {
	if e.Mode == "websocket" {
		return net.Listen("tcp", e.Address)
	}
	if e.Mode != "unix" || !filepath.IsAbs(e.Address) {
		return nil, errors.New("invalid socket endpoint")
	}
	if _, err := os.Lstat(e.Address); !os.IsNotExist(err) {
		return nil, errors.New("Unix socket path already exists or is inaccessible")
	}
	if err := os.MkdirAll(filepath.Dir(e.Address), 0700); err != nil {
		return nil, err
	}
	listener, err := net.Listen("unix", e.Address)
	if err != nil {
		return nil, err
	}
	if err = os.Chmod(e.Address, 0600); err != nil {
		listener.Close()
		return nil, err
	}
	return listener, nil
}

func WSHandler(parent context.Context, verify func(string) bool, base Session) http.Handler {
	slots := make(chan struct{}, MaxConnections)
	mux := http.NewServeMux()
	health := func(w http.ResponseWriter, r *http.Request) {
		if _, present := r.Header["Origin"]; present {
			http.Error(w, "origin not permitted", 403)
			return
		}
		if r.Method != "GET" {
			http.Error(w, "method not allowed", 405)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}
	mux.HandleFunc("/readyz", health)
	mux.HandleFunc("/healthz", health)
	upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { _, present := r.Header["Origin"]; return !present }, HandshakeTimeout: 5 * time.Second}
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" && r.URL.Path != "/rpc" {
			http.NotFound(w, r)
			return
		}
		if _, present := r.Header["Origin"]; present {
			http.Error(w, "origin not permitted", 403)
			return
		}
		values := r.Header.Values("Authorization")
		if len(values) != 1 || !strings.HasPrefix(values[0], "Bearer ") {
			w.Header().Set("WWW-Authenticate", "Bearer")
			http.Error(w, "authentication required", 401)
			return
		}
		token := strings.TrimPrefix(values[0], "Bearer ")
		if strings.ContainsAny(token, " \t\r\n,") || verify == nil || !verify(token) {
			w.Header().Set("WWW-Authenticate", "Bearer")
			http.Error(w, "authentication required", 401)
			return
		}
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			http.Error(w, "server overloaded", 503)
			return
		}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		conn.SetReadLimit(MaxFrame)
		ctx, cancel := context.WithCancel(parent)
		defer cancel()
		stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
		defer stop()
		s := base
		s.Authorize = func() bool { return verify(token) }
		s.Serve(ctx, func() ([]byte, error) {
			kind, b, e := conn.ReadMessage()
			if e != nil {
				return nil, e
			}
			if kind != websocket.TextMessage {
				return nil, errors.New("text frames required")
			}
			return b, nil
		}, func(b []byte) error {
			_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			err := conn.WriteMessage(websocket.TextMessage, b)
			if err != nil {
				_ = conn.Close()
			}
			return err
		}, false)
	})
	return mux
}
