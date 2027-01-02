// Package fsapi exposes agentsamd's native machine filesystem.
//
// Paths are ordinary operating-system paths. The daemon does not require a
// project, workspace registration, worktree, or workspace-root claim. Relative
// paths resolve against the caller's optional base directory (default: home);
// absolute paths and parent traversal retain normal OS semantics. The pairing
// token authenticates the caller and the OS user running agentsamd determines
// the actual read/write permissions.
package fsapi

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	maxRequestBytes = 40 << 20
	maxWriteBytes   = 32 << 20
	defaultReadSize = 32 << 20
	maxReadSize     = 128 << 20
	defaultEntries  = 500
	maxEntries      = 5000
	maxDepth        = 10
)

type AuthChecker func(*http.Request) bool

type apiError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type errorEnvelope struct {
	OK    bool     `json:"ok"`
	Error apiError `json:"error"`
}

type fileEntry struct {
	Path        string `json:"path"`
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Bytes       int64  `json:"bytes"`
	Mode        string `json:"mode"`
	ModifiedAt  string `json:"modified_at"`
	IsSymlink   bool   `json:"is_symlink"`
	Target      string `json:"target,omitempty"`
	ContentHash string `json:"content_hash,omitempty"`
}

type writeRequest struct {
	Path           string `json:"path"`
	Base           string `json:"base,omitempty"`
	Content        string `json:"content"`
	Encoding       string `json:"encoding,omitempty"`
	ExpectedSHA256 string `json:"expected_sha256,omitempty"`
	Overwrite      bool   `json:"overwrite,omitempty"`
	Mode           uint32 `json:"mode,omitempty"`
}

type pathRequest struct {
	Path           string `json:"path"`
	Base           string `json:"base,omitempty"`
	ExpectedSHA256 string `json:"expected_sha256,omitempty"`
	Recursive      bool   `json:"recursive,omitempty"`
	Overwrite      bool   `json:"overwrite,omitempty"`
	Mode           uint32 `json:"mode,omitempty"`
}

type patchRequest struct {
	Path           string `json:"path"`
	Base           string `json:"base,omitempty"`
	ExpectedSHA256 string `json:"expected_sha256"`
	OldText        string `json:"old_text"`
	NewText        string `json:"new_text"`
}

func Handler(checkAuth AuthChecker) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/fs/capabilities", func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, checkAuth, http.MethodGet) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"schema":             "agentsam.machine-fs.v1",
			"engine":             "agentsamd-go-fs-v1",
			"operations":         []string{"list", "read", "stat", "hash", "write", "create", "patch", "rename", "remove", "mkdir", "search"},
			"path_model":         "operating_system",
			"workspace_required": false,
			"symlink_policy":     "operating_system",
			"permissions":        "daemon_process_user",
			"binary_create":      streamCreateSupported,
		})
	})
	mux.HandleFunc("/v1/fs/list", listHandler(checkAuth))
	mux.HandleFunc("/v1/fs/stat", statHandler(checkAuth))
	mux.HandleFunc("/v1/fs/read", readHandler(checkAuth))
	mux.HandleFunc("/v1/fs/preview", previewHandler(checkAuth))
	mux.HandleFunc("/v1/fs/hash", hashHandler(checkAuth))
	mux.HandleFunc("/v1/fs/write", writeHandler(checkAuth))
	mux.HandleFunc("/v1/fs/create", createHandler(checkAuth))
	mux.HandleFunc("/v1/fs/patch", patchHandler(checkAuth))
	mux.HandleFunc("/v1/fs/mkdir", mkdirHandler(checkAuth))
	mux.HandleFunc("/v1/fs/rename", renameHandler(checkAuth))
	mux.HandleFunc("/v1/fs/remove", removeHandler(checkAuth))
	mux.HandleFunc("/v1/fs/search", searchHandler(checkAuth))
	return mux
}

