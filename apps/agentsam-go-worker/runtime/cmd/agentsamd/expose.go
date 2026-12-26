package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"regexp"
	"strings"
	"syscall"
	"time"
)

var errMachineCredentialRejected = errors.New("machine credential rejected")

var quickTunnelURL = regexp.MustCompile(`https://[a-z0-9-]+\.trycloudflare\.com`)

// parseTunnelURL finds the public address cloudflared prints for a quick tunnel.
func parseTunnelURL(line string) string { return quickTunnelURL.FindString(line) }

func loadMachineConfig() (*machineConfig, error) {
	return loadMachineConfigFor(os.Getenv("AGENTSAMD_CONNECTION_ID"))
}

// loadMachineConfigFor selects one pairing on this computer; empty selects
// the default connection mirrored to machine.json.
func loadMachineConfigFor(connectionID string) (*machineConfig, error) {
	path, err := machineConfigPath()
	if err == nil && connectionID != "" {
		path, err = connectionConfigPath(connectionID)
	}
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, errors.New("this machine is not paired yet — run `agentsamd pair` first")
	}
	cfg := &machineConfig{}
	if err := json.Unmarshal(raw, cfg); err != nil || cfg.Server == "" || cfg.Credential == "" || cfg.ConnectionID == "" || (connectionID != "" && connectionID != cfg.ConnectionID) {
		return nil, errors.New("machine.json is unreadable — pair this machine again")
	}
	return cfg, nil
}

// reportToServer sends a heartbeat. tunnel is omitted when nil-and-unset, sent
// as an address while a tunnel is up, and sent as JSON null once it stops.
func reportToServer(client *http.Client, cfg *machineConfig, tunnelURL string, clearTunnel bool) error {
	payload := map[string]any{}
	if tunnelURL != "" {
		payload["tunnel"] = map[string]any{"provider": "cloudflared", "publicUrl": tunnelURL}
	} else if clearTunnel {
		payload["tunnel"] = nil
	}
	out, status, err := postJSON(client, strings.TrimRight(cfg.Server, "/")+"/api/machines/report", cfg.Credential, payload)
	if err != nil {
		return err
	}
	if status != http.StatusOK {
		reason, _ := out["error"].(string)
		if status == http.StatusUnauthorized || status == http.StatusForbidden {
			return fmt.Errorf("%w: server rejected report (%d): %s", errMachineCredentialRejected, status, reason)
		}
		return fmt.Errorf("server rejected report (%d): %s", status, reason)
	}
	return nil
}

// quickTunnelConfig creates a dedicated config instead of inheriting the user's
// named-tunnel ingress rules. An explicit, valid empty YAML map works on all OSes.
func quickTunnelConfig() (string, error) {
	f, err := os.CreateTemp("", "agentsamd-quick-tunnel-*.yaml")
	if err != nil {
		return "", err
	}
	name := f.Name()
	_, writeErr := f.WriteString("{}\n")
	closeErr := f.Close()
	if writeErr != nil || closeErr != nil {
		_ = os.Remove(name)
		return "", errors.Join(writeErr, closeErr)
	}
	return name, nil
}

// waitTunnelHealthy requires actual daemon liveness, not merely an emitted URL.
// Never follow redirects or send credentials to this public endpoint.
func waitTunnelHealthy(ctx context.Context, client *http.Client, url string, retry time.Duration) error {
	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(url, "/")+"/health", nil)
		if err != nil {
			return err
		}
		res, err := client.Do(req)
		if err == nil {
			var health struct {
				OK      bool   `json:"ok"`
				Service string `json:"service"`
			}
			decoded := json.NewDecoder(io.LimitReader(res.Body, 16384)).Decode(&health)
			res.Body.Close()
			if res.StatusCode == http.StatusOK && decoded == nil && health.OK && health.Service == "agentsamd" {
				return nil
			}
		}
		timer := time.NewTimer(retry)
		select {
		case <-ctx.Done():
			timer.Stop()
			return fmt.Errorf("public daemon health was not verified: %w", ctx.Err())
		case <-timer.C:
		}
	}
}

