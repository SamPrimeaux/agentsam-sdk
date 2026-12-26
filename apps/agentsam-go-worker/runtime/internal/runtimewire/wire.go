// Package runtimewire carries the existing runtime operation registry over
// bounded bidirectional JSON messages. It does not own identity or operations.
package runtimewire

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"sync"
)

const (
	Protocol       = "agentsam.runtime.rpc.v1"
	MaxFrame       = 1 << 20
	MaxResponse    = 8 << 20
	QueueDepth     = 16
	Workers        = 4
	MaxConnections = 8
)

type Fault struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}
type Request struct {
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
	JSONRPC string          `json:"jsonrpc,omitempty"`
}
type response struct {
	ID     json.RawMessage `json:"id"`
	Result any             `json:"result,omitempty"`
	Error  *Fault          `json:"error,omitempty"`
}
type job struct {
	req    Request
	ctx    context.Context
	cancel context.CancelFunc
}
type Session struct {
	Authorize  func() bool
	Initialize func(context.Context) any
	Invoke     func(context.Context, string, json.RawMessage) (any, *Fault)
}

var nullID = json.RawMessage("null")

func validID(id json.RawMessage) bool {
	if len(id) == 0 {
		return false
	}
	if bytes.Equal(id, nullID) {
		return false
	}
	var v any
	dec := json.NewDecoder(bytes.NewReader(id))
	dec.UseNumber()
	if dec.Decode(&v) != nil {
		return false
	}
	switch v.(type) {
	case string, json.Number:
		return true
	}
	return false
}
func fault(code int, message string) *Fault { return &Fault{Code: code, Message: message} }