func method(w http.ResponseWriter, r *http.Request, checkAuth AuthChecker, allowed string) bool {
	if checkAuth == nil || !checkAuth(r) {
		fail(w, http.StatusUnauthorized, "auth_required", "missing or invalid agentsamd pairing token")
		return false
	}
	if r.Method != allowed {
		w.Header().Set("Allow", allowed)
		fail(w, http.StatusMethodNotAllowed, "unsupported_operation", "method not allowed")
		return false
	}
	return true
}

func fail(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, errorEnvelope{OK: false, Error: apiError{Code: code, Message: message}})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("content-type", "application/json; charset=utf-8")
	w.Header().Set("cache-control", "no-store")
	w.Header().Set("x-content-type-options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func decodeBody(w http.ResponseWriter, r *http.Request, target any) bool {
	defer r.Body.Close()
	if err := json.NewDecoder(io.LimitReader(r.Body, maxRequestBytes)).Decode(target); err != nil {
		fail(w, http.StatusBadRequest, "input_invalid", "invalid JSON request body")
		return false
	}
	return true
}

// resolvePath intentionally does not confine a path to base. base is a
// convenience for relative paths, not a security boundary.
func resolvePath(raw, base string) (string, error) {
	raw = strings.TrimSpace(raw)
	base = strings.TrimSpace(base)
	if strings.ContainsRune(raw, 0) || strings.ContainsRune(base, 0) || len(raw) > 4096 || len(base) > 4096 {
		return "", errors.New("filesystem_path_invalid")
	}
	home, _ := os.UserHomeDir()
	if home == "" {
		home = string(filepath.Separator)
	}
	expandHome := func(value string) string {
		if value == "~" {
			return home
		}
		if strings.HasPrefix(value, "~/") || (runtime.GOOS == "windows" && strings.HasPrefix(value, "~\\")) {
			return filepath.Join(home, value[2:])
		}
		return value
	}
	if base == "" {
		base = home
	} else {
		base = expandHome(base)
	}
	if !filepath.IsAbs(base) {
		base = filepath.Join(home, base)
	}
	base, err := filepath.Abs(base)
	if err != nil {
		return "", err
	}
	if raw == "" {
		return filepath.Clean(base), nil
	}
	raw = expandHome(raw)
	if !filepath.IsAbs(raw) {
		raw = filepath.Join(base, raw)
	}
	return filepath.Clean(raw), nil
}

// resolveWritePath follows an existing symlink as ordinary file writes do,
// while still allowing a new leaf beneath a symlinked parent directory.
func resolveWritePath(raw, base string) (string, error) {
	path, err := resolvePath(raw, base)
	if err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err == nil {
		return resolved, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	parent, parentErr := filepath.EvalSymlinks(filepath.Dir(path))
	if parentErr == nil {
		return filepath.Join(parent, filepath.Base(path)), nil
	}
	return path, nil
}

func queryPath(r *http.Request) (string, error) {
	return resolvePath(r.URL.Query().Get("path"), r.URL.Query().Get("base"))
}

func statusFor(err error) (int, string) {
	switch {
	case errors.Is(err, os.ErrNotExist):
		return http.StatusNotFound, "filesystem_not_found"
	case errors.Is(err, os.ErrPermission):
		return http.StatusForbidden, "filesystem_permission_denied"
	case errors.Is(err, os.ErrExist):
		return http.StatusConflict, "filesystem_already_exists"
	case errors.Is(err, os.ErrInvalid):
		return http.StatusBadRequest, "filesystem_path_invalid"
	default:
		return http.StatusInternalServerError, "filesystem_operation_failed"
	}
}

func listHandler(checkAuth AuthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, checkAuth, http.MethodGet) {
			return
		}
		root, err := queryPath(r)
		if err != nil {
			fail(w, 400, "filesystem_path_invalid", err.Error())
			return
		}
		info, err := os.Stat(root)
		if err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		if !info.IsDir() {
			fail(w, 400, "filesystem_not_directory", "path is not a directory")
			return
		}
		depth := intQuery(r, "depth", 1, 0, maxDepth)
		limit := intQuery(r, "limit", defaultEntries, 1, maxEntries)
		entries := make([]fileEntry, 0, min(limit, 128))
		truncated := false
		var walk func(string, int) error
		walk = func(dir string, level int) error {
			items, readErr := os.ReadDir(dir)
			if readErr != nil {
				return readErr
			}
			sort.Slice(items, func(i, j int) bool { return strings.ToLower(items[i].Name()) < strings.ToLower(items[j].Name()) })
			for _, item := range items {
				if len(entries) >= limit {
					truncated = true
					return nil
				}
				full := filepath.Join(dir, item.Name())
				entry, entryErr := describe(full)
				if entryErr != nil {
					continue
				}
				if r.URL.Query().Get("hash") == "1" && entry.Kind == "file" {
					if sum, _, hashErr := hashFile(full); hashErr == nil {
						entry.ContentHash = sum
					}
				}
				entries = append(entries, entry)
				// Symlink directories are listed but never recursively traversed.
				if entry.Kind == "directory" && level < depth {
					if err := walk(full, level+1); err != nil {
						return err
					}
					if truncated {
						return nil
					}
				}
			}
			return nil
		}
		if err := walk(root, 1); err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "root": root, "entries": entries, "depth": depth, "limit": limit, "truncated": truncated})
	}
}

