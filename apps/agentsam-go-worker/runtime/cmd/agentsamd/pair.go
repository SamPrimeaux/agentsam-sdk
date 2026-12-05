package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/localauth"
)

// machineConfig is what `agentsamd pair` saves. It is the daemon's own record
// of its account pairing; the credential is shown by the server only once.
type machineConfig struct {
	Server       string `json:"server"`
	ConnectionID string `json:"connectionId"`
	InstanceID   string `json:"instanceId"`
	Credential   string `json:"credential"`
	EndpointURL  string `json:"endpointUrl,omitempty"`
	RuntimeToken string `json:"-"`
}

func machineConfigPath() (string, error) {
	stateDir, err := localauth.Dir()
	if err != nil {
		return "", err
	}
	return filepath.Join(stateDir, "machine.json"), nil
}

// detectCapabilities reports which optional tools exist on this machine so the
// server can show what the machine can do. Detection only; nothing is started.
func detectCapabilities() map[string]any {
	tools := []string{}
	for _, name := range []string{"cloudflared", "ssh", "docker", "git"} {
		if _, err := exec.LookPath(name); err == nil {
			tools = append(tools, name)
		}
	}
	return map[string]any{"exec": true, "tools": tools}
}

func machineIdentity() map[string]any {
	host, _ := os.Hostname()
	shell := os.Getenv("SHELL")
	return map[string]any{"hostname": host, "platform": runtime.GOOS, "arch": runtime.GOARCH, "defaultShell": shell}
}

func postJSON(client *http.Client, target string, bearer string, payload any) (map[string]any, int, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, 0, err
	}
	req, err := http.NewRequest(http.MethodPost, target, bytes.NewReader(raw))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("content-type", "application/json")
	if bearer != "" {
		req.Header.Set("authorization", "Bearer "+bearer)
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	out := map[string]any{}
	_ = json.Unmarshal(body, &out)
	return out, res.StatusCode, nil
}

// pairMachine trades a one-time code for a credential and returns the config.
func pairMachine(client *http.Client, server, code, endpoint string) (*machineConfig, error) {
	base, err := url.Parse(strings.TrimRight(server, "/"))
	if err != nil || (base.Scheme != "https" && base.Scheme != "http") || base.Host == "" {
		return nil, errors.New("--server must be the http(s) address of your AgentSam Local Studio")
	}
	payload := machineIdentity()
	payload["code"] = strings.TrimSpace(code)
	payload["endpointUrl"] = endpoint
	payload["capabilities"] = detectCapabilities()
	out, status, err := postJSON(client, base.String()+"/api/machines/pair", "", payload)
	if err != nil {
		return nil, fmt.Errorf("could not reach %s: %w", base.Host, err)
	}
	if status != http.StatusCreated {
		reason, _ := out["error"].(string)
		if reason == "machine_code_invalid_or_used" {
			return nil, errors.New("that pairing code is invalid, already used, or expired — create a new one in Machines & Runtimes")
		}
		return nil, fmt.Errorf("pairing failed (%d): %s", status, reason)
	}
	cfg := &machineConfig{Server: base.String()}
	cfg.ConnectionID, _ = out["connectionId"].(string)
	cfg.InstanceID, _ = out["instanceId"].(string)
	cfg.Credential, _ = out["credential"].(string)
	cfg.EndpointURL, _ = out["endpointUrl"].(string)
	cfg.RuntimeToken, _ = out["runtimeToken"].(string)
	if cfg.Credential == "" || cfg.ConnectionID == "" || len(cfg.RuntimeToken) != 64 {
		return nil, errors.New("pairing response was incomplete")
	}
	return cfg, nil
}

func saveMachineConfig(cfg *machineConfig) (string, error) {
	path, err := machineConfigPath()
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return "", err
	}
	raw, _ := json.MarshalIndent(cfg, "", "  ")
	return path, os.WriteFile(path, raw, 0o600)
}

// runPair implements `agentsamd pair --server <url> --code <code>`.
func runPair(args []string) int {
	fs := flag.NewFlagSet("pair", flag.ContinueOnError)
	server := fs.String("server", "", "address of your AgentSam Local Studio, e.g. http://127.0.0.1:3000 (required)")
	code := fs.String("code", "", "one-time pairing code from Settings → Machines & Runtimes (required)")
	endpoint := fs.String("endpoint", "http://"+envOr("AGENTSAMD_LISTEN", "127.0.0.1:18765"), "address Local Studio uses to reach this daemon")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *server == "" || *code == "" {
		fmt.Fprintln(os.Stderr, "agentsamd pair: --server and --code are required")
		return 2
	}
	cfg, err := pairMachine(&http.Client{Timeout: 20 * time.Second}, *server, *code, *endpoint)
	if err != nil {
		fmt.Fprintln(os.Stderr, "agentsamd pair:", err)
		return 1
	}
	path, err := saveMachineConfig(cfg)
	if err != nil {
		fmt.Fprintln(os.Stderr, "agentsamd pair: paired, but could not save credentials:", err)
		return 1
	}
	if err := localauth.StoreToken(cfg.RuntimeToken); err != nil {
		_ = os.Remove(path)
		fmt.Fprintln(os.Stderr, "agentsamd pair: could not install the runtime token:", err)
		return 1
	}
	fmt.Printf("Paired. Machine credentials saved to %s\nThe running daemon will use the new token on its next request; restart `agentsamd expose` if it is already running.\n", path)
	return 0
}
