package fsapi

import (
	"bufio"
	"bytes"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	searchDefaultLimit   = 100
	searchMaxLimit       = 1000
	searchDefaultTimeout = 20 * time.Second
	searchMaxTimeout     = 120 * time.Second
	searchMaxFileBytes   = 4 << 20
	searchMaxFilesScan   = 250000
	searchMaxLineChars   = 400
)

// Directories that are never useful to descend into unless hidden=1.
var searchSkipDirs = map[string]bool{".git": true, "node_modules": true, ".venv": true, "__pycache__": true, ".next": true, "dist": true, "target": true}

type searchMatch struct {
	Path string `json:"path"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	Line int    `json:"line,omitempty"`
	Text string `json:"text,omitempty"`
}

// searchHandler walks a directory and matches file names (mode=name) or file
// contents (mode=content). It is stateless: page with offset=<next_offset>.
//
//	GET /v1/fs/search?path=&q=&mode=name|content&regex=1&case_sensitive=1
//	    &include=*.go&hidden=1&limit=&offset=&timeout_ms=
func searchHandler(checkAuth AuthChecker) http.HandlerFunc {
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
		query := r.URL.Query()
		needle := query.Get("q")
		if needle == "" {
			fail(w, 400, "search_query_required", "q is required")
			return
		}
		mode := query.Get("mode")
		if mode == "" {
			mode = "name"
		}
		if mode != "name" && mode != "content" {
			fail(w, 400, "search_mode_invalid", "mode must be name or content")
			return
		}
		caseSensitive := query.Get("case_sensitive") == "1"
		match, err := compileMatcher(needle, query.Get("regex") == "1", caseSensitive)
		if err != nil {
			fail(w, 400, "search_pattern_invalid", err.Error())
			return
		}
		include := query.Get("include")
		if include != "" {
			if _, err := filepath.Match(include, "x"); err != nil {
				fail(w, 400, "search_include_invalid", err.Error())
				return
			}
		}
		hidden := query.Get("hidden") == "1"
		limit := intQuery(r, "limit", searchDefaultLimit, 1, searchMaxLimit)
		offset := intQuery(r, "offset", 0, 0, 1<<30)
		timeout := time.Duration(intQuery(r, "timeout_ms", int(searchDefaultTimeout/time.Millisecond), 100, int(searchMaxTimeout/time.Millisecond))) * time.Millisecond
		deadline := time.Now().Add(timeout)

		var (
			results   = make([]searchMatch, 0, 32)
			seen      int
			scanned   int
			truncated bool
			timedOut  bool
		)
		emit := func(m searchMatch) bool {
			if seen < offset {
				seen++
				return true
			}
			if len(results) >= limit {
				truncated = true
				return false
			}
			seen++
			results = append(results, m)
			return true
		}

		walkErr := filepath.WalkDir(root, func(path string, entry os.DirEntry, err error) error {
			if err != nil {
				return nil // unreadable entries are skipped, not fatal
			}
			if time.Now().After(deadline) {
				timedOut = true
				return filepath.SkipAll
			}
			name := entry.Name()
			if path != root && !hidden && (strings.HasPrefix(name, ".") || (entry.IsDir() && searchSkipDirs[name])) {
				if entry.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			if entry.IsDir() {
				if mode == "name" && path != root && match(name) && include == "" {
					if !emit(searchMatch{Path: path, Name: name, Kind: "directory"}) {
						return filepath.SkipAll
					}
				}
				return nil
			}
			if include != "" {
				if ok, _ := filepath.Match(include, name); !ok {
					return nil
				}
			}
			scanned++
			if scanned > searchMaxFilesScan {
				truncated = true
				return filepath.SkipAll
			}
			if mode == "name" {
				if match(name) && !emit(searchMatch{Path: path, Name: name, Kind: "file"}) {
					return filepath.SkipAll
				}
				return nil
			}
			if !entry.Type().IsRegular() {
				return nil
			}
			keep := true
			searchFile(path, deadline, match, func(line int, text string) bool {
				keep = emit(searchMatch{Path: path, Name: name, Kind: "file", Line: line, Text: text})
				return keep
			})
			if !keep {
				return filepath.SkipAll
			}
			return nil
		})
		if walkErr != nil && walkErr != filepath.SkipAll {
			status, code := statusFor(walkErr)
			fail(w, status, code, walkErr.Error())
			return
		}
		writeJSON(w, 200, map[string]any{
			"ok": true, "root": root, "mode": mode, "query": needle,
			"matches": results, "count": len(results),
			"truncated": truncated, "timed_out": timedOut,
			"next_offset": offset + len(results), "files_scanned": scanned,
		})
	}
}

func compileMatcher(needle string, asRegex, caseSensitive bool) (func(string) bool, error) {
	if asRegex {
		pattern := needle
		if !caseSensitive {
			pattern = "(?i)" + pattern
		}
		re, err := regexp.Compile(pattern)
		if err != nil {
			return nil, err
		}
		return re.MatchString, nil
	}
	if caseSensitive {
		return func(s string) bool { return strings.Contains(s, needle) }, nil
	}
	lowered := strings.ToLower(needle)
	return func(s string) bool { return strings.Contains(strings.ToLower(s), lowered) }, nil
}

// searchFile scans one file line by line. Binary files (NUL in the first 8 KB),
// oversized files and invalid UTF-8 are skipped. emit returns false to stop.
func searchFile(path string, deadline time.Time, match func(string) bool, emit func(int, string) bool) {
	info, err := os.Stat(path)
	if err != nil || info.Size() > searchMaxFileBytes {
		return
	}
	file, err := os.Open(path)
	if err != nil {
		return
	}
	defer file.Close()
	reader := bufio.NewReaderSize(file, 64<<10)
	head, _ := reader.Peek(8 << 10)
	if bytes.IndexByte(head, 0) >= 0 {
		return
	}
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 0, 64<<10), 1<<20)
	for line := 1; scanner.Scan(); line++ {
		if line%2000 == 0 && time.Now().After(deadline) {
			return
		}
		text := scanner.Text()
		if !utf8.ValidString(text) || !match(text) {
			continue
		}
		if len(text) > searchMaxLineChars {
			text = text[:searchMaxLineChars]
			for !utf8.ValidString(text) {
				text = text[:len(text)-1]
			}
		}
		if !emit(line, text) {
			return
		}
	}
}
