package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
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

	cmd := exec.CommandContext(ctx, bin, "tunnel", "--no-autoupdate", "--url", "http://"+*listen)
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
	ticker := time.NewTicker(60 * time.Second)
	defer ticker.Stop()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	for {
		select {
		case u := <-urls:
			current = u
			fmt.Println("tunnel up:", u)
			if err := reportToServer(client, cfg, current, false); err != nil {
				fmt.Fprintln(os.Stderr, "agentsamd expose: report failed:", err)
				if errors.Is(err, errMachineCredentialRejected) {
					stop()
					<-done
					return 1
				}
			}
		case <-ticker.C:
			if err := reportToServer(client, cfg, current, false); err != nil {
				fmt.Fprintln(os.Stderr, "agentsamd expose: heartbeat failed:", err)
				if errors.Is(err, errMachineCredentialRejected) {
					stop()
					<-done
					return 1
				}
			}
		case <-ctx.Done():
			<-done
			_ = reportToServer(client, cfg, "", true)
			return 0
		case err := <-done:
			_ = reportToServer(client, cfg, "", true)
			fmt.Fprintln(os.Stderr, "agentsamd expose: cloudflared exited:", err)
			return 1
		}
	}
}
