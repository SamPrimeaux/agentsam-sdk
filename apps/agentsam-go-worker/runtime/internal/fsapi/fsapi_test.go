package fsapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testHandler() http.Handler {
	return Handler(func(r *http.Request) bool { return r.Header.Get("X-Test-Token") == "ok" })
}

func request(t *testing.T, method, target string, body string, authorized bool) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	if authorized {
		req.Header.Set("X-Test-Token", "ok")
	}
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	testHandler().ServeHTTP(rec, req)
	return rec
}

func jsonValue(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var value map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &value); err != nil {
		t.Fatalf("decode response: %v: %s", err, rec.Body.String())
	}
	return value
}

func hashText(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func TestFilesystemRequiresPairingToken(t *testing.T) {
	rec := request(t, http.MethodGet, "/v1/fs/list", "", false)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestFilesystemUsesOSPathsWithoutWorkspaceRestriction(t *testing.T) {
	workspace := t.TempDir()
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(workspace, ".env"), []byte("SECRET=value\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "outside.txt"), []byte("outside workspace"), 0600); err != nil {
		t.Fatal(err)
	}

	// The caller may read a dotfile or an absolute path outside its chosen
	// starting directory. There is no daemon-level workspace-root boundary.
	for _, path := range []string{
		filepath.Join(workspace, ".env"),
		filepath.Join(outside, "outside.txt"),
	} {
		rec := request(t, http.MethodGet, "/v1/fs/read?path="+url.QueryEscape(path)+"&base="+url.QueryEscape(workspace), "", true)
		if rec.Code != http.StatusOK {
			t.Fatalf("read %s: expected 200, got %d: %s", path, rec.Code, rec.Body.String())
		}
	}

	// Parent traversal is ordinary OS path resolution, not a workspace error.
	rec := request(t, http.MethodGet, "/v1/fs/read?path="+url.QueryEscape("../"+filepath.Base(outside)+"/outside.txt")+"&base="+url.QueryEscape(workspace), "", true)
	if rec.Code != http.StatusOK {
		t.Fatalf("parent traversal should resolve normally, got %d: %s", rec.Code, rec.Body.String())
	}
	if got := jsonValue(t, rec)["content"]; got != "outside workspace" {
		t.Fatalf("unexpected content: %#v", got)
	}
}

func TestFilesystemListIncludesHiddenEntriesAndDoesNotFollowSymlinkDirectories(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, ".env"), []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("y"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "linked")); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}

	rec := request(t, http.MethodGet, "/v1/fs/list?path="+url.QueryEscape(root)+"&depth=3", "", true)
	if rec.Code != http.StatusOK {
		t.Fatalf("list failed: %d %s", rec.Code, rec.Body.String())
	}
	value := jsonValue(t, rec)
	entries, ok := value["entries"].([]any)
	if !ok {
		t.Fatalf("entries missing: %#v", value)
	}
	seen := map[string]bool{}
	for _, raw := range entries {
		entry := raw.(map[string]any)
		seen[entry["name"].(string)] = true
	}
	if !seen[".env"] || !seen["linked"] {
		t.Fatalf("hidden file or symlink missing: %#v", seen)
	}
	if seen["secret.txt"] {
		t.Fatalf("list followed symlink directory: %#v", seen)
	}
}