func describe(path string) (fileEntry, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return fileEntry{}, err
	}
	kind := "file"
	if info.IsDir() {
		kind = "directory"
	}
	isLink := info.Mode()&os.ModeSymlink != 0
	target := ""
	if isLink {
		kind = "symlink"
		if resolved, linkErr := os.Readlink(path); linkErr == nil {
			target = resolved
		}
	}
	return fileEntry{
		Path: path, Name: info.Name(), Kind: kind, Bytes: info.Size(),
		Mode: info.Mode().String(), ModifiedAt: info.ModTime().UTC().Format("2006-01-02T15:04:05.999999999Z07:00"),
		IsSymlink: isLink, Target: target,
	}, nil
}

func statHandler(checkAuth AuthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, checkAuth, http.MethodGet) {
			return
		}
		path, err := queryPath(r)
		if err != nil {
			fail(w, 400, "filesystem_path_invalid", err.Error())
			return
		}
		entry, err := describe(path)
		if err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		if entry.Kind == "symlink" {
			if target, targetErr := os.Stat(path); targetErr == nil {
				entry.Bytes = target.Size()
				if target.IsDir() {
					entry.Kind = "symlink_directory"
				} else {
					entry.Kind = "symlink_file"
				}
			}
		}
		if entry.Kind == "file" {
			if sum, _, hashErr := hashFile(path); hashErr == nil {
				entry.ContentHash = sum
			}
		}
		writeJSON(w, 200, map[string]any{"ok": true, "entry": entry})
	}
}

func readHandler(checkAuth AuthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, checkAuth, http.MethodGet) {
			return
		}
		path, err := queryPath(r)
		if err != nil {
			fail(w, 400, "filesystem_path_invalid", err.Error())
			return
		}
		info, err := os.Stat(path)
		if err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		if !info.Mode().IsRegular() {
			fail(w, 400, "filesystem_not_file", "path is not a regular file")
			return
		}
		maxBytes := intQuery(r, "max_bytes", defaultReadSize, 1, maxReadSize)
		if info.Size() > int64(maxBytes) {
			fail(w, 413, "filesystem_file_too_large", "file exceeds the requested read limit")
			return
		}
		data, err := os.ReadFile(path)
		if err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		sum := sha256.Sum256(data)
		encoding := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("encoding")))
		if encoding == "base64" {
			writeJSON(w, 200, map[string]any{"ok": true, "path": path, "encoding": "base64", "content": base64.StdEncoding.EncodeToString(data), "bytes": len(data), "sha256": hex.EncodeToString(sum[:]), "version": hex.EncodeToString(sum[:]), "mtime": info.ModTime().UnixMilli()})
			return
		}
		if encoding != "" && encoding != "text" {
			fail(w, 400, "filesystem_encoding_invalid", "encoding must be text or base64")
			return
		}
		if !utf8.Valid(data) {
			fail(w, 415, "filesystem_not_text", "file is not valid UTF-8; request encoding=base64 for binary content")
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "path": path, "encoding": "text", "content": string(data), "bytes": len(data), "sha256": hex.EncodeToString(sum[:]), "version": hex.EncodeToString(sum[:]), "mtime": info.ModTime().UnixMilli()})
	}
}

