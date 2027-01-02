//go:build darwin || linux

package fsapi

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func binaryRequest(path string, body []byte, declared int64, digest string, authorized bool) *httptest.ResponseRecorder {
	query := url.Values{"path": {path}, "bytes": {strconv.FormatInt(declared, 10)}, "sha256": {digest}}
	req := httptest.NewRequest(http.MethodPost, "/v1/fs/create?"+query.Encode(), bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/octet-stream")
	if authorized {
		req.Header.Set("X-Test-Token", "ok")
	}
	rec := httptest.NewRecorder()
	testHandler().ServeHTTP(rec, req)
	return rec
}

func TestBinaryCreateLargeOriginalAndIdempotency(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "original.bin")
	// Above the previous 32 MiB daemon decoded-content limit.
	body := bytes.Repeat([]byte{0, 255, 128, 17}, 9<<20)
	sum := sha256.Sum256(body)
	hash := hex.EncodeToString(sum[:])
	server := httptest.NewServer(testHandler())
	defer server.Close()
	query := url.Values{"path": {path}, "bytes": {strconv.Itoa(len(body))}, "sha256": {hash}}
	req, err := http.NewRequest(http.MethodPost, server.URL+"/v1/fs/create?"+query.Encode(), bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("X-Test-Token", "ok")
	start := time.Now()
	response, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != 201 {
		t.Fatalf("create: %d", response.StatusCode)
	}
	t.Logf("verified %d bytes in %s via loopback HTTP", len(body), time.Since(start))
	actual, n, err := hashFile(path)
	if err != nil || n != int64(len(body)) || actual != hash {
		t.Fatalf("original verification: %d %s %v", n, actual, err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("private mode not retained: %v %v", info, err)
	}
	retry := binaryRequest(path, body, int64(len(body)), hash, true)
	if retry.Code != 200 || jsonValue(t, retry)["created"] != false {
		t.Fatalf("retry: %d %s", retry.Code, retry.Body.String())
	}
	replacement := []byte("different")
	conflict := binaryRequest(path, replacement, int64(len(replacement)), hashText(string(replacement)), true)
	if conflict.Code != 409 {
		t.Fatalf("overwrite allowed: %d", conflict.Code)
	}
	actual, _, _ = hashFile(path)
	if actual != hash {
		t.Fatal("verified original was overwritten")
	}
}

func TestBinaryCreateUnauthorizedCorruptAndInterrupted(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "original")
	content := []byte{0, 255, 1, 8}
	sum := sha256.Sum256(content)
	hash := hex.EncodeToString(sum[:])
	for _, tc := range []struct {
		body   []byte
		size   int64
		hash   string
		auth   bool
		status int
	}{
		{content, 4, hash, false, 401},
		{content, 4, hashText("other"), true, 409},
		{content[:2], 4, hash, true, 400},
		{content, 3, hash, true, 400},
	} {
		rec := binaryRequest(path, tc.body, tc.size, tc.hash, tc.auth)
		if rec.Code != tc.status {
			t.Fatalf("got %d want %d: %s", rec.Code, tc.status, rec.Body.String())
		}
		entries, err := os.ReadDir(dir)
		if err != nil || len(entries) != 0 {
			t.Fatalf("partial resource leaked: %v %v", entries, err)
		}
	}
	// Chunked transport can disconnect without a trustworthy Content-Length.
	query := url.Values{"path": {path}, "bytes": {"4"}, "sha256": {hash}}
	req := httptest.NewRequest(http.MethodPost, "/v1/fs/create?"+query.Encode(), bytes.NewReader(content[:2]))
	req.ContentLength = -1
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("X-Test-Token", "ok")
	rec := httptest.NewRecorder()
	testHandler().ServeHTTP(rec, req)
	if rec.Code != 409 {
		t.Fatalf("short stream accepted: %d %s", rec.Code, rec.Body.String())
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 0 {
		t.Fatalf("partial data survived: %v", entries)
	}
	// No new storage authority and no unbounded disk writes after declaration.
	req = httptest.NewRequest(http.MethodPost, "/v1/fs/create?"+url.Values{"path": {path}, "bytes": {"9223372036854775806"}, "sha256": {hash}}.Encode(), bytes.NewReader(content))
	req.ContentLength = -1
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("X-Test-Token", "ok")
	rec = httptest.NewRecorder()
	testHandler().ServeHTTP(rec, req)
	if rec.Code != 507 {
		t.Fatalf("capacity preflight: %d %s", rec.Code, rec.Body.String())
	}
}