func TestFilesystemCreateReadWriteWithVersionAndHash(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "note.txt")
	body := `{"path":"note.txt","base":` + strconvQuote(root) + `,"content":"alpha\n"}`
	created := request(t, http.MethodPost, "/v1/fs/create", body, true)
	if created.Code != http.StatusCreated {
		t.Fatalf("create failed: %d %s", created.Code, created.Body.String())
	}

	read := request(t, http.MethodGet, "/v1/fs/read?path="+url.QueryEscape(path), "", true)
	if read.Code != http.StatusOK {
		t.Fatalf("read failed: %d %s", read.Code, read.Body.String())
	}
	if got := jsonValue(t, read)["sha256"]; got != hashText("alpha\n") {
		t.Fatalf("wrong read hash: %#v", got)
	}

	writeBody := `{"path":` + strconvQuote(path) + `,"content":"beta\n","expected_sha256":` + strconvQuote(hashText("alpha\n")) + `}`
	written := request(t, http.MethodPut, "/v1/fs/write", writeBody, true)
	if written.Code != http.StatusOK {
		t.Fatalf("write failed: %d %s", written.Code, written.Body.String())
	}
	if got, _ := os.ReadFile(path); string(got) != "beta\n" {
		t.Fatalf("write did not reach disk: %q", got)
	}

	stale := request(t, http.MethodPut, "/v1/fs/write", writeBody, true)
	if stale.Code != http.StatusConflict || !strings.Contains(stale.Body.String(), "version_conflict") {
		t.Fatalf("stale write should conflict: %d %s", stale.Code, stale.Body.String())
	}
}

func TestFilesystemBinaryReadWrite(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "image.bin")
	create := request(t, http.MethodPost, "/v1/fs/create", `{"path":`+strconvQuote(path)+`,"encoding":"base64","content":"AP8B"}`, true)
	if create.Code != http.StatusCreated {
		t.Fatalf("binary create failed: %d %s", create.Code, create.Body.String())
	}
	read := request(t, http.MethodGet, "/v1/fs/read?encoding=base64&path="+url.QueryEscape(path), "", true)
	if read.Code != http.StatusOK {
		t.Fatalf("binary read failed: %d %s", read.Code, read.Body.String())
	}
	if got := jsonValue(t, read)["content"]; got != "AP8B" {
		t.Fatalf("unexpected base64: %#v", got)
	}
	textRead := request(t, http.MethodGet, "/v1/fs/read?path="+url.QueryEscape(path), "", true)
	if textRead.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("binary text read should be rejected: %d", textRead.Code)
	}
}

func TestFilesystemPatchRequiresExactUniqueMatch(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "patch.txt")
	if err := os.WriteFile(path, []byte("one\ntwo\n"), 0600); err != nil {
		t.Fatal(err)
	}
	body := `{"path":` + strconvQuote(path) + `,"expected_sha256":` + strconvQuote(hashText("one\ntwo\n")) + `,"old_text":"two","new_text":"three"}`
	rec := request(t, http.MethodPatch, "/v1/fs/patch", body, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("patch failed: %d %s", rec.Code, rec.Body.String())
	}
	if got, _ := os.ReadFile(path); string(got) != "one\nthree\n" {
		t.Fatalf("patch did not reach disk: %q", got)
	}
}

func TestFilesystemRenameAndRemoveUseNormalSymlinkSemantics(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	target := filepath.Join(outside, "target.txt")
	link := filepath.Join(root, "link.txt")
	if err := os.WriteFile(target, []byte("target"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}

	renamed := filepath.Join(root, "renamed-link.txt")
	body := `{"path":` + strconvQuote(link) + `,"new_path":` + strconvQuote(renamed) + `}`
	rec := request(t, http.MethodPost, "/v1/fs/rename", body, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("rename symlink failed: %d %s", rec.Code, rec.Body.String())
	}
	if _, err := os.Lstat(renamed); err != nil {
		t.Fatalf("renamed symlink missing: %v", err)
	}
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("rename changed symlink target: %v", err)
	}

	remove := request(t, http.MethodDelete, "/v1/fs/remove", `{"path":`+strconvQuote(renamed)+`}`, true)
	if remove.Code != http.StatusOK {
		t.Fatalf("remove symlink failed: %d %s", remove.Code, remove.Body.String())
	}
	if _, err := os.Lstat(renamed); !os.IsNotExist(err) {
		t.Fatalf("symlink still exists: %v", err)
	}
	if data, err := os.ReadFile(target); err != nil || string(data) != "target" {
		t.Fatalf("remove followed symlink: %q %v", data, err)
	}
}

func strconvQuote(value string) string {
	data, _ := json.Marshal(value)
	return string(data)
}
