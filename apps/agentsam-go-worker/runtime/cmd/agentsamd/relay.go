package main

import (
	"context"
	"log"
	"net"
	"net/http"
	"path/filepath"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/localauth"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/relay"
)

// startRelay dials out to the relay when --relay-url is set. It returns nil
// when relaying is not configured.
func startRelay(ctx context.Context, listen, localToken, url, tokenFile string) *relay.Client {
	if url == "" {
		return nil
	}
	if tokenFile == "" {
		dir, err := localauth.Dir()
		if err != nil {
			log.Fatalf("agentsamd: relay: %v", err)
		}
		tokenFile = filepath.Join(dir, "relay.token")
	}
	c, err := relay.New(relay.Config{
		URL:        url,
		Token:      relay.ReadTokenFile(tokenFile),
		LocalAddr:  loopbackAddr(listen),
		LocalToken: localToken,
		OnStateChange: func(s relay.Status) {
			log.Printf("agentsamd: relay %s (connects=%d) %s", s.State, s.Connects, s.LastError)
		},
	})
	if err != nil {
		log.Fatalf("agentsamd: relay: %v", err)
	}
	go func() {
		if err := c.Run(ctx); err != nil && ctx.Err() == nil {
			log.Printf("agentsamd: relay stopped: %v", err)
		}
	}()
	return c
}

// loopbackAddr maps a wildcard listen address to the loopback address the
// relay client should proxy to.
func loopbackAddr(listen string) string {
	host, port, err := net.SplitHostPort(listen)
	if err != nil {
		return listen
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	return net.JoinHostPort(host, port)
}

func relayStatusHandler(c *relay.Client, checkAuth func(*http.Request) bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "auth_required"})
			return
		}
		if c == nil {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "configured": false})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "configured": true, "relay": c.Status()})
	}
}