func previewHandler(checkAuth AuthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, checkAuth, http.MethodGet) {
			return
		}
		path, err := queryPath(r)
		if err != nil {
			fail(w, 400, "filesystem_path_invalid", err.Error())
			return
		}
		file, err := os.Open(path)
		if err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		if !info.Mode().IsRegular() {
			fail(w, 400, "filesystem_not_file", "path is not a regular file")
			return
		}
		if info.Size() > 512<<20 {
			fail(w, 413, "filesystem_file_too_large", "preview exceeds the 512 MiB limit")
			return
		}
		mimeType := mime.TypeByExtension(filepath.Ext(path))
		if mimeType == "" {
			buffer := make([]byte, 512)
			n, _ := file.Read(buffer)
			mimeType = http.DetectContentType(buffer[:n])
			if _, err := file.Seek(0, io.SeekStart); err != nil {
				fail(w, 500, "filesystem_read_failed", err.Error())
				return
			}
		}
		sum, _, hashErr := hashFile(path)
		if hashErr != nil {
			status, code := statusFor(hashErr)
			fail(w, status, code, hashErr.Error())
			return
		}
		w.Header().Set("content-type", mimeType)
		w.Header().Set("cache-control", "no-store")
		w.Header().Set("content-disposition", "inline")
		w.Header().Set("x-content-type-options", "nosniff")
		w.Header().Set("x-file-version", sum)
		http.ServeContent(w, r, info.Name(), info.ModTime(), file)
	}
}

func hashHandler(checkAuth AuthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, checkAuth, http.MethodGet) {
			return
		}
		path, err := queryPath(r)
		if err != nil {
			fail(w, 400, "filesystem_path_invalid", err.Error())
			return
		}
		sum, size, err := hashFile(path)
		if err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "path": path, "sha256": sum, "bytes": size})
	}
}

func writeHandler(checkAuth AuthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, checkAuth, http.MethodPut) {
			return
		}
		var req writeRequest
		if !decodeBody(w, r, &req) {
			return
		}
		path, err := resolveWritePath(req.Path, req.Base)
		if err != nil {
			fail(w, 400, "filesystem_path_invalid", err.Error())
			return
		}
		data, err := decodeContent(req.Content, req.Encoding, maxWriteBytes)
		if err != nil {
			fail(w, 400, "filesystem_content_invalid", err.Error())
			return
		}
		current, statErr := os.Stat(path)
		exists := statErr == nil
		if statErr != nil && !errors.Is(statErr, os.ErrNotExist) {
			status, code := statusFor(statErr)
			fail(w, status, code, statErr.Error())
			return
		}
		if exists {
			if !current.Mode().IsRegular() {
				fail(w, 400, "filesystem_not_file", "write target is not a regular file")
				return
			}
			if req.ExpectedSHA256 != "" {
				sum, _, hashErr := hashFile(path)
				if hashErr != nil {
					status, code := statusFor(hashErr)
					fail(w, status, code, hashErr.Error())
					return
				}
				if !strings.EqualFold(sum, req.ExpectedSHA256) {
					fail(w, 409, "version_conflict", "file changed since it was read")
					return
				}
			} else if !req.Overwrite {
				fail(w, 409, "filesystem_already_exists", "existing file requires expected_sha256 or overwrite=true")
				return
			}
		} else if req.ExpectedSHA256 != "" {
			fail(w, 409, "version_conflict", "expected file no longer exists")
			return
		}
		mode := os.FileMode(0644)
		if exists {
			mode = current.Mode().Perm()
		} else if req.Mode != 0 {
			mode = os.FileMode(req.Mode).Perm()
		}
		if err := atomicWrite(path, data, mode); err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		sum := sha256.Sum256(data)
		writeJSON(w, 200, map[string]any{"ok": true, "path": path, "bytes": len(data), "sha256": hex.EncodeToString(sum[:]), "written": true})
	}
}

