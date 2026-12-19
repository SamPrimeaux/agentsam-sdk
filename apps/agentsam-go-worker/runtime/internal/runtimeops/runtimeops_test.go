package runtimeops

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func serve(t *testing.T, reg *Registry, auth bool, method, body string) (int, map[string]any) {
	t.Helper()
	handler := reg.Handler(func(*http.Request) bool { return auth })
	req := httptest.NewRequest(method, "/v1/runtime/invoke", strings.NewReader(body))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestRegistryDispatchAuthAndErrors(t *testing.T) {
	reg := New()
	reg.Register("demo.echo", func(_ context.Context, input json.RawMessage) (any, error) {
		var in struct{ Value string }
		_ = json.Unmarshal(input, &in)
		return map[string]any{"value": in.Value}, nil
	})
	reg.Register("demo.fail", func(context.Context, json.RawMessage) (any, error) {
		return nil, NewError(409, "demo_conflict", "conflict")
	})

	if code, _ := serve(t, reg, false, http.MethodPost, `{"operation":"demo.echo"}`); code != 401 {
		t.Fatalf("unauthenticated call must be rejected, got %d", code)
	}
	if code, _ := serve(t, reg, true, http.MethodGet, ``); code != 405 {
		t.Fatalf("GET must be rejected, got %d", code)
	}
	code, out := serve(t, reg, true, http.MethodPost, `{"operation":"demo.echo","input":{"Value":"x"}}`)
	if code != 200 || out["ok"] != true || out["operation"] != "demo.echo" {
		t.Fatalf("unexpected success response %d %#v", code, out)
	}
	if code, out = serve(t, reg, true, http.MethodPost, `{"operation":"demo.fail"}`); code != 409 || out["ok"] != false {
		t.Fatalf("typed error must keep its status, got %d %#v", code, out)
	}
	if code, _ = serve(t, reg, true, http.MethodPost, `{"operation":"missing.op"}`); code != 404 {
		t.Fatalf("unknown operation must be 404, got %d", code)
	}
	if code, _ = serve(t, reg, true, http.MethodPost, `not json`); code != 400 {
		t.Fatalf("malformed body must be 400, got %d", code)
	}
	if names := reg.Names(); len(names) != 2 || names[0] != "demo.echo" {
		t.Fatalf("names must be sorted and complete: %v", names)
	}
}

func TestDuplicateRegistrationPanics(t *testing.T) {
	reg := New()
	handler := func(context.Context, json.RawMessage) (any, error) { return nil, nil }
	reg.Register("demo.once", handler)
	defer func() {
		if recover() == nil {
			t.Fatal("registering one operation twice must panic")
		}
	}()
	reg.Register("demo.once", handler)
}
