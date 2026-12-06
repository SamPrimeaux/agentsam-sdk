package main

import (
	"net/http"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/localauth"
)

// tokenRevokeHandler invalidates the current machine runtime token. The caller
// must prove possession of that token; the replacement is never returned.
func tokenRevokeHandler(store *localauth.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if store == nil || !store.Verify(r.Header.Get(tokenHeader)) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if err := store.Rotate(); err != nil {
			http.Error(w, "token rotation failed", http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