func createHandler(checkAuth AuthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, checkAuth, http.MethodPost) {
			return
		}
		if mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mediaType == "application/octet-stream" {
			createBinary(w, r)
			return
		}
		var req writeRequest
		if !decodeBody(w, r, &req) {
			return
		}
		path, err := resolvePath(req.Path, req.Base)
		if err != nil {
			fail(w, 400, "filesystem_path_invalid", err.Error())
			return
		}
		data, err := decodeContent(req.Content, req.Encoding, maxWriteBytes)
		if err != nil {
			fail(w, 400, "filesystem_content_invalid", err.Error())
			return
		}
		mode := os.FileMode(0644)
		if req.Mode != 0 {
			mode = os.FileMode(req.Mode).Perm()
		}
		file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
		if err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		_, writeErr := file.Write(data)
		closeErr := file.Close()
		if writeErr != nil {
			_ = os.Remove(path)
			fail(w, 500, "filesystem_write_failed", writeErr.Error())
			return
		}
		if closeErr != nil {
			_ = os.Remove(path)
			fail(w, 500, "filesystem_write_failed", closeErr.Error())
			return
		}
		sum := sha256.Sum256(data)
		writeJSON(w, 201, map[string]any{"ok": true, "path": path, "bytes": len(data), "sha256": hex.EncodeToString(sum[:]), "created": true})
	}
}

func patchHandler(checkAuth AuthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, checkAuth, http.MethodPatch) {
			return
		}
		var req patchRequest
		if !decodeBody(w, r, &req) {
			return
		}
		path, err := resolveWritePath(req.Path, req.Base)
		if err != nil {
			fail(w, 400, "filesystem_path_invalid", err.Error())
			return
		}
		current, err := os.ReadFile(path)
		if err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		sum := sha256.Sum256(current)
		if req.ExpectedSHA256 == "" || !strings.EqualFold(hex.EncodeToString(sum[:]), req.ExpectedSHA256) {
			fail(w, 409, "version_conflict", "file changed since it was read")
			return
		}
		if !utf8.Valid(current) {
			fail(w, 415, "filesystem_not_text", "patch requires a UTF-8 text file")
			return
		}
		if req.OldText == "" {
			fail(w, 400, "filesystem_patch_invalid", "old_text is required")
			return
		}
		count := strings.Count(string(current), req.OldText)
		if count == 0 {
			fail(w, 409, "filesystem_patch_not_found", "old_text was not found")
			return
		}
		if count > 1 {
			fail(w, 409, "filesystem_patch_ambiguous", "old_text occurs more than once")
			return
		}
		updated := strings.Replace(string(current), req.OldText, req.NewText, 1)
		mode := os.FileMode(0644)
		if info, statErr := os.Stat(path); statErr == nil {
			mode = info.Mode().Perm()
		}
		if err := atomicWrite(path, []byte(updated), mode); err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		sum = sha256.Sum256([]byte(updated))
		writeJSON(w, 200, map[string]any{"ok": true, "path": path, "bytes": len(updated), "sha256": hex.EncodeToString(sum[:]), "written": true, "patched": true})
	}
}

func mkdirHandler(checkAuth AuthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, checkAuth, http.MethodPost) {
			return
		}
		var req pathRequest
		if !decodeBody(w, r, &req) {
			return
		}
		path, err := resolvePath(req.Path, req.Base)
		if err != nil {
			fail(w, 400, "filesystem_path_invalid", err.Error())
			return
		}
		mode := os.FileMode(0755)
		if req.Mode != 0 {
			mode = os.FileMode(req.Mode).Perm()
		}
		if req.Recursive {
			err = os.MkdirAll(path, mode)
		} else {
			err = os.Mkdir(path, mode)
		}
		if err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		writeJSON(w, 201, map[string]any{"ok": true, "path": path, "created": true})
	}
}

