package dockerapi

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func lifecycleEngine(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	dir, err := os.MkdirTemp("", "dk")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	socket := filepath.Join(dir, "e.sock")
	l, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: handler}
	go srv.Serve(l)
	t.Cleanup(func() { srv.Close() })
	return NewClient(socket)
}

func TestSplitImage(t *testing.T) {
	cases := map[string][2]string{
		"node":                       {"node", "latest"},
		"node:22-bookworm":           {"node", "22-bookworm"},
		"localhost:5000/team/app":    {"localhost:5000/team/app", "latest"},
		"localhost:5000/team/app:v1": {"localhost:5000/team/app", "v1"},
		"alpine@sha256:abcdef":       {"alpine@sha256:abcdef", ""},
	}
	for in, want := range cases {
		repo, tag := splitImage(in)
		if repo != want[0] || tag != want[1] {
			t.Fatalf("%s: got %q %q want %v", in, repo, tag, want)
		}
	}
}

func TestCreatePullsMissingImageOnceAndDefaultsAreOpen(t *testing.T) {
	var mu sync.Mutex
	var creates, pulls int
	var body map[string]any
	client := lifecycleEngine(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case r.URL.Path == "/containers/create":
			creates++
			if creates == 1 {
				w.WriteHeader(404)
				io.WriteString(w, `{"message":"No such image: node:22"}`)
				return
			}
			b, _ := io.ReadAll(r.Body)
			json.Unmarshal(b, &body)
			w.WriteHeader(201)
			io.WriteString(w, `{"Id":"abc123"}`)
		case r.URL.Path == "/images/create":
			pulls++
			if r.URL.Query().Get("fromImage") != "node" || r.URL.Query().Get("tag") != "22" {
				t.Errorf("pull query: %v", r.URL.RawQuery)
			}
			io.WriteString(w, `{"status":"Pulling"}`+"\n"+`{"status":"Done"}`+"\n")
		default:
			w.WriteHeader(500)
		}
	})
	id, err := client.Create(context.Background(), CreateOptions{Name: "dev", Image: "node:22", Cmd: []string{"tail", "-f", "/dev/null"}})
	if err != nil || id != "abc123" {
		t.Fatalf("id=%q err=%v", id, err)
	}
	if creates != 2 || pulls != 1 {
		t.Fatalf("creates=%d pulls=%d", creates, pulls)
	}
	host := body["HostConfig"].(map[string]any)
	if host["ReadonlyRootfs"] != false {
		t.Fatalf("root filesystem must be writable by default: %v", host)
	}
	for _, key := range []string{"Binds", "PortBindings", "Memory", "NanoCpus"} {
		if _, ok := host[key]; ok {
			t.Fatalf("%s must not be set by default", key)
		}
	}
}

func TestPullErrorEventAndRemove(t *testing.T) {
	client := lifecycleEngine(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/images/create":
			io.WriteString(w, `{"error":"pull access denied"}`+"\n")
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/containers/dev"):
			if r.URL.Query().Get("force") != "true" {
				t.Errorf("force query missing: %s", r.URL.RawQuery)
			}
			w.WriteHeader(204)
		default:
			w.WriteHeader(404)
		}
	})
	if err := client.PullImage(context.Background(), "private/x:1"); err == nil || !strings.Contains(err.Error(), "pull access denied") {
		t.Fatalf("pull error not surfaced: %v", err)
	}
	if err := client.RemoveContainer(context.Background(), "dev", true); err != nil {
		t.Fatal(err)
	}
	if err := client.RemoveContainer(context.Background(), "../x", true); err == nil {
		t.Fatal("invalid id must be rejected")
	}
}

func TestInspect(t *testing.T) {
	client := lifecycleEngine(t, func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"Id":"abc","Name":"/dev","Created":"2026-12-17T00:00:00Z","Config":{"Image":"node:22","Labels":{"a":"b"}},
		"State":{"Status":"running","StartedAt":"2026-12-17T00:00:01Z"},"HostConfig":{"Memory":1048576,"NanoCpus":2000000000,"ReadonlyRootfs":false},
		"NetworkSettings":{"IPAddress":"172.17.0.2","Ports":{"80/tcp":[{"HostIp":"127.0.0.1","HostPort":"8080"}]}},
		"Mounts":[{"Source":"/h","Destination":"/w","RW":false}]}`)
	})
	got, err := client.Inspect(context.Background(), "dev")
	if err != nil {
		t.Fatal(err)
	}
	if got.Name != "dev" || got.State != "running" || got.NanoCPUs != 2e9 || len(got.Mounts) != 1 || !got.Mounts[0].ReadOnly || len(got.Ports) != 1 {
		t.Fatalf("%+v", got)
	}
}
