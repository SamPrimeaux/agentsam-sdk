package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/localauth"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/relay"
)

// startRelay creates one outbound relay session. The local token is read for
// every relayed request, so pairing/rotation does not leave a stale header in
// an already-running daemon.
func startRelay(ctx context.Context, listen string, localTokenSource func() string, url, tokenFile string) *relay.Client {
	if strings.TrimSpace(url) == "" {
		return nil
	}
	if tokenFile == "" {
		dir, err := localauth.Dir()
		if err != nil {
			log.Printf("agentsamd: relay state directory: %v", err)
			return nil
		}
		tokenFile = filepath.Join(dir, "relay.token")
	}
	c, err := relay.New(relay.Config{
		URL:              url,
		Token:            relay.ReadTokenFile(tokenFile),
		LocalAddr:        loopbackAddr(listen),
		LocalTokenSource: localTokenSource,
		OnStateChange: func(s relay.Status) {
			log.Printf("agentsamd: relay %s (connects=%d) %s", s.State, s.Connects, s.LastError)
		},
	})
	if err != nil {
		log.Printf("agentsamd: relay configuration: %v", err)
		return nil
	}
	go func() {
		if err := c.Run(ctx); err != nil && ctx.Err() == nil {
			log.Printf("agentsamd: relay stopped: %v", err)
		}
	}()
	return c
}

type relaySupervisor struct {
	mu          sync.RWMutex
	client      *relay.Client
	cancel      context.CancelFunc
	fingerprint string
}

func (s *relaySupervisor) Status() relay.Status {
	s.mu.RLock()
	client := s.client
	s.mu.RUnlock()
	if client == nil {
		return relay.Status{State: relay.StateStopped}
	}
	return client.Status()
}

func (s *relaySupervisor) stop() {
	s.mu.Lock()
	cancel := s.cancel
	s.client = nil
	s.cancel = nil
	s.fingerprint = ""
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// startRelaySupervisor notices a completed pairing or credential rotation
// while agentsamd is already running. Network interruptions are handled by
// relay.Client itself; this supervisor restarts only when the saved connection
// URL or relay credential actually changes.
func startRelaySupervisor(ctx context.Context, listen string, localTokenSource func() string, urlOverride, tokenFile string) *relaySupervisor {
	supervisor := &relaySupervisor{}
	go supervisor.run(ctx, listen, localTokenSource, urlOverride, tokenFile)
	return supervisor
}

func (s *relaySupervisor) run(ctx context.Context, listen string, localTokenSource func() string, urlOverride, tokenFile string) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		url := strings.TrimSpace(urlOverride)
		if url == "" {
			url = configuredMachineRelayURL()
		}
		path := strings.TrimSpace(tokenFile)
		if path == "" {
			dir, err := localauth.Dir()
			if err == nil {
				path = filepath.Join(dir, "relay.token")
			}
		}
		fingerprint := ""
		if url != "" && path != "" {
			if token, err := os.ReadFile(path); err == nil && strings.TrimSpace(string(token)) != "" {
				sum := sha256.Sum256([]byte(strings.TrimSpace(string(token))))
				fingerprint = url + ":" + hex.EncodeToString(sum[:])
			}
		}

		s.mu.RLock()
		current := s.fingerprint
		s.mu.RUnlock()
		if fingerprint != current {
			s.stop()
			if fingerprint != "" {
				child, cancel := context.WithCancel(ctx)
				client := startRelay(child, listen, localTokenSource, url, path)
				if client != nil {
					s.mu.Lock()
					s.client = client
					s.cancel = cancel
					s.fingerprint = fingerprint
					s.mu.Unlock()
				} else {
					cancel()
				}
			}
		}

		select {
		case <-ctx.Done():
			s.stop()
			return
		case <-ticker.C:
		}
	}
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

func relayStatusHandler(c interface{ Status() relay.Status }, checkAuth func(*http.Request) bool) http.HandlerFunc {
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
