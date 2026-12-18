package gitapi

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"
	"time"
)

// cappedBuffer keeps at most limit bytes and silently drains the rest, so Git
// never blocks on a full pipe and a large result is truncated, not failed.
type cappedBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	room := c.limit - c.buf.Len()
	if room > 0 {
		n := min(room, len(p))
		c.buf.Write(p[:n])
		if n < len(p) {
			c.truncated = true
		}
	} else if len(p) > 0 {
		c.truncated = true
	}
	return len(p), nil
}

type procResult struct {
	Stdout, Stderr  []byte
	StdoutTruncated bool
	StderrTruncated bool
	ExitCode        int
	TimedOut        bool
	Cancelled       bool
	Duration        time.Duration
}

// Variables that would silently redirect Git away from the directory the caller selected.
var repositoryOverrides = map[string]bool{
	"GIT_DIR": true, "GIT_WORK_TREE": true, "GIT_INDEX_FILE": true, "GIT_COMMON_DIR": true,
	"GIT_OBJECT_DIRECTORY": true, "GIT_ALTERNATE_OBJECT_DIRECTORIES": true, "GIT_NAMESPACE": true, "GIT_PREFIX": true,
}

// Variables forced so Git can never wait on a human.
var noninteractiveEnv = []string{
	"GIT_TERMINAL_PROMPT=0", "GIT_PAGER=cat", "PAGER=cat", "GIT_EDITOR=true",
	"GIT_SEQUENCE_EDITOR=true", "GIT_MERGE_AUTOEDIT=no", "GCM_INTERACTIVE=never",
}

func gitEnv() []string {
	forced := map[string]bool{}
	for _, kv := range noninteractiveEnv {
		name, _, _ := strings.Cut(kv, "=")
		forced[name] = true
	}
	base := os.Environ()
	out := make([]string, 0, len(base)+len(noninteractiveEnv))
	for _, kv := range base {
		name, _, _ := strings.Cut(kv, "=")
		if repositoryOverrides[name] || forced[name] {
			continue
		}
		out = append(out, kv)
	}
	return append(out, noninteractiveEnv...)
}

// runProcess runs Git without a shell. A non-zero exit is reported in the
// result, not as an error; only failing to start Git returns an error.
func runProcess(parent context.Context, cwd string, args []string, stdin string, limit int, timeout time.Duration) (procResult, error) {
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = cwd
	cmd.Env = gitEnv()
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	setProcessGroup(cmd)
	cmd.WaitDelay = 2 * time.Second
	stdout, stderr := &cappedBuffer{limit: limit}, &cappedBuffer{limit: limit}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	started := time.Now()
	err := cmd.Run()
	result := procResult{
		Stdout: stdout.buf.Bytes(), Stderr: stderr.buf.Bytes(),
		StdoutTruncated: stdout.truncated, StderrTruncated: stderr.truncated,
		Duration: time.Since(started),
	}
	if errors.Is(err, exec.ErrNotFound) {
		return result, gitErr("git_unavailable", "Git is not installed or is not available to agentsamd.", 503)
	}
	result.Cancelled = parent.Err() != nil
	result.TimedOut = !result.Cancelled && errors.Is(ctx.Err(), context.DeadlineExceeded)
	var exit *exec.ExitError
	switch {
	case err == nil:
	case errors.As(err, &exit):
		result.ExitCode = exit.ExitCode()
	case result.Cancelled || result.TimedOut:
		result.ExitCode = -1
	default:
		return result, gitErr("git_start_failed", err.Error(), 500)
	}
	return result, nil
}
