package main

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/localauth"
)

func TestTokenRevokeHandlerRequiresAndRotatesCurrentToken(t *testing.T) {
	t.Setenv("AGENTSAM_HOME", t.TempDir())
	old := "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	if err := localauth.StoreToken(old); err != nil {
		t.Fatal(err)
	}
	store, err := localauth.LoadOrCreate()
	if err != nil {
		t.Fatal(err)
	}
	handler := tokenRevokeHandler(store)

	unauthorized := httptest.NewRecorder()
	handler.ServeHTTP(unauthorized, httptest.NewRequest(http.MethodPost, "/v1/auth/revoke", nil))
	if unauthorized.Code != http.StatusUnauthorized {
		t.Fatalf("missing token status = %d, want 401", unauthorized.Code)
	}
	if store.Token() != old {
		t.Fatal("unauthorized request rotated the token")
	}

	revoked := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/auth/revoke", nil)
	req.Header.Set(tokenHeader, old)
	handler.ServeHTTP(revoked, req)
	if revoked.Code != http.StatusNoContent {
		t.Fatalf("revoke status = %d, want 204", revoked.Code)
	}
	if store.Verify(old) {
		t.Fatal("revoked token still authenticates")
	}
	if store.Token() == "" || store.Token() == old {
		t.Fatal("revoke did not install a replacement token")
	}
}
