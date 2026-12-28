package containerapi

import (
	"bytes"
	"context"
	"errors"
	"os/exec"
	"strings"
	"time"
)

const maxExecOutput = 64 << 10

type execResult struct {
	ExitCode  int
	Stdout    string
	Stderr    string
	Truncated bool
	TimedOut  bool
}

// capped keeps the first maxExecOutput bytes and drops the rest, so a noisy
// command cannot exhaust the daemon's memory.
type capped struct {
	buf       bytes.Buffer
	truncated bool
}

func (c *capped) Write(p []byte) (int, error) {
	if room := maxExecOutput - c.buf.Len(); len(p) > room {
		c.truncated = true
		c.buf.Write(p[:max(room, 0)])
	} else {
		c.buf.Write(p)
	}
	return len(p), nil
}

func validCommand(command []string) error {
	if len(command) == 0 || strings.TrimSpace(command[0]) == "" || strings.HasPrefix(command[0], "-") {
		return errors.New("command must be a non-empty argument list, for example [\"ls\", \"-la\"]")
	}
	for _, arg := range command {
		if strings.ContainsRune(arg, 0) {
			return errors.New("command arguments cannot contain NUL bytes")
		}
	}
	return nil
}

func execTimeout(ms int) time.Duration {
	if ms <= 0 {
		return 60 * time.Second
	}
	return min(time.Duration(ms)*time.Millisecond, 10*time.Minute)
}

// runExec reports a non-zero exit as a result. Only a failure to run is an error.
func runExec(ctx context.Context, argv []string, timeout time.Duration) (execResult, error) {
	if len(argv) == 0 || argv[0] == "" {
		return execResult{}, errors.New("container CLI is not installed")
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Env = cliEnv()
	var stdout, stderr capped
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	cmd.WaitDelay = 2 * time.Second
	err := cmd.Run()
	res := execResult{Stdout: stdout.buf.String(), Stderr: stderr.buf.String(),
		Truncated: stdout.truncated || stderr.truncated,
		TimedOut:  errors.Is(ctx.Err(), context.DeadlineExceeded)}
	var exit *exec.ExitError
	switch {
	case res.TimedOut:
		res.ExitCode = -1
	case errors.As(err, &exit):
		res.ExitCode = exit.ExitCode()
	case err != nil:
		return res, err
	}
	return res, nil
}
