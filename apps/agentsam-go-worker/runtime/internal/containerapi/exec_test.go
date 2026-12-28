package containerapi

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestRunExecReportsExitCodeAndOutput(t *testing.T) {
	res, err := runExec(context.Background(), []string{"/bin/sh", "-c", "echo out; echo err >&2; exit 3"}, time.Second*5)
	if err != nil || res.ExitCode != 3 || res.Stdout != "out\n" || res.Stderr != "err\n" || res.TimedOut {
		t.Fatalf("unexpected %+v %v", res, err)
	}
}

func TestRunExecBoundsTimeAndOutput(t *testing.T) {
	res, err := runExec(context.Background(), []string{"/bin/sleep", "5"}, 100*time.Millisecond)
	if err != nil || !res.TimedOut || res.ExitCode != -1 {
		t.Fatalf("unexpected %+v %v", res, err)
	}
	big := &capped{}
	big.Write([]byte(strings.Repeat("x", maxExecOutput+10)))
	if !big.truncated || big.buf.Len() != maxExecOutput {
		t.Fatalf("output not capped: %d", big.buf.Len())
	}
}

func TestValidCommand(t *testing.T) {
	for _, bad := range [][]string{nil, {""}, {"-it"}, {"ls", "a\x00"}} {
		if validCommand(bad) == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
	if err := validCommand([]string{"ls", "-la"}); err != nil {
		t.Fatal(err)
	}
}
