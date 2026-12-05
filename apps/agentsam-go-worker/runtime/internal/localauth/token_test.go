package localauth

import (
	"os"
	"path/filepath"
	"testing"
)

func TestStoreTokenWritesPrivateDaemonToken(t *testing.T) {
	home := t.TempDir()
	t.Setenv("AGENTSAM_HOME", home)
	token := "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	if err := StoreToken(token); err != nil {
		t.Fatal(err)
	}
	store, err := LoadOrCreate()
	if err != nil {
		t.Fatal(err)
	}
	if store.Token() != token {
		t.Fatalf("stored token mismatch")
	}
	info, err := os.Stat(filepath.Join(home, "agentsamd.token"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("token file permissions = %o, want 600", info.Mode().Perm())
	}
}

func TestStoreTokenRejectsMalformedToken(t *testing.T) {
	t.Setenv("AGENTSAM_HOME", t.TempDir())
	if err := StoreToken("not-a-token"); err == nil {
		t.Fatal("expected malformed token to be rejected")
	}
}

func TestLoadedStoreObservesPairingTokenReplacement(t *testing.T) {
	home := t.TempDir()
	t.Setenv("AGENTSAM_HOME", home)
	store, err := LoadOrCreate()
	if err != nil {
		t.Fatal(err)
	}
	old := store.Token()
	next := "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
	if err := StoreToken(next); err != nil {
		t.Fatal(err)
	}
	if store.Verify(old) {
		t.Fatal("old token remained valid after pairing installed a new token")
	}
	if !store.Verify(next) || store.Token() != next {
		t.Fatal("running store did not load the replacement token")
	}
}

func TestRotateInvalidatesCurrentTokenImmediately(t *testing.T) {
	home := t.TempDir()
	t.Setenv("AGENTSAM_HOME", home)
	store, err := LoadOrCreate()
	if err != nil {
		t.Fatal(err)
	}
	old := store.Token()
	if err := store.Rotate(); err != nil {
		t.Fatal(err)
	}
	next := store.Token()
	if next == "" || next == old {
		t.Fatal("rotation did not create a new token")
	}
	if store.Verify(old) || !store.Verify(next) {
		t.Fatal("rotation did not invalidate the previous token")
	}
	info, err := os.Stat(filepath.Join(home, "agentsamd.token"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("rotated token permissions = %o, want 600", info.Mode().Perm())
	}
}
