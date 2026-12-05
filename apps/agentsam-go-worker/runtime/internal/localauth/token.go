// Package localauth mints and checks agentsamd's local pairing token.
//
// This token is deliberately independent of AGENTSAM_API_KEY /
// AGENTSAM_BRIDGE_KEY: agentsamd must keep working with zero network
// dependency (sold/customer deployments included), so its auth can never
// require a call home to verify. It exists only to stop an arbitrary
// website open in another tab from silently exec'ing on this machine.
package localauth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

const tokenBytes = 32

// Store loads (or creates on first run) the local pairing token.
type Store struct {
	mu    sync.RWMutex
	token string
	path  string
}

// dir returns ~/.agentsam, honoring AGENTSAM_HOME for tests/overrides.
func dir() (string, error) {
	if v := strings.TrimSpace(os.Getenv("AGENTSAM_HOME")); v != "" {
		return v, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve home dir: %w", err)
	}
	return filepath.Join(home, ".agentsam"), nil
}

func validToken(token string) bool {
	decoded, err := hex.DecodeString(strings.TrimSpace(token))
	return err == nil && len(decoded) == tokenBytes
}

func writeTokenFile(path, token string) error {
	if !validToken(token) {
		return fmt.Errorf("invalid agentsamd runtime token")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("create %s: %w", filepath.Dir(path), err)
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(strings.TrimSpace(token)+"\n"), 0o600); err != nil {
		return fmt.Errorf("write %s: %w", tmp, err)
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("install %s: %w", path, err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		return fmt.Errorf("secure %s: %w", path, err)
	}
	return nil
}

// LoadOrCreate reads the token file, generating a new one (0600, dir 0700)
// on first run. The returned Store also notices token-file replacement while
// the daemon is running, so pairing and revocation do not require a restart.
func LoadOrCreate() (*Store, error) {
	d, err := dir()
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(d, 0o700); err != nil {
		return nil, fmt.Errorf("create %s: %w", d, err)
	}
	path := filepath.Join(d, "agentsamd.token")
	if b, err := os.ReadFile(path); err == nil {
		tok := strings.TrimSpace(string(b))
		if validToken(tok) {
			return &Store{token: tok, path: path}, nil
		}
	} else if !os.IsNotExist(err) {
		return nil, fmt.Errorf("read %s: %w", path, err)
	}

	raw := make([]byte, tokenBytes)
	if _, err := rand.Read(raw); err != nil {
		return nil, fmt.Errorf("generate token: %w", err)
	}
	tok := hex.EncodeToString(raw)
	if err := writeTokenFile(path, tok); err != nil {
		return nil, err
	}
	return &Store{token: tok, path: path}, nil
}

// StoreToken installs a server-issued pairing token with owner-only permissions.
// An already-running Store observes the replacement on its next auth check.
func StoreToken(token string) error {
	d, err := dir()
	if err != nil {
		return err
	}
	return writeTokenFile(filepath.Join(d, "agentsamd.token"), token)
}

// Path returns the on-disk token file location (for the startup log line).
func (s *Store) Path() string { return s.path }

func (s *Store) reload() {
	if s == nil || s.path == "" {
		return
	}
	b, err := os.ReadFile(s.path)
	token := ""
	if err == nil {
		token = strings.TrimSpace(string(b))
		if !validToken(token) {
			token = ""
		}
	}
	s.mu.Lock()
	s.token = token
	s.mu.Unlock()
}

// Rotate replaces the local token immediately and invalidates the previous one.
func (s *Store) Rotate() error {
	if s == nil || s.path == "" {
		return fmt.Errorf("agentsamd token store is unavailable")
	}
	raw := make([]byte, tokenBytes)
	if _, err := rand.Read(raw); err != nil {
		return fmt.Errorf("generate token: %w", err)
	}
	token := hex.EncodeToString(raw)
	if err := writeTokenFile(s.path, token); err != nil {
		return err
	}
	s.mu.Lock()
	s.token = token
	s.mu.Unlock()
	return nil
}

// Verify does a constant-time comparison against the current token file.
func (s *Store) Verify(presented string) bool {
	s.reload()
	s.mu.RLock()
	defer s.mu.RUnlock()
	presented = strings.TrimSpace(presented)
	if presented == "" || s.token == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(presented), []byte(s.token)) == 1
}

// Token returns the current pairing token. Callers must release it only after
// the person at this computer has approved the request.
func (s *Store) Token() string {
	s.reload()
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.token
}

// Dir is the agentsam state directory (~/.agentsam, or AGENTSAM_HOME).
func Dir() (string, error) { return dir() }
