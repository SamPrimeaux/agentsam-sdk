//go:build unix

package execapi

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
)

// Each non-PTY command has a dedicated process group. On cancellation, kill
// the group, not just its leader: ordinary descendants must not continue a
// cancelled command or keep captured pipes open. This is lifecycle control,
// not isolation: a process may deliberately leave the group (e.g. setsid).
func configureCancellation(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return err
	}
}