// Serve consumes one object per message. A single writer and bounded queue
// ensure concurrent replies cannot interleave. Stdio drains accepted requests
// at EOF; disconnected sockets cancel all outstanding operations.
func (s Session) Serve(parent context.Context, read func() ([]byte, error), write func([]byte) error, drainOnEOF bool) {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	var writes sync.Mutex
	send := func(v any) {
		if ctx.Err() != nil {
			return
		}
		b, err := json.Marshal(v)
		if err != nil || len(b) > MaxResponse {
			if r, ok := v.(response); ok {
				b, _ = json.Marshal(response{ID: r.ID, Error: fault(-32003, "Response exceeds transport limit.")})
			} else {
				return
			}
		}
		writes.Lock()
		defer writes.Unlock()
		if ctx.Err() == nil && write(b) != nil {
			cancel()
		}
	}
	reply := func(id json.RawMessage, result any, e *Fault) {
		if len(id) > 0 {
			if result == nil && e == nil {
				result = map[string]any{}
			}
			send(response{ID: id, Result: result, Error: e})
		}
	}
	queue := make(chan job, QueueDepth)
	var wg sync.WaitGroup
	var mu sync.Mutex
	outstanding := map[string]context.CancelFunc{}
	initialized := false
	events := false
	for i := 0; i < Workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range queue {
				if j.ctx.Err() != nil {
					reply(j.req.ID, nil, fault(-32800, "Request cancelled."))
				} else if s.Authorize == nil || !s.Authorize() {
					reply(j.req.ID, nil, fault(-32002, "Transport authorization expired."))
				} else {
					if events && len(j.req.ID) > 0 {
						send(map[string]any{"method": "runtime.event", "params": map[string]any{"id": j.req.ID, "phase": "started", "method": j.req.Method}})
					}
					result, e := s.invokeSafely(j.ctx, j.req.Method, j.req.Params)
					if j.ctx.Err() != nil {
						result = nil
						e = fault(-32800, "Request cancelled.")
					}
					if !s.Authorize() {
						result = nil
						e = fault(-32002, "Transport authorization expired.")
					}
					reply(j.req.ID, result, e)
					if events && len(j.req.ID) > 0 {
						send(map[string]any{"method": "runtime.event", "params": map[string]any{"id": j.req.ID, "phase": "completed", "method": j.req.Method, "ok": e == nil}})
					}
				}
				j.cancel()
				if len(j.req.ID) > 0 {
					mu.Lock()
					delete(outstanding, string(j.req.ID))
					mu.Unlock()
				}
			}
		}()
	}
	defer func() { close(queue); wg.Wait() }()
	for ctx.Err() == nil {
		raw, err := read()
		if err != nil {
			if !(drainOnEOF && errors.Is(err, io.EOF)) {
				cancel()
			}
			return
		}
		if len(raw) > MaxFrame {
			reply(nullID, nil, fault(-32600, "Request exceeds transport limit."))
			continue
		}
		var req Request
		if !json.Valid(raw) {
			reply(nullID, nil, fault(-32700, "Parse error."))
			continue
		}
		if json.Unmarshal(raw, &req) != nil || req.Method == "" || (req.JSONRPC != "" && req.JSONRPC != "2.0") || (len(req.ID) > 0 && !validID(req.ID)) {
			reply(nullID, nil, fault(-32600, "Invalid request."))
			continue
		}
		if len(req.Params) > 0 && !bytes.Equal(bytes.TrimSpace(req.Params), nullID) && bytes.TrimSpace(req.Params)[0] != '{' {
			reply(req.ID, nil, fault(-32602, "Parameters must be an object."))
			continue
		}
		if s.Authorize == nil || !s.Authorize() {
			reply(req.ID, nil, fault(-32002, "Transport authorization expired."))
			continue
		}
		if req.Method == "initialize" {
			if len(req.ID) == 0 {
				continue
			}
			if initialized {
				reply(req.ID, nil, fault(-32600, "Already initialized."))
				continue
			}
			var init struct {
				Events bool `json:"events"`
			}
			if len(req.Params) > 0 && json.Unmarshal(req.Params, &init) != nil {
				reply(req.ID, nil, fault(-32602, "Invalid initialization parameters."))
				continue
			}
			events = init.Events
			initialized = true
			reply(req.ID, s.Initialize(ctx), nil)
			continue
		}
		if !initialized {
			reply(req.ID, nil, fault(-32000, "Initialize first."))
			continue
		}
		if req.Method == "initialized" {
			reply(req.ID, map[string]any{"ok": true}, nil)
			continue
		}
		if req.Method == "runtime.cancel" {
			var p struct {
				ID json.RawMessage `json:"id"`
			}
			if json.Unmarshal(req.Params, &p) != nil || !validID(p.ID) {
				reply(req.ID, nil, fault(-32602, "Request id is required."))
				continue
			}
			mu.Lock()
			f := outstanding[string(p.ID)]
			mu.Unlock()
			if f != nil {
				f()
			}
			reply(req.ID, map[string]any{"cancelled": f != nil}, nil)
			continue
		}
		// Mutating operations must have an ID. Notifications are reserved for
		// explicit lifecycle messages above, never fire-and-forget execution.
		if len(req.ID) == 0 {
			continue
		}
		jctx, jcancel := context.WithCancel(ctx)
		mu.Lock()
		key := string(req.ID)
		if _, exists := outstanding[key]; exists {
			mu.Unlock()
			jcancel()
			reply(req.ID, nil, fault(-32600, "Duplicate in-flight request id."))
			continue
		}
		outstanding[key] = jcancel
		mu.Unlock()
		select {
		case queue <- job{req: req, ctx: jctx, cancel: jcancel}:
		default:
			jcancel()
			mu.Lock()
			delete(outstanding, key)
			mu.Unlock()
			reply(req.ID, nil, fault(-32001, "Server overloaded; retry later."))
		}
	}
}

// Stdio uses newline-delimited JSON, with no diagnostics on stdout.
func (s Session) Stdio(ctx context.Context, in io.Reader, out io.Writer) {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 16<<10), MaxFrame+1)
	s.Serve(ctx, func() ([]byte, error) {
		if scanner.Scan() {
			return append([]byte(nil), scanner.Bytes()...), nil
		}
		if e := scanner.Err(); e != nil {
			return nil, e
		}
		return nil, io.EOF
	}, func(b []byte) error { _, e := out.Write(append(b, '\n')); return e }, true)
}

func (s Session) invokeSafely(ctx context.Context, method string, params json.RawMessage) (result any, e *Fault) {
	defer func() {
		if recover() != nil {
			result = nil
			e = fault(-32603, "Runtime operation failed.")
		}
	}()
	if s.Invoke == nil {
		return nil, fault(-32603, "Runtime dispatcher unavailable.")
	}
	return s.Invoke(ctx, method, params)
}
