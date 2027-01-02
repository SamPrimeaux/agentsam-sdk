//go:build darwin || linux

package fsapi

import "golang.org/x/sys/unix"

const streamCreateSupported = true

func availableTransferBytes(path string) (uint64, error) {
	var stat unix.Statfs_t
	if err := unix.Statfs(path, &stat); err != nil {
		return 0, err
	}
	return uint64(stat.Bavail) * uint64(stat.Bsize), nil
}
