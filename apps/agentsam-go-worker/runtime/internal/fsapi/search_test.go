package fsapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
)

func searchFixture(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	write := func(rel, body string) {
		full := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("a/alpha.go", "package a\n// TODO: first\nfunc One() {}\n")
	write("a/beta.txt", "nothing here\nTODO second\n")
	write("b/gamma.go", "package b\nfunc Two() {}\n")
	write("node_modules/dep/index.js", "TODO skipped\n")
	write(".hidden/secret.go", "TODO hidden\n")
	write("bin.dat", "TODO\x00binary")
	return root
}

func doSearch(t *testing.T, root string, params map[string]string) (int, map[string]any) {
	t.Helper()
	values := url.Values{"path": {root}}
	for k, v := range params {
		values.Set(k, v)
	}
	req := httptest.NewRequest(http.MethodGet, "/v1/fs/search?"+values.Encode(), nil)
	rec := httptest.NewRecorder()
	Handler(func(*http.Request) bool { return true }).ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestSearchNameModeSkipsHeavyAndHiddenDirs(t *testing.T) {
	root := searchFixture(t)
	code, out := doSearch(t, root, map[string]string{"q": "GAMMA"})
	if code != 200 || out["count"].(float64) != 1 {
		t.Fatalf("name search: %d %v", code, out)
	}
	if _, out := doSearch(t, root, map[string]string{"q": "index"}); out["count"].(float64) != 0 {
		t.Fatalf("node_modules must be skipped by default: %v", out)
	}
	if _, out := doSearch(t, root, map[string]string{"q": "index", "hidden": "1"}); out["count"].(float64) != 1 {
		t.Fatalf("hidden=1 should descend into node_modules: %v", out)
	}
}

func TestSearchContentModeLinesBinaryAndInclude(t *testing.T) {
	root := searchFixture(t)
	_, out := doSearch(t, root, map[string]string{"q": "todo", "mode": "content"})
	if out["count"].(float64) != 2 {
		t.Fatalf("expected 2 text matches (binary, hidden and node_modules excluded): %v", out)
	}
	first := out["matches"].([]any)[0].(map[string]any)
	if first["line"].(float64) < 1 || first["text"] == "" {
		t.Fatalf("content match needs line and text: %v", first)
	}
	_, out = doSearch(t, root, map[string]string{"q": "TODO", "mode": "content", "include": "*.go", "case_sensitive": "1"})
	if out["count"].(float64) != 1 {
		t.Fatalf("include filter: %v", out)
	}
	_, out = doSearch(t, root, map[string]string{"q": `func \w+\(\)`, "mode": "content", "regex": "1"})
	if out["count"].(float64) != 2 {
		t.Fatalf("regex: %v", out)
	}
}

func TestSearchPagingAndValidation(t *testing.T) {
	root := searchFixture(t)
	_, page1 := doSearch(t, root, map[string]string{"q": "o", "limit": "1"})
	if page1["count"].(float64) != 1 || page1["truncated"] != true {
		t.Fatalf("page 1: %v", page1)
	}
	_, page2 := doSearch(t, root, map[string]string{"q": "o", "limit": "1", "offset": "1"})
	if page2["matches"].([]any)[0].(map[string]any)["path"] == page1["matches"].([]any)[0].(map[string]any)["path"] {
		t.Fatalf("offset did not advance: %v %v", page1, page2)
	}
	if code, _ := doSearch(t, root, map[string]string{}); code != 400 {
		t.Fatalf("missing q should be 400, got %d", code)
	}
	if code, _ := doSearch(t, root, map[string]string{"q": "(", "regex": "1"}); code != 400 {
		t.Fatalf("bad regex should be 400, got %d", code)
	}
	if code, _ := doSearch(t, root, map[string]string{"q": "x", "mode": "fuzzy"}); code != 400 {
		t.Fatalf("bad mode should be 400, got %d", code)
	}
}