func renameHandler(checkAuth AuthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, checkAuth, http.MethodPost) {
			return
		}
		var req struct {
			Path           string `json:"path"`
			NewPath        string `json:"new_path"`
			Base           string `json:"base,omitempty"`
			ExpectedSHA256 string `json:"expected_sha256,omitempty"`
			Overwrite      bool   `json:"overwrite,omitempty"`
		}
		if !decodeBody(w, r, &req) {
			return
		}
		source, err := resolvePath(req.Path, req.Base)
		if err != nil {
			fail(w, 400, "filesystem_path_invalid", err.Error())
			return
		}
		destination, err := resolvePath(req.NewPath, req.Base)
		if err != nil {
			fail(w, 400, "filesystem_path_invalid", err.Error())
			return
		}
		if req.ExpectedSHA256 != "" {
			sum, _, hashErr := hashFile(source)
			if hashErr != nil {
				status, code := statusFor(hashErr)
				fail(w, status, code, hashErr.Error())
				return
			}
			if !strings.EqualFold(sum, req.ExpectedSHA256) {
				fail(w, 409, "version_conflict", "source changed since it was read")
				return
			}
		}
		if _, statErr := os.Lstat(destination); statErr == nil && !req.Overwrite {
			fail(w, 409, "filesystem_already_exists", "destination already exists")
			return
		} else if statErr != nil && !errors.Is(statErr, os.ErrNotExist) {
			status, code := statusFor(statErr)
			fail(w, status, code, statErr.Error())
			return
		}
		if err := os.Rename(source, destination); err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "path": source, "new_path": destination, "renamed": true})
	}
}

func removeHandler(checkAuth AuthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !method(w, r, checkAuth, http.MethodDelete) {
			return
		}
		var req pathRequest
		if !decodeBody(w, r, &req) {
			return
		}
		path, err := resolvePath(req.Path, req.Base)
		if err != nil {
			fail(w, 400, "filesystem_path_invalid", err.Error())
			return
		}
		if req.ExpectedSHA256 != "" {
			sum, _, hashErr := hashFile(path)
			if hashErr != nil {
				status, code := statusFor(hashErr)
				fail(w, status, code, hashErr.Error())
				return
			}
			if !strings.EqualFold(sum, req.ExpectedSHA256) {
				fail(w, 409, "version_conflict", "file changed since it was read")
				return
			}
		}
		if req.Recursive {
			err = os.RemoveAll(path)
		} else {
			err = os.Remove(path)
		}
		if err != nil {
			status, code := statusFor(err)
			fail(w, status, code, err.Error())
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "path": path, "removed": true})
	}
}

func decodeContent(content, encoding string, limit int) ([]byte, error) {
	switch strings.ToLower(strings.TrimSpace(encoding)) {
	case "", "text":
		data := []byte(content)
		if len(data) > limit {
			return nil, errors.New("filesystem_content_too_large")
		}
		return data, nil
	case "base64":
		data, err := base64.StdEncoding.DecodeString(content)
		if err != nil {
			return nil, errors.New("filesystem_content_invalid_base64")
		}
		if len(data) > limit {
			return nil, errors.New("filesystem_content_too_large")
		}
		return data, nil
	default:
		return nil, errors.New("filesystem_encoding_invalid")
	}
}

func hashFile(path string) (string, int64, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return "", 0, err
	}
	if !info.Mode().IsRegular() {
		return "", 0, fmt.Errorf("path is not a regular file")
	}
	hash := sha256.New()
	size, err := io.Copy(hash, file)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(hash.Sum(nil)), size, nil
}

func atomicWrite(path string, data []byte, mode os.FileMode) error {
	dir := filepath.Dir(path)
	temp, err := os.CreateTemp(dir, ".agentsamd-write-*")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)
	if err := temp.Chmod(mode); err != nil {
		_ = temp.Close()
		return err
	}
	if _, err := temp.Write(data); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Sync(); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(tempPath, path)
}

func intQuery(r *http.Request, key string, fallback, minValue, maxValue int) int {
	raw := strings.TrimSpace(r.URL.Query().Get(key))
	if raw == "" {
		return fallback
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < minValue || value > maxValue {
		return fallback
	}
	return value
}
