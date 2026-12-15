package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func TestLocalDockerAvailable(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "agentsamd-docker-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	socket := filepath.Join(dir, "engine.sock")
	t.Setenv("DOCKER_HOST", "unix://"+socket)

	if localDockerAvailable(context.Background()) {
		t.Fatal("reported Docker with an unreachable socket")
	}

	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/version" {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, `{"Version":"28.0.0"}`)
	})}
	defer server.Close()
	go func() { _ = server.Serve(listener) }()

	if !localDockerAvailable(context.Background()) {
		t.Fatal("failed to report a reachable Docker engine")
	}
}
