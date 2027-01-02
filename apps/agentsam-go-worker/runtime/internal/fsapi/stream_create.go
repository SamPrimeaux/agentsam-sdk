package fsapi

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Binary creation is part of the existing authenticated filesystem create
// operation. The model/JSON control plane never carries the original bytes.
func createBinary(w http.ResponseWriter, r *http.Request) {
	if !streamCreateSupported {
		fail(w, 501, "binary_create_unavailable", "binary create is not supported on this machine")
		return
	}
	q := r.URL.Query()
	size, err := strconv.ParseInt(q.Get("bytes"), 10, 64)
	want := strings.ToLower(q.Get("sha256"))
	decoded, hashErr := hex.DecodeString(want)
	if err != nil || size < 0 || size == math.MaxInt64 || hashErr != nil || len(decoded) != sha256.Size ||
		(r.ContentLength >= 0 && r.ContentLength != size) || strings.TrimSpace(q.Get("path")) == "" {
		fail(w, 400, "binary_create_invalid", "path, declared bytes and valid SHA-256 are required")
		return
	}
	path, err := resolvePath(q.Get("path"), q.Get("base"))
	if err != nil {
		fail(w, 400, "filesystem_path_invalid", err.Error())
		return
	}
	receipt := func(created bool) {
		status := http.StatusOK
		if created {
			status = http.StatusCreated
		}
		writeJSON(w, status, map[string]any{"ok": true, "path": path, "bytes": size, "sha256": want, "created": created})
	}
	// A lost response may be retried safely. Never follow a destination symlink
	// or replace an existing file, even when its name is identical.
	existing := func() bool {
		info, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			return false
		}
		if err == nil && info.Mode().IsRegular() && info.Size() == size {
			sum, n, hashErr := hashFile(path)
			if hashErr == nil && n == size && sum == want {
				receipt(false)
				return true
			}
		}
		fail(w, 409, "binary_create_conflict", "destination exists or cannot be verified")
		return true
	}
	if existing() {
		return
	}
	dir := filepath.Dir(path)
	free, err := availableTransferBytes(dir)
	if err != nil {
		fail(w, 503, "transfer_capacity_unavailable", "could not determine available destination capacity")
		return
	}
	if uint64(size) > free {
		fail(w, 507, "transfer_insufficient_storage", "destination has insufficient free space")
		return
	}
	temp, err := os.CreateTemp(dir, ".agentsamd-transfer-*")
	if err != nil {
		status, code := statusFor(err)
		fail(w, status, code, err.Error())
		return
	}
	defer os.Remove(temp.Name())
	defer temp.Close()
	// CreateTemp has private 0600 permissions. Only one bounded buffer is
	// required regardless of resource size. Verify the complete stream before
	// exposing a destination name; never persist a partial original.
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(temp, hash), io.LimitReader(r.Body, size+1))
	if err != nil || r.Context().Err() != nil {
		fail(w, 500, "binary_create_interrupted", "binary transfer did not complete")
		return
	}
	if n != size || hex.EncodeToString(hash.Sum(nil)) != want {
		fail(w, 409, "binary_create_integrity_mismatch", "size or digest did not match the declared original")
		return
	}
	if err := temp.Sync(); err != nil {
		fail(w, 507, "binary_create_sync_failed", "could not persist the verified bytes")
		return
	}
	if err := temp.Close(); err != nil {
		fail(w, 500, "binary_create_close_failed", "could not close the verified bytes")
		return
	}
	if r.Context().Err() != nil {
		fail(w, 409, "binary_create_interrupted", "binary transfer was cancelled")
		return
	}
	// Hard link is atomic and refuses an existing destination. Filesystems
	// lacking this operation fail explicitly instead of using unsafe overwrite.
	if err := os.Link(temp.Name(), path); err != nil {
		if errors.Is(err, os.ErrExist) && existing() {
			return
		}
		fail(w, 409, "binary_create_commit_failed", "could not commit without overwriting the destination")
		return
	}
	receipt(true)
}
