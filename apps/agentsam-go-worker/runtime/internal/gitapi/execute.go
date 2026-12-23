package gitapi

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"log"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	defaultExecTimeout = 60 * time.Second
	networkExecTimeout = 5 * time.Minute
	maxExecTimeout     = time.Hour
	defaultExecOutput  = 8 << 20
	maxExecOutput      = 64 << 20
	maxExecArgs        = 512
	maxExecArgBytes    = 256 << 10
	maxExecStdin       = 8 << 20
)

var subcommandPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,63}$`)

// ExecuteResult is the evidence returned for one native Git execution.
type ExecuteResult struct {
	ExecutionID     string   `json:"executionId"`
	Command         string   `json:"command"`
	Classes         []string `json:"classes"`
	ExitCode        int      `json:"exitCode"`
	Stdout          string   `json:"stdout"`
	Stderr          string   `json:"stderr"`
	StdoutEncoding  string   `json:"stdoutEncoding"`
	StdoutTruncated bool     `json:"stdoutTruncated"`
	StderrTruncated bool     `json:"stderrTruncated"`
	DurationMs      int64    `json:"durationMs"`
	Cancelled       bool     `json:"cancelled"`
	TimedOut        bool     `json:"timedOut"`
}

func newExecutionID() string {
	b := make([]byte, 10)
	_, _ = rand.Read(b)
	return "gx_" + hex.EncodeToString(b)
}

var (
	knownMu      sync.Mutex
	knownAt      time.Time
	knownCommand map[string]bool
)

// installedCommands returns built-in and external (git-*) commands, cached briefly.
func installedCommands(ctx context.Context) map[string]bool {
	knownMu.Lock()
	defer knownMu.Unlock()
	if knownCommand != nil && time.Since(knownAt) < time.Minute {
		return knownCommand
	}
	out := map[string]bool{}
	if raw, err := runGitContext(ctx, "", []string{"--list-cmds=main,others,builtins"}, maxStatusBytes, false); err == nil {
		for _, name := range strings.Fields(string(raw)) {
			out[name] = true
		}
	}
	knownCommand, knownAt = out, time.Now()
	return out
}

func configValue(ctx context.Context, cwd, key string) string {
	raw, err := runGitContext(ctx, cwd, []string{"config", "--get", key}, 64<<10, true)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}

// planExecution validates argv and classifies it without running anything.
func planExecution(ctx context.Context, cwd string, args []string) (classification, error) {
	if len(args) == 0 {
		return classification{}, gitErr("git_args_invalid", "args must start with a Git subcommand", 400)
	}
	if len(args) > maxExecArgs {
		return classification{}, gitErr("git_args_invalid", "too many arguments", 400)
	}
	total := 0
	for _, arg := range args {
		total += len(arg)
		if strings.ContainsRune(arg, 0) {
			return classification{}, gitErr("git_args_invalid", "arguments cannot contain NUL", 400)
		}
	}
	if total > maxExecArgBytes {
		return classification{}, gitErr("git_args_invalid", "arguments are too large", 400)
	}
	if len(args) == 1 && args[0] == "--version" {
		return classification{Subcommand: "version", Classes: []string{classRead}}, nil
	}
	sub := args[0]
	if strings.HasPrefix(sub, "-") {
		return classification{}, gitErr("git_global_option_denied", "pass a Git subcommand first: cwd selects the repository, and global options such as -c, -C, --git-dir, --work-tree and --exec-path are not accepted", 400)
	}
	if !subcommandPattern.MatchString(sub) {
		return classification{}, gitErr("git_args_invalid", "args[0] is not a valid Git subcommand", 400)
	}
	alias := ""
	if !installedCommands(ctx)[sub] {
		alias = configValue(ctx, cwd, "alias."+sub)
		if alias == "" {
			return classification{}, gitErr("git_command_unknown", fmt.Sprintf("git %s is not an installed Git command or alias", sub), 400)
		}
	}
	return classify(args, alias), nil
}

func clampTimeout(requestedMs int, classes []string) time.Duration {
	if requestedMs > 0 {
		return min(time.Duration(requestedMs)*time.Millisecond, maxExecTimeout)
	}
	if contains(classes, classNetwork) {
		return networkExecTimeout
	}
	return defaultExecTimeout
}

// execute runs one native Git command: argv only, no shell, repository selected by cwd.
//
// Trust model: Git itself runs repository hooks, filters and credential helpers,
// so callers must hold the same authority as terminal.execute. The policy here
// does not replace that authorization. It keeps argv honest (no global options,
// no hidden shell aliases), keeps Git from waiting on a person, makes
// code-running forms opt in, and reports what each invocation can do.
func execute(ctx context.Context, in opInput) (any, error) {
	cwd, err := resolveCWD(in.CWD)
	if err != nil {
		return nil, gitErr("git_cwd_invalid", err.Error(), 400)
	}
	plan, err := planExecution(ctx, cwd, in.Args)
	if err != nil {
		return nil, err
	}
	if in.Interactive || plan.NeedsTerminal != "" {
		reason := plan.NeedsTerminal
		if reason == "" {
			reason = "interactive Git needs a terminal"
		}
		return nil, gitErr("git_requires_terminal", reason+"; open terminal.sessions.create and run it there", 409)
	}
	if contains(plan.Classes, classExecutesCode) && !in.AllowCodeExecution {
		return nil, gitErr("git_code_execution_not_allowed", plan.CodeReason+"; repeat the request with allowCodeExecution: true if that is intended", 403)
	}
	if len(in.Stdin) > maxExecStdin {
		return nil, gitErr("git_stdin_too_large", "stdin exceeds 8 MiB", 413)
	}
	limit := defaultExecOutput
	if in.MaxOutputBytes > 0 {
		limit = min(in.MaxOutputBytes, maxExecOutput)
	}
	id := newExecutionID()
	run, err := runProcess(ctx, cwd, in.Args, in.Stdin, limit, clampTimeout(in.TimeoutMs, plan.Classes))
	if err != nil {
		return nil, err
	}
	result := ExecuteResult{
		ExecutionID: id, Command: plan.Subcommand, Classes: plan.Classes, ExitCode: run.ExitCode,
		Stderr: strings.ToValidUTF8(string(run.Stderr), "\uFFFD"), StdoutEncoding: "utf8",
		StdoutTruncated: run.StdoutTruncated, StderrTruncated: run.StderrTruncated,
		DurationMs: run.Duration.Milliseconds(), Cancelled: run.Cancelled, TimedOut: run.TimedOut,
	}
	switch {
	case in.Encoding == "base64":
		result.Stdout, result.StdoutEncoding = base64.StdEncoding.EncodeToString(run.Stdout), "base64"
	case utf8.Valid(run.Stdout):
		result.Stdout = string(run.Stdout)
	default:
		result.Stdout, result.StdoutEncoding = strings.ToValidUTF8(string(run.Stdout), "\uFFFD"), "utf8-lossy"
	}
	log.Printf("agentsamd: git.execute id=%s command=%s classes=%v exit=%d duration=%dms", id, plan.Subcommand, plan.Classes, run.ExitCode, result.DurationMs)
	return result, nil
}