// runExpose implements `agentsamd expose`: start a tunnel to this machine's
// daemon with the user's own cloudflared and tell the server where it is.
// No Cloudflare account is needed for quick tunnels; the address changes on restart.
func runExpose(args []string) int {
	fs := flag.NewFlagSet("expose", flag.ContinueOnError)
	listen := fs.String("listen", envOr("AGENTSAMD_LISTEN", "127.0.0.1:18765"), "local daemon address to expose")
	connection := fs.String("connection", os.Getenv("AGENTSAMD_CONNECTION_ID"), "connection id to expose (default: the default pairing)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	cfg, err := loadMachineConfigFor(*connection)
	if err != nil {
		fmt.Fprintln(os.Stderr, "agentsamd expose:", err)
		return 1
	}
	bin, err := exec.LookPath("cloudflared")
	if err != nil {
		fmt.Fprintln(os.Stderr, "agentsamd expose: cloudflared is not installed on this machine. Install it, or add your own tunnel address in Machines & Runtimes.")
		return 1
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	client := &http.Client{Timeout: 15 * time.Second}

	configPath, err := quickTunnelConfig()
	if err != nil {
		fmt.Fprintln(os.Stderr, "agentsamd expose: isolated tunnel config:", err)
		return 1
	}
	defer os.Remove(configPath)
	healthClient := &http.Client{Timeout: 4 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	cmd := exec.CommandContext(ctx, bin, "tunnel", "--config", configPath, "--no-autoupdate", "--url", "http://"+*listen)
	stderr, err := cmd.StderrPipe()
	if err != nil {
		fmt.Fprintln(os.Stderr, "agentsamd expose:", err)
		return 1
	}
	if err := cmd.Start(); err != nil {
		fmt.Fprintln(os.Stderr, "agentsamd expose:", err)
		return 1
	}
	urls := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(stderr)
		sent := false
		for sc.Scan() {
			if u := parseTunnelURL(sc.Text()); u != "" && !sent {
				sent = true
				urls <- u
			}
		}
	}()
	current := ""
	registered := false
	ticker := time.NewTicker(60 * time.Second)
	defer ticker.Stop()
	done := make(chan error, 1)
	probeBase, cancelProbe := context.WithCancel(ctx)
	defer cancelProbe()
	go func() {
		err := cmd.Wait()
		cancelProbe() // A dead tunnel cannot become ready.
		done <- err
	}()
	for {
		select {
		case u := <-urls:
			probeCtx, cancel := context.WithTimeout(probeBase, 45*time.Second)
			err := waitTunnelHealthy(probeCtx, healthClient, u, time.Second)
			cancel()
			if err != nil {
				fmt.Fprintln(os.Stderr, "agentsamd expose:", err, "— existing endpoint unchanged")
				interrupted := ctx.Err() != nil
				stop()
				<-done
				if interrupted {
					return 0
				}
				return 1
			}
			current = u
			fmt.Println("tunnel up:", u)
			if err := reportToServer(client, cfg, current, false); err != nil {
				fmt.Fprintln(os.Stderr, "agentsamd expose: report failed:", err)
				if errors.Is(err, errMachineCredentialRejected) {
					stop()
					<-done
					return 1
				}
			} else {
				registered = true
			}
		case <-ticker.C:
			if err := reportToServer(client, cfg, current, false); err != nil {
				fmt.Fprintln(os.Stderr, "agentsamd expose: heartbeat failed:", err)
				if errors.Is(err, errMachineCredentialRejected) {
					stop()
					<-done
					return 1
				}
			} else if current != "" {
				registered = true
			}
		case <-ctx.Done():
			<-done
			if registered {
				_ = reportToServer(client, cfg, "", true)
			}
			return 0
		case err := <-done:
			if registered {
				_ = reportToServer(client, cfg, "", true)
			}
			fmt.Fprintln(os.Stderr, "agentsamd expose: cloudflared exited:", err)
			return 1
		}
	}
}
