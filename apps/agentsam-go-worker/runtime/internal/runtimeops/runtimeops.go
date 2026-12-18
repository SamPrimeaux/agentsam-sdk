// Package runtimeops is the daemon-side implementation of the canonical
// agentsam.runtime.v1 operation vocabulary. Operations register here once, under
// their canonical IDs (for example "git.log" or "container.create"), and are
// served through a single authenticated endpoint. Clients therefore need no
// per-operation URL translation, and registering the same ID twice panics so
// two implementations of one operation cannot coexist.
package runtimeops

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sync"
)

// Handler executes one operation. input is the raw JSON object supplied by the caller.
type Handler func(ctx context.Context, input json.RawMessage) (any, error)

// Error is a typed operation failure carrying an HTTP status and a stable code.
type Error struct {
	Status  int
	Code    string
	Message string
}

func (e *Error) Error() string { return e.Message }

// NewError builds a typed operation failure.
func NewError(status int, code, message string) *Error {
	return &Error{Status: status, Code: code, Message: message}
}

// Registry maps canonical operation IDs to handlers.
type Registry struct {
	mu  sync.RWMutex
	ops map[string]Handler
}

func New() *Registry { return &Registry{ops: map[string]Handler{}} }

// Register adds an operation. It panics on an empty name, nil handler or duplicate ID.
func (r *Registry) Register(name string, handler Handler) {
	if name == "" || handler == nil {
		panic("runtimeops: operation name and handler are required")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.ops[name]; exists {
		panic(fmt.Sprintf("runtimeops: %s is already registered", name))
	}
	r.ops[name] = handler
}

// Names returns every registered operation ID in sorted order.
func (r *Registry) Names() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	names := make([]string, 0, len(r.ops))
	for name := range r.ops {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

func (r *Registry) Has(name string) bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	_, ok := r.ops[name]
	return ok
}

// Invoke runs a registered operation.
func (r *Registry) Invoke(ctx context.Context, name string, input json.RawMessage) (any, error) {
	r.mu.RLock()
	handler, ok := r.ops[name]
	r.mu.RUnlock()
	if !ok {
		return nil, NewError(http.StatusNotFound, "runtime_operation_unsupported", "agentsamd does not implement "+name)
	}
	if len(input) == 0 {
		input = json.RawMessage("{}")
	}
	return handler(ctx, input)
}

const maxRequestBytes = 8 << 20

// Handler serves POST {"operation": "<id>", "input": {...}} for every registered operation.
func (r *Registry) Handler(checkAuth func(*http.Request) bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if checkAuth == nil || !checkAuth(req) {
			writeError(w, http.StatusUnauthorized, "auth_required", "missing or invalid agentsamd pairing token")
			return
		}
		if req.Method != http.MethodPost {
			w.Header().Set("Allow", http.MethodPost)
			writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed")
			return
		}
		var envelope struct {
			Operation string          `json:"operation"`
			Input     json.RawMessage `json:"input"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, req.Body, maxRequestBytes)).Decode(&envelope); err != nil || envelope.Operation == "" {
			writeError(w, http.StatusBadRequest, "invalid_request", `request body must be {"operation": "<id>", "input": {...}}`)
			return
		}
		result, err := r.Invoke(req.Context(), envelope.Operation, envelope.Input)
		if err != nil {
			var typed *Error
			if errors.As(err, &typed) {
				writeError(w, typed.Status, typed.Code, typed.Message)
				return
			}
			writeError(w, http.StatusBadRequest, "operation_failed", err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "operation": envelope.Operation, "result": result})
	})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("content-type", "application/json; charset=utf-8")
	w.Header().Set("cache-control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"ok": false, "error": map[string]any{"code": code, "message": message}})
}
