//go:build windows

package execapi

import (
	"errors"
	"os"
	"syscall"
)

func signalForeground(*os.File, syscall.Signal) error {
	return errors.New("foreground_signal_unsupported")
}
