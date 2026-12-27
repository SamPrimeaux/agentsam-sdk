package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/containerapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/dockerapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/execapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/fsapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/gitapi"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/health"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/imessage"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/localauth"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/pairing"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimeinfo"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimeops"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimewire"
)

// agentsamd — AgentSam portable machine/runtime daemon.
// Distinct from agentsam-go-worker (Cloudflare SERVICE).
// Speaks agentsam.runtime.v1 for identity/health/capabilities/exec/pty.
//
// Authority boundary: agentsamd enforces authority, it does not own it.
// Account identity, plugin installations, OAuth grants and execution-lane
// authorization are owned by the hosted AgentSam control plane; this daemon
// only enforces the machine boundary — pairing-token authentication and the
// OS permissions of the user it runs as — for operations the control plane
// has already authorized. Placement (--target) and build provenance are
// descriptive facts about this process, never grants.

const tokenHeader = "X-Agentsamd-Token"

func main() {
	defaultListen := envOr("AGENTSAMD_LISTEN", "127.0.0.1:18765")
	// The same binary supports an opt-in RPC entry; ordinary installed daemon
	// invocations retain their HTTP listener and compatibility.
	if len(os.Args) > 1 && os.Args[1] == "rpc" {
		os.Args = append(os.Args[:1], os.Args[2:]...)
		defaultListen = "stdio://"
	}
	enableGRPC := flag.Bool("grpc", false, "enable authenticated local native gRPC on the HTTP listener")
	listen := flag.String("listen", defaultListen, "HTTP host:port, stdio://, ws://loopback:port, unix://[absolute path], or off")
	wsAuth := flag.String("ws-auth", "", "pairing-token (default), capability-token or signed-bearer-token")
	wsFile := flag.String("ws-token-file", "", "absolute private capability-token file")
	wsHash := flag.String("ws-token-sha256", "", "SHA-256 hex capability-token verifier")
	wsSecret := flag.String("ws-shared-secret-file", "", "absolute private HS256 bearer signing secret file")
	wsIssuer := flag.String("ws-issuer", "", "required signed-bearer issuer")
	wsAudience := flag.String("ws-audience", "", "required signed-bearer audience")
	wsSkew := flag.Int("ws-max-clock-skew-seconds", 30, "signed-bearer clock skew, 0..300 seconds")
	targetFlag := flag.String("target", os.Getenv("AGENTSAMD_TARGET"), "deployment placement: local, remote, or sandbox (unset means unspecified)")
	relayURL := flag.String("relay-url", envOr("AGENTSAMD_RELAY_URL", ""), "optional explicit wss:// relay endpoint (requires relay-token-file)")
	relayTokenFile := flag.String("relay-token-file", envOr("AGENTSAMD_RELAY_TOKEN_FILE", ""), "explicit file holding the independent relay credential")
	if len(os.Args) > 2 && os.Args[1] == "probe" {
		// Used by runtime.verify to exercise real process execution; prints its argument.
		os.Stdout.WriteString(os.Args[2])
		os.Exit(0)
	}
	if len(os.Args) > 1 && os.Args[1] == "expose" {
		os.Exit(runExpose(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "pair" {
		os.Exit(runPair(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "tunnel" {
		os.Exit(runTunnel(os.Args[2:]))
	}
	flag.Parse()
	target, err := runtimeTarget(*targetFlag)
	if err != nil {
		log.Fatalf("agentsamd: %v", err)
	}
	version, build := health.EmbeddedBuild()
	startedAt := time.Now().UTC()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	tokenStore, err := localauth.LoadOrCreate()
	if err != nil {
		log.Fatalf("agentsamd: pairing token init failed: %v", err)
	}
	log.Printf("agentsamd: pairing token ready at %s (first-run clients must present it once)", tokenStore.Path())

	checkHeaderAuth := func(r *http.Request) bool {
		return tokenStore.Verify(r.Header.Get(tokenHeader))
	}
	checkQueryAuth := func(token string) bool {
		return tokenStore.Verify(token)
	}

	messages, err := imessage.New(imessage.Config{})
	if err != nil {
		log.Fatalf("agentsamd: imessage init failed: %v", err)
	}

	// Canonical operations are registered once, under their agentsam.runtime.v1 IDs.
	operations := runtimeops.New()
	gitapi.Register(operations)
	ptySessions := execapi.NewPTYSessionManager()
	containers := containerapi.NewDefault(ptySessions)
	containers.Register(operations)
	registerVerify(operations, loadMachineConfig, httpServerVerifier(http.DefaultClient))

	// Runtime discovery and the capabilities endpoint must describe the same
	// machine operations. Do not maintain a second static capability map.
	machineCapabilities := func(ctx context.Context) map[string]any {
		caps := baseMachineCapabilities(runtime.GOOS)
		refreshLangPackStatus()
		langMu.Lock()
		for key, value := range langState {
			caps[key] = value.Status
		}
		langMu.Unlock()
		dockerReady := localDockerAvailable(ctx)
		caps["docker"] = dockerReady
		caps["docker.filesystem"] = dockerReady
		for key, value := range gitapi.Capabilities() {
			caps[key] = value
		}
		for key, value := range containers.Capabilities(ctx) {
			caps[key] = value
		}
		caps["operations"] = advertisedOperations(operations, caps)
		return caps
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/v1/auth/revoke", tokenRevokeHandler(tokenStore))
	mux.HandleFunc("/health", daemonHealthHandler(target, version, build))
	mux.HandleFunc("/v1/runtime", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		snap := runtimeinfo.Snapshot()
		caps := machineCapabilities(r.Context())
		response := map[string]any{
			"schema": "agentsam.runtime.v1",
			"runtime": map[string]any{
				"implementation": "agentsamd",
				"language":       "go",
				"version":        version,
				"go_version":     snap.GoVersion,
				"target":         target,
				"build":          build,
			},
			"system": map[string]any{
				"os":   runtime.GOOS,
				"arch": runtime.GOARCH,
				"cpus": runtime.NumCPU(),
			},
			"capabilities": caps,
			"status":       "online",
		}
		// Process identity is useful to a paired client, not a public health probe.
		w.Header().Set("Cache-Control", "no-store")
		if checkHeaderAuth(r) {
			response["process"] = daemonProcessInfo(startedAt)
		}
		writeJSON(w, http.StatusOK, response)
	})
	mux.HandleFunc("/v1/capabilities", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		caps := machineCapabilities(r.Context())
		// Preserve the dedicated iMessage permission probe on this endpoint.
		caps["imessage"] = messages.CapabilityState(r.Context())
		writeJSON(w, http.StatusOK, map[string]any{
			"schema":       "agentsam.runtime.v1",
			"capabilities": caps,
		})
	})
	mux.HandleFunc("/v1/language/packs", handleLanguagePacks)
	mux.HandleFunc("/v1/language/packs/install", authorizedLanguagePackInstall(checkHeaderAuth))
	mux.HandleFunc("/v1/apps/package", newAppPackageManager().handler(checkHeaderAuth))

	// Real exec/pty surfaces. Both require the local pairing token.
	mux.HandleFunc("/v1/exec", execapi.ExecHandler(checkHeaderAuth))
	mux.HandleFunc("/v1/pty", execapi.PersistentPTYHandler(checkQueryAuth, ptySessions))
	mux.Handle("/v1/pty/sessions", execapi.PTYSessionsHandler(checkHeaderAuth, ptySessions))
	mux.Handle("/v1/pty/sessions/", execapi.PTYSessionsHandler(checkHeaderAuth, ptySessions))
	// Native machine filesystem. Paths use ordinary OS semantics; no workspace or project is required.
	mux.HandleFunc("/v1/proc", execapi.ProcHandler(checkHeaderAuth))
	mux.Handle("/v1/fs/", fsapi.Handler(checkHeaderAuth))
	// Git inspection runs the installed Git CLI in the explicitly requested OS directory.
	mux.Handle("/v1/git/", gitapi.Handler(checkHeaderAuth))
	// Generic canonical operation endpoint: POST {"operation": "<id>", "input": {...}}.
	mux.Handle("/v1/runtime/invoke", operations.Handler(checkHeaderAuth))
	// One-click pairing: the token is released only after an Allow on this computer.
	pairSvc := pairing.New(pairing.NativeApprover(), tokenStore.Token)
	mux.Handle("/v1/pair/request", pairSvc.Handler())
	// Native Docker engine API (container list/lifecycle and file browse/edit via archive endpoints).
	mux.Handle("/v1/docker/", dockerapi.Handler(checkHeaderAuth, dockerapi.LocalClient))

	mux.Handle("/v1/imessage/", imessage.Handler(messages, checkHeaderAuth))

	endpoint, err := runtimewire.ParseEndpoint(*listen, filepath.Join(filepath.Dir(tokenStore.Path()), "agentsamd.sock"))
	if err != nil {
		log.Fatalf("agentsamd: %v", err)
	}
	if *enableGRPC {
		host, _, err := net.SplitHostPort(*listen)
		if endpoint.Mode != "http" || err != nil || !net.ParseIP(host).IsLoopback() || *relayURL != "" || *relayTokenFile != "" {
			log.Fatal("agentsamd: --grpc requires an explicit loopback HTTP listener without a relay")
		}
	}
	if endpoint.Mode != "http" {
		if *relayURL != "" || *relayTokenFile != "" {
			log.Fatal("agentsamd: HTTP relay requires the existing HTTP listener; use SSH or the established TLS tunnel for RPC")
		}
		auth := runtimewire.AuthConfig{Mode: *wsAuth, TokenFile: *wsFile, TokenSHA256: *wsHash, SharedSecretFile: *wsSecret, Issuer: *wsIssuer, Audience: *wsAudience, ClockSkewSeconds: *wsSkew, PairingVerifier: tokenStore.Verify}
		if err := runRPCTransport(ctx, endpoint, auth, rpcSession(mux, operations, machineCapabilities, tokenStore.Token)); err != nil {
			log.Fatalf("agentsamd RPC: %v", err)
		}
		ptySessions.CloseAll()
		return
	}
	if *wsAuth != "" || *wsFile != "" || *wsHash != "" || *wsSecret != "" || *wsIssuer != "" || *wsAudience != "" {
		log.Fatal("agentsamd: WebSocket auth flags require a WebSocket or Unix RPC listener")
	}
	relaySupervisor := startRelaySupervisor(ctx, *listen, tokenStore.Token, *relayURL, *relayTokenFile)
	mux.HandleFunc("/v1/relay/status", relayStatusHandler(relaySupervisor, checkHeaderAuth))

	handler := corsMiddleware(mux)

	server := &http.Server{
		Addr:              *listen,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
	}

	if *enableGRPC {
		rpc := execapi.NewGRPCServer(ptySessions, tokenStore.Verify)
		defer rpc.Stop()
		protocols := new(http.Protocols)
		protocols.SetHTTP1(true)
		protocols.SetUnencryptedHTTP2(true)
		server.Protocols = protocols
		server.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.ProtoMajor == 2 && strings.HasPrefix(r.Header.Get("Content-Type"), "application/grpc") {
				rpc.ServeHTTP(w, r)
				return
			}
			handler.ServeHTTP(w, r)
		})
	}

	go func() {
		log.Printf("agentsamd listening on http://%s (agentsam.runtime.v1)", *listen)
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatal(err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop
	cancel()
	_ = server.Close()
	ptySessions.CloseAll()
	fmt.Fprintln(os.Stderr, "agentsamd stopped")
}

// corsMiddleware allows any HTTPS/HTTP origin to *read* responses — the
// pairing token, not Origin, is the actual security boundary (agentsamd is
// bound to 127.0.0.1 only; the threat model is a malicious page in another
// tab, and Origin allowlisting is trivially spoofable/unhelpful there
// compared to a token that page can't read).
func corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Headers", strings.Join([]string{tokenHeader, "Content-Type"}, ", "))
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Max-Age", "600")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("content-type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// localDockerAvailable probes the same local engine used by the Docker routes.
func localDockerAvailable(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	client, err := dockerapi.LocalClient()
	if err != nil {
		return false
	}
	defer client.CloseIdleConnections()
	version, err := client.Version(ctx)
	return err == nil && version != ""
}

// baseMachineCapabilities describes the native handlers mounted below and is
// shared by both discovery endpoints. PTY support must not imply Windows I/O.
func baseMachineCapabilities(goos string) map[string]any {
	unix := goos != "windows"
	return map[string]any{
		"exec":            true,
		"pty":             unix,
		"pty.sessions":    unix,
		"pty.io":          unix, // HTTP input, offset output and signal on PTY sessions
		"process.control": unix,
		"filesystem":      true,
		"process":         true,
		"ports":           false, // forwarding belongs to the terminal control plane
		"hash":            true,
		"inspect":         true,
	}
}

// advertisedOperations lists the canonical operations this machine can actually
// serve right now. An operation is advertised only when the capability behind it
// is ready, so clients never discover an ID that would fail on first use.
func advertisedOperations(registry *runtimeops.Registry, caps map[string]any) []string {
	available := []string{}
	for _, name := range registry.Names() {
		if strings.HasPrefix(name, "git.") && (caps["git"] != true || !gitapi.OperationAvailable(name)) {
			continue
		}
		if strings.HasPrefix(name, "container.") && caps["container"] != true {
			continue
		}
		available = append(available, name)
	}
	return available
}
