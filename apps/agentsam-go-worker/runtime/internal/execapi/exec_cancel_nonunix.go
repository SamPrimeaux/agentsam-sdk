//go:build !unix

package execapi

import "os/exec"

// Keep CommandContext's parent-only cancellation on platforms without the
// POSIX process-group implementation. WaitDelay still bounds inherited pipes.
func configureCancellation(cmd *exec.Cmd) {}
