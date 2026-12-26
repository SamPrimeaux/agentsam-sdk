package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"slices"
	"syscall"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimeops"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimewire"
)

// Forward only explicitly selected existing handlers, never an arbitrary URL.
// The native pairing token remains internal to the daemon; RPC auth has already
// been verified at the transport boundary. No second operation implementation.
type rpcCapture struct {
	header   http.Header
	code     int
	body     bytes.Buffer
	overflow bool
}

func (r *rpcCapture) Header() http.Header { return r.header }
func (r *rpcCapture) WriteHeader(code int) {
	if r.code == 0 {
		r.code = code
	}
}
func (r *rpcCapture) Write(b []byte) (int, error) {
	if r.code == 0 {
		r.code = 200
	}
	if len(b) > runtimewire.MaxResponse-r.body.Len() {
		r.overflow = true
		return 0, errors.New("runtime response too large")
	}
	return r.body.Write(b)
}
func rpcSession(mux http.Handler, registry *runtimeops.Registry, caps func(context.Context) map[string]any, token func() string) runtimewire.Session {
	forward := func(ctx context.Context, method, path string, body json.RawMessage) (any, *runtimewire.Fault) {
		req, e := http.NewRequestWithContext(ctx, method, "http://agentsamd.internal"+path, bytes.NewReader(body))
		if e != nil {
			return nil, &runtimewire.Fault{Code: -32603, Message: "Request failed."}
		}
		req.Header.Set(tokenHeader, token())
		req.Header.Set("Content-Type", "application/json")
		rec := &rpcCapture{header: make(http.Header)}
		mux.ServeHTTP(rec, req)
		if rec.overflow {
			return nil, &runtimewire.Fault{Code: -32003, Message: "Response exceeds transport limit."}
		}
		var result json.RawMessage
		if json.Unmarshal(rec.body.Bytes(), &result) != nil {
			return nil, &runtimewire.Fault{Code: -32603, Message: "Invalid runtime response."}
		}
		if rec.code >= 400 {
			return nil, &runtimewire.Fault{Code: -32010, Message: "Runtime operation failed.", Data: map[string]any{"status": rec.code, "response": result}}
		}
		return result, nil
	}
	return runtimewire.Session{
		Authorize: func() bool { return true }, // inherited stdin only; WS replaces this verifier
		Initialize: func(ctx context.Context) any {
			available := advertisedOperations(registry, caps(ctx))
			available = append(available, "runtime.health", "terminal.execute")
			slices.Sort(available)
			return map[string]any{"protocol": runtimewire.Protocol, "runtime_protocol": "agentsam.runtime.v1", "implementation": "agentsamd", "language": "go", "operations": available, "methods": []string{"runtime.health", "runtime.capabilities", "runtime.invoke", "runtime.cancel"}, "limits": map[string]int{"max_frame_bytes": runtimewire.MaxFrame, "max_response_bytes": runtimewire.MaxResponse, "queue_depth": runtimewire.QueueDepth, "workers": runtimewire.Workers}}
		},
		Invoke: func(ctx context.Context, method string, params json.RawMessage) (any, *runtimewire.Fault) {
			switch method {
			case "runtime.health":
				return forward(ctx, "GET", "/health", nil)
			case "runtime.capabilities":
				return forward(ctx, "GET", "/v1/capabilities", nil)
			case "runtime.invoke":
				var p struct {
					Operation string          `json:"operation"`
					Input     json.RawMessage `json:"input"`
				}
				if json.Unmarshal(params, &p) != nil || p.Operation == "" || (len(p.Input) > 0 && p.Input[0] != '{') {
					return nil, &runtimewire.Fault{Code: -32602, Message: "Operation and object input are required."}
				}
				switch p.Operation {
				case "runtime.health":
					return forward(ctx, "GET", "/health", nil)
				case "terminal.execute":
					r, e := forward(ctx, "POST", "/v1/exec", p.Input)
					if e != nil {
						return nil, e
					}
					return map[string]any{"ok": true, "operation": p.Operation, "result": r}, nil
				}
				if !registry.Has(p.Operation) {
					return nil, &runtimewire.Fault{Code: -32601, Message: "Runtime operation is not available on this transport."}
				}
				result, e := registry.Invoke(ctx, p.Operation, p.Input)
				if e != nil {
					var typed *runtimeops.Error
					if errors.As(e, &typed) {
						return nil, &runtimewire.Fault{Code: -32010, Message: typed.Message, Data: map[string]any{"status": typed.Status, "code": typed.Code}}
					}
					return nil, &runtimewire.Fault{Code: -32010, Message: "Runtime operation failed."}
				}
				return map[string]any{"ok": true, "operation": p.Operation, "result": result}, nil
			default:
				return nil, &runtimewire.Fault{Code: -32601, Message: "Method not found."}
			}
		},
	}
}

func runRPCTransport(parent context.Context, endpoint runtimewire.Endpoint, auth runtimewire.AuthConfig, session runtimewire.Session) error {
	ctx, stop := signal.NotifyContext(parent, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	switch endpoint.Mode {
	case "stdio", "off":
		if auth.Mode != "" || auth.TokenFile != "" || auth.TokenSHA256 != "" || auth.SharedSecretFile != "" || auth.Issuer != "" || auth.Audience != "" {
			return errors.New("WebSocket auth flags require a WebSocket or Unix RPC listener")
		}
		if endpoint.Mode == "off" {
			<-ctx.Done()
			return nil
		}
		// Close the inherited input only when the process is explicitly stopped.
		closeInput := context.AfterFunc(ctx, func() { _ = os.Stdin.Close() })
		defer closeInput()
		session.Stdio(ctx, os.Stdin, os.Stdout)
		return nil
	case "websocket", "unix":
		verify, e := auth.VerifyFunc()
		if e != nil {
			return e
		}
		listener, e := endpoint.Listen()
		if e != nil {
			return e
		}
		defer listener.Close()
		server := &http.Server{Handler: runtimewire.WSHandler(ctx, verify, session), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 30 * time.Second}
		log.Printf("agentsamd RPC %s listening at %s", endpoint.Mode, listener.Addr())
		result := make(chan error, 1)
		go func() { result <- server.Serve(listener) }()
		select {
		case <-ctx.Done():
			_ = server.Close()
			return nil
		case err := <-result:
			if errors.Is(err, http.ErrServerClosed) {
				return nil
			}
			return err
		}
	default:
		return fmt.Errorf("unsupported RPC mode %q", endpoint.Mode)
	}
}
