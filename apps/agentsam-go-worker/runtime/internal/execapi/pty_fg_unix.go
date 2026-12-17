//go:build !windows

package execapi

import (
	"errors"
	"os"
	"syscall"
	"unsafe"
)

// signalForeground delivers sig to the terminal's foreground process group,
// which is what Ctrl-C does. The shell itself ignores SIGINT while a program
// is running in front of it, so signalling only the shell pid is a no-op for
// the program the caller actually wants to interrupt.
func signalForeground(master *os.File, sig syscall.Signal) error {
	if master == nil {
		return errors.New("no_terminal")
	}
	var pgrp int32
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, master.Fd(), uintptr(syscall.TIOCGPGRP), uintptr(unsafe.Pointer(&pgrp)))
	if errno != 0 {
		return errno
	}
	if pgrp <= 1 {
		return errors.New("no_foreground_group")
	}
	return syscall.Kill(-int(pgrp), sig)
}
