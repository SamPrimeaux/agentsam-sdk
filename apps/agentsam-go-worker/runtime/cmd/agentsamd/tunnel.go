package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/sshtunnel"
)

// runTunnel implements `agentsamd tunnel`: keep an SSH forward to a remote
// agentsamd alive (agentsam.runtime.v1 transport `ssh`).
//
//	agentsamd tunnel --target user@server [--local 127.0.0.1:28765] [--remote 127.0.0.1:18765] [-- <extra ssh args>]
func runTunnel(args []string) int {
	fs := flag.NewFlagSet("tunnel", flag.ContinueOnError)
	target := fs.String("target", "", "user@host or ssh_config alias of the machine running agentsamd (required)")
	local := fs.String("local", "127.0.0.1:28765", "local address the remote agentsamd is exposed on")
	remote := fs.String("remote", "127.0.0.1:18765", "agentsamd address as seen from the SSH server")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	sup, err := sshtunnel.New(sshtunnel.Config{
		Target: *target, Local: *local, Remote: *remote, ExtraArgs: fs.Args(),
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "agentsamd tunnel:", err)
		return 2
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		var last sshtunnel.Status
		for t := time.NewTicker(500 * time.Millisecond); ; <-t.C {
			if ctx.Err() != nil {
				return
			}
			if st := sup.Status(); st.State != last.State || st.Restarts != last.Restarts {
				fmt.Printf("tunnel %s -> %s: %s (restarts=%d) %s\n", *local, *target, st.State, st.Restarts, st.LastError)
				last = st
			}
		}
	}()
	_ = sup.Run(ctx)
	return 0
}
