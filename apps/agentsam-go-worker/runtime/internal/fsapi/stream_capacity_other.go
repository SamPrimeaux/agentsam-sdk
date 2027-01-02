//go:build !darwin && !linux

package fsapi

import "errors"

const streamCreateSupported = false

func availableTransferBytes(path string) (uint64, error) {
	return 0, errors.New("binary transfer capacity unavailable")
}
