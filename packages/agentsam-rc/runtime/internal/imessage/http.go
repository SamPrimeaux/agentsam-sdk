package imessage

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
)

// Handler serves /v1/imessage/*. Every route requires the local pairing token.
//
//	GET  /v1/imessage/status
//	POST /v1/imessage/send     {"to"?: handle, "text": string}
//	GET  /v1/imessage/inbound  ?after=<row_id>&limit=<n>
//	POST /v1/imessage/ack      {"row_id": n}
//	GET  /v1/imessage/config
//	PUT  /v1/imessage/config   {"allowed_handles": [handle,...]}
func Handler(s *Service, checkAuth func(*http.Request) bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !checkAuth(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "auth_required"})
			return
		}
		route := strings.Trim(strings.TrimPrefix(r.URL.Path, "/v1/imessage"), "/")
		switch {
		case route == "status" && r.Method == http.MethodGet:
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": s.Status(r.Context())})
		case route == "send" && r.Method == http.MethodPost:
			var in struct {
				To   string `json:"to"`
				Text string `json:"text"`
			}
			if !decode(w, r, &in) {
				return
			}
			if err := s.Send(r.Context(), in.To, in.Text); err != nil {
				fail(w, err)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		case route == "inbound" && r.Method == http.MethodGet:
			after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
			if r.URL.Query().Get("after") == "" {
				after = s.loadState().Checkpoint
			}
			limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
			msgs, next, err := s.Inbound(r.Context(), after, limit)
			if err != nil {
				fail(w, err)
				return
			}
			if msgs == nil {
				msgs = []Inbound{}
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "messages": msgs, "next": next})
		case route == "ack" && r.Method == http.MethodPost:
			var in struct {
				RowID int64 `json:"row_id"`
			}
			if !decode(w, r, &in) {
				return
			}
			if err := s.Ack(in.RowID); err != nil {
				fail(w, err)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "checkpoint": s.loadState().Checkpoint})
		case route == "config" && r.Method == http.MethodGet:
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "allowed_handles": nonNil(s.loadState().AllowedHandles)})
		case route == "config" && r.Method == http.MethodPut:
			var in struct {
				AllowedHandles []string `json:"allowed_handles"`
			}
			if !decode(w, r, &in) {
				return
			}
			got, err := s.SetAllowedHandles(in.AllowedHandles)
			if err != nil {
				fail(w, err)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "allowed_handles": got})
		default:
			writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "not_found"})
		}
	})
}

func decode(w http.ResponseWriter, r *http.Request, into any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	if err := json.NewDecoder(r.Body).Decode(into); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return false
	}
	return true
}

// fail maps typed errors to stable codes. Permission problems are 424 so a
// client can tell "ask the owner to grant access" from "bad request".
func fail(w http.ResponseWriter, err error) {
	code, status := "imessage_error", http.StatusInternalServerError
	switch {
	case errors.Is(err, ErrFullDiskAccess), errors.Is(err, ErrAutomation):
		code, status = err.Error(), http.StatusFailedDependency
	case errors.Is(err, ErrNotConfigured), errors.Is(err, ErrUnsupported):
		code, status = err.Error(), http.StatusServiceUnavailable
	case errors.Is(err, ErrHandleNotAllowed):
		code, status = err.Error(), http.StatusForbidden
	case errors.Is(err, ErrInvalidHandle), errors.Is(err, ErrInvalidText), errors.Is(err, ErrSelfUnknown):
		code, status = err.Error(), http.StatusBadRequest
	}
	writeJSON(w, status, map[string]any{"ok": false, "error": code, "message": err.Error()})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
