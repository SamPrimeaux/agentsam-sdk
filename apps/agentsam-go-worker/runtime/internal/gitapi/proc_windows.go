//go:build windows

package gitapi

import "os/exec"

func setProcessGroup(cmd *exec.Cmd) {}
