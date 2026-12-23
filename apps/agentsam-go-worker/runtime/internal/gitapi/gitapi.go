package gitapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxStatusBytes       = 8 << 20
	maxDiffBytes         = 4 << 20
	maxRenderedDiffBytes = 2 << 20
	maxDiffTextBytes     = 1 << 20
)

type AuthChecker func(*http.Request) bool

type change struct {
	Path         string `json:"path"`
	Status       string `json:"status"`
	PreviousPath string `json:"previousPath,omitempty"`
	Staged       bool   `json:"staged"`
	Unstaged     bool   `json:"unstaged"`
	StatusRaw    string `json:"statusRaw"`
	Additions    *int   `json:"additions"`
	Deletions    *int   `json:"deletions"`
}

type status struct {
	Scope          string   `json:"scope"`
	Branch         *string  `json:"branch"`
	Base           *string  `json:"base"`
	Upstream       *string  `json:"upstream"`
	Ahead          int      `json:"ahead"`
	Behind         int      `json:"behind"`
	StagedCount    int      `json:"stagedCount"`
	UnstagedCount  int      `json:"unstagedCount"`
	UntrackedCount int      `json:"untrackedCount"`
	Additions      int      `json:"additions"`
	Deletions      int      `json:"deletions"`
	Files          []change `json:"files"`
}

type diff struct {
	Path         string  `json:"path"`
	Status       string  `json:"status"`
	PreviousPath *string `json:"previousPath"`
	Staged       bool    `json:"staged"`
	Unstaged     bool    `json:"unstaged"`
	Additions    *int    `json:"additions"`
	Deletions    *int    `json:"deletions"`
	Binary       bool    `json:"binary"`
	Truncated    bool    `json:"truncated"`
	Patch        *string `json:"patch"`
	OriginalText *string `json:"originalText"`
	ModifiedText *string `json:"modifiedText"`
}

type apiError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

var inspectionActions = []string{"log", "worktrees", "resolve"}

func Handler(checkAuth AuthChecker) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/git/status", func(w http.ResponseWriter, r *http.Request) {
		if !authorized(w, r, checkAuth, http.MethodGet) {
			return
		}
		cwd, err := resolveCWD(r.URL.Query().Get("cwd"))
		if err != nil {
			fail(w, 400, "git_cwd_invalid", err.Error())
			return
		}
		result, err := getStatus(cwd)
		if err != nil {
			writeGitError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "status": result})
	})
	mux.HandleFunc("/v1/git/diff", func(w http.ResponseWriter, r *http.Request) {
		if !authorized(w, r, checkAuth, http.MethodGet) {
			return
		}
		cwd, err := resolveCWD(r.URL.Query().Get("cwd"))
		if err != nil {
			fail(w, 400, "git_cwd_invalid", err.Error())
			return
		}
		result, err := getDiff(cwd, r.URL.Query().Get("path"))
		if err != nil {
			writeGitError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "diff": result})
	})
	mux.HandleFunc("/v1/git/branches", func(w http.ResponseWriter, r *http.Request) {
		if !authorized(w, r, checkAuth, http.MethodGet) {
			return
		}
		cwd, err := resolveCWD(r.URL.Query().Get("cwd"))
		if err != nil {
			fail(w, 400, "git_cwd_invalid", err.Error())
			return
		}
		result, err := listBranches(r.Context(), cwd)
		if err != nil {
			writeGitError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "result": result})
	})
	for _, action := range inspectionActions {
		mux.HandleFunc("/v1/git/"+action, func(w http.ResponseWriter, r *http.Request) {
			if !authorized(w, r, checkAuth, http.MethodGet) {
				return
			}
			cwd, err := resolveCWD(r.URL.Query().Get("cwd"))
			if err != nil {
				fail(w, 400, "git_cwd_invalid", err.Error())
				return
			}
			result, err := inspectRepository(r.Context(), cwd, action, r.URL.Query().Get("ref"), r.URL.Query().Get("limit"))
			if err != nil {
				writeGitError(w, err)
				return
			}
			writeJSON(w, 200, map[string]any{"ok": true, "result": result})
		})
	}
	return mux
}

func authorized(w http.ResponseWriter, r *http.Request, checkAuth AuthChecker, method string) bool {
	if checkAuth == nil || !checkAuth(r) {
		fail(w, 401, "auth_required", "missing or invalid agentsamd pairing token")
		return false
	}
	if r.Method != method {
		w.Header().Set("Allow", method)
		fail(w, 405, "method_not_allowed", "method not allowed")
		return false
	}
	return true
}
func writeJSON(w http.ResponseWriter, code int, value any) {
	w.Header().Set("content-type", "application/json; charset=utf-8")
	w.Header().Set("cache-control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(value)
}
func fail(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"ok": false, "error": apiError{Code: code, Message: message}})
}

type gitFailure struct {
	code, message string
	status        int
}

func (e *gitFailure) Error() string { return e.message }
func gitErr(code, message string, status int) error {
	return &gitFailure{code: code, message: message, status: status}
}
func writeGitError(w http.ResponseWriter, err error) {
	var failure *gitFailure
	if errors.As(err, &failure) {
		fail(w, failure.status, failure.code, failure.message)
		return
	}
	fail(w, 400, "git_request_failed", err.Error())
}

func resolveCWD(requested string) (string, error) {
	requested = strings.TrimSpace(requested)
	home, _ := os.UserHomeDir()
	if requested == "" {
		requested = home
	}
	if strings.ContainsRune(requested, 0) || len(requested) > 4096 {
		return "", errors.New("invalid filesystem path")
	}
	if strings.HasPrefix(requested, "~/") {
		requested = filepath.Join(home, requested[2:])
	}
	if !filepath.IsAbs(requested) {
		requested = filepath.Join(home, requested)
	}
	absolute, err := filepath.Abs(requested)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(absolute)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", errors.New("Git working directory must be a directory")
	}
	return absolute, nil
}

// boundedOutput enforces the output budget while Git is running, including on success.
type boundedOutput struct {
	buf      bytes.Buffer
	limit    int
	overflow bool
}

func (b *boundedOutput) Write(p []byte) (int, error) {
	if len(p) > b.limit-b.buf.Len() {
		b.overflow = true
		return 0, errors.New("git output budget exceeded")
	}
	return b.buf.Write(p)
}

func runGit(cwd string, args []string, limit int, allowExitOne bool) ([]byte, error) {
	return runGitContext(context.Background(), cwd, args, limit, allowExitOne)
}

func runGitContext(parent context.Context, cwd string, args []string, limit int, allowExitOne bool) ([]byte, error) {
	ctx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"--no-pager"}, args...)...)
	cmd.Dir = cwd
	cmd.WaitDelay = time.Second
	stdout, stderr := boundedOutput{limit: limit}, boundedOutput{limit: limit}
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	if stdout.overflow || stderr.overflow {
		return nil, gitErr("git_output_too_large", "Git returned more data than this operation can safely inspect.", 413)
	}
	if ctx.Err() == context.DeadlineExceeded {
		return nil, gitErr("git_timeout", "Git exceeded the 15-second inspection limit.", 504)
	}
	if ctx.Err() != nil {
		return nil, gitErr("git_cancelled", "Git inspection was cancelled.", 408)
	}
	if err == nil {
		return stdout.buf.Bytes(), nil
	}
	var exit *exec.ExitError
	if errors.Is(err, exec.ErrNotFound) {
		return nil, gitErr("git_unavailable", "Git is not installed or is not available to agentsamd.", 503)
	}
	if errors.As(err, &exit) && allowExitOne && exit.ExitCode() == 1 {
		return stdout.buf.Bytes(), nil
	}
	message := strings.TrimSpace(stderr.buf.String())
	if message == "" {
		message = strings.TrimSpace(stdout.buf.String())
	}
	if strings.Contains(strings.ToLower(message), "not a git repository") {
		return nil, gitErr("not_git_repository", "This directory is not inside a Git repository.", 409)
	}
	if len(message) > 500 {
		message = message[:500]
	}
	if message == "" {
		message = "Git could not inspect this directory."
	}
	return nil, gitErr("git_command_failed", message, 400)
}

// inspectRepository exposes narrowly typed, read-only Git plumbing and porcelain.
// No caller-provided argument vector or shell command is accepted.
func inspectRepository(ctx context.Context, cwd, action, ref, rawLimit string) (map[string]any, error) {
	var args []string
	limit := 50
	if rawLimit != "" {
		n, err := strconv.Atoi(rawLimit)
		if err != nil || n < 1 || n > 200 {
			return nil, gitErr("git_limit_invalid", "limit must be between 1 and 200", 400)
		}
		limit = n
	}
	if ref == "" {
		ref = "HEAD"
	}
	if len(ref) > 1024 || strings.HasPrefix(ref, "-") || strings.ContainsAny(ref, "\x00\r\n") {
		return nil, gitErr("git_ref_invalid", "invalid Git revision", 400)
	}
	switch action {
	case "log":
		// Resolve to a commit first so a revision cannot be interpreted as an option or pathspec.
		id, err := runGitContext(ctx, cwd, []string{"rev-parse", "--verify", "--end-of-options", ref + "^{commit}"}, 1024, false)
		if err != nil {
			return nil, err
		}
		args = []string{"log", "--no-show-signature", "--no-notes", "--no-patch", "--format=%H%x00%P%x00%aI%x00%s", "-z", "-n", strconv.Itoa(limit), strings.TrimSpace(string(id)), "--"}
	case "worktrees":
		args = []string{"worktree", "list", "--porcelain", "-z"}
	case "resolve":
		args = []string{"rev-parse", "--verify", "--end-of-options", ref + "^{commit}"}
	default:
		return nil, gitErr("git_operation_unsupported", "unsupported Git inspection operation", 400)
	}
	raw, err := runGitContext(ctx, cwd, args, maxStatusBytes, false)
	if err != nil {
		return nil, err
	}
	switch action {
	case "resolve":
		return map[string]any{"ref": ref, "commit": strings.TrimSpace(string(raw))}, nil
	case "log":
		rows := []map[string]any{}
		fields := strings.Split(strings.TrimSuffix(string(raw), "\x00"), "\x00")
		if len(raw) > 0 && len(fields)%4 != 0 {
			return nil, gitErr("git_output_invalid", "unexpected Git log output", 502)
		}
		for i := 0; i+3 < len(fields); i += 4 {
			rows = append(rows, map[string]any{"commit": fields[i], "parents": strings.Fields(fields[i+1]), "authored_at": fields[i+2], "subject": fields[i+3]})
		}
		return map[string]any{"commits": rows, "limit": limit}, nil
	default:
		rows := []map[string]any{}
		row := map[string]any{}
		for _, line := range strings.Split(string(raw), "\x00") {
			if line == "" {
				if len(row) > 0 {
					rows = append(rows, row)
					row = map[string]any{}
				}
				continue
			}
			key, value, hasValue := strings.Cut(line, " ")
			if hasValue {
				row[key] = value
			} else {
				row[key] = true
			}
		}
		if len(row) > 0 {
			rows = append(rows, row)
		}
		return map[string]any{"worktrees": rows}, nil
	}
}

func getPrefix(cwd string) string {
	data, err := runGit(cwd, []string{"rev-parse", "--show-prefix"}, maxStatusBytes, false)
	if err != nil {
		return ""
	}
	return strings.Trim(strings.ReplaceAll(strings.TrimSpace(string(data)), "\\", "/"), "/")
}

func getStatus(cwd string) (status, error) {
	if _, err := runGit(cwd, []string{"rev-parse", "--show-toplevel"}, maxStatusBytes, false); err != nil {
		return status{}, err
	}
	prefix := getPrefix(cwd)
	raw, err := runGit(cwd, []string{"status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all", "--", "."}, maxStatusBytes, false)
	if err != nil {
		return status{}, err
	}
	result := status{Scope: "working_tree", Files: []change{}}
	numstat := map[string]struct{ add, del *int }{}
	tokens := bytes.Split(raw, []byte{0})
	for i := 0; i < len(tokens); i++ {
		record := string(tokens[i])
		if record == "" {
			continue
		}
		if strings.HasPrefix(record, "# branch.head ") {
			v := strings.TrimSpace(strings.TrimPrefix(record, "# branch.head "))
			if v != "" && v != "(unknown)" {
				result.Branch = &v
			}
			continue
		}
		if strings.HasPrefix(record, "# branch.upstream ") {
			v := strings.TrimSpace(strings.TrimPrefix(record, "# branch.upstream "))
			if v != "" {
				result.Upstream = &v
			}
			continue
		}
		if strings.HasPrefix(record, "# branch.ab ") {
			match := regexp.MustCompile(`\+(\d+)\s+-(\d+)`).FindStringSubmatch(record)
			if len(match) == 3 {
				result.Ahead, _ = strconv.Atoi(match[1])
				result.Behind, _ = strconv.Atoi(match[2])
			}
			continue
		}
		if strings.HasPrefix(record, "# ") || strings.HasPrefix(record, "! ") {
			continue
		}
		recordType := record[0]
		xy := "??"
		repoPath := ""
		previous := ""
		switch recordType {
		case '?':
			parts := strings.SplitN(record, " ", 2)
			if len(parts) != 2 {
				continue
			}
			repoPath = parts[1]
		case '1':
			parts := strings.SplitN(record, " ", 9)
			if len(parts) != 9 {
				continue
			}
			xy = parts[1]
			repoPath = parts[8]
		case '2':
			parts := strings.SplitN(record, " ", 10)
			if len(parts) != 10 {
				continue
			}
			xy = parts[1]
			repoPath = parts[9]
			if i+1 < len(tokens) {
				i++
				previous = string(tokens[i])
			}
		case 'u':
			parts := strings.SplitN(record, " ", 11)
			if len(parts) != 11 {
				continue
			}
			xy = parts[1]
			repoPath = parts[10]
		default:
			continue
		}
		filePath := stripPrefix(repoPath, prefix)
		if filePath == "" || filePath == ".git" || strings.HasPrefix(filePath, ".git/") {
			continue
		}
		// Untracked .agentsam/ is AgentSam-generated machine state (build
		// artifacts, receipts, sessions), not a source change. Tracked
		// .agentsam files the user committed still report normally.
		if recordType == '?' && isGeneratedAgentSamPath(filePath) {
			continue
		}
		previousPath := stripPrefix(previous, prefix)
		staged := recordType != '?' && len(xy) > 0 && xy[0] != '.' && xy[0] != '?'
		unstaged := recordType == '?' || (len(xy) > 1 && xy[1] != '.')
		item := change{Path: filePath, Status: statusFor(xy, recordType), Staged: staged, Unstaged: unstaged, StatusRaw: xy}
		if previousPath != "" {
			item.PreviousPath = previousPath
		}
		result.Files = append(result.Files, item)
	}
	hasHead := true
	if _, err := runGit(cwd, []string{"rev-parse", "--verify", "HEAD"}, maxStatusBytes, false); err != nil {
		hasHead = false
	}
	if hasHead {
		rawNum, err := runGit(cwd, []string{"diff", "--numstat", "-z", "--find-renames", "HEAD", "--", "."}, maxStatusBytes, false)
		if err == nil {
			parseNumstat(rawNum, prefix, numstat)
		}
	} else {
		stagedRaw, _ := runGit(cwd, []string{"diff", "--cached", "--numstat", "-z", "--find-renames", "--", "."}, maxStatusBytes, true)
		unstagedRaw, _ := runGit(cwd, []string{"diff", "--numstat", "-z", "--find-renames", "--", "."}, maxStatusBytes, true)
		parseNumstat(stagedRaw, prefix, numstat)
		extra := map[string]struct{ add, del *int }{}
		parseNumstat(unstagedRaw, prefix, extra)
		for key, value := range extra {
			prior := numstat[key]
			numstat[key] = sumCounts(prior, value)
		}
	}
	for i := range result.Files {
		item := &result.Files[i]
		if item.Status == "untracked" {
			abs := filepath.Join(cwd, filepath.FromSlash(item.Path))
			if count, ok := countLines(abs); ok {
				item.Additions = &count
			} else {
				item.Additions = nil
			}
			zero := 0
			item.Deletions = &zero
		} else if counts, ok := numstat[item.Path]; ok {
			item.Additions = counts.add
			item.Deletions = counts.del
		} else {
			zero := 0
			item.Additions = &zero
			item.Deletions = &zero
		}
		if item.Staged {
			result.StagedCount++
		}
		if item.Unstaged {
			result.UnstagedCount++
		}
		if item.Status == "untracked" {
			result.UntrackedCount++
		}
		if item.Additions != nil {
			result.Additions += *item.Additions
		}
		if item.Deletions != nil {
			result.Deletions += *item.Deletions
		}
	}
	sort.Slice(result.Files, func(i, j int) bool { return result.Files[i].Path < result.Files[j].Path })
	return result, nil
}

func isGeneratedAgentSamPath(filePath string) bool {
	parts := strings.Split(filePath, "/")
	for _, part := range parts[:len(parts)-1] {
		if part == ".agentsam" {
			return true
		}
	}
	return false
}

func statusFor(xy string, recordType byte) string {
	if recordType == '?' {
		return "untracked"
	}
	if recordType == 'u' {
		return "conflict"
	}
	if strings.ContainsAny(xy, "RC") {
		return "renamed"
	}
	if strings.Contains(xy, "D") {
		return "deleted"
	}
	if strings.Contains(xy, "A") {
		return "added"
	}
	return "modified"
}
func stripPrefix(value, prefix string) string {
	value = strings.TrimPrefix(strings.ReplaceAll(value, "\\", "/"), "./")
	if prefix != "" {
		value = strings.TrimPrefix(value, prefix+"/")
	}
	if value == prefix {
		return ""
	}
	return value
}
func parseNumstat(raw []byte, prefix string, target map[string]struct{ add, del *int }) {
	tokens := bytes.Split(raw, []byte{0})
	for i := 0; i < len(tokens); i++ {
		record := string(tokens[i])
		if record == "" {
			continue
		}
		parts := strings.SplitN(record, "\t", 3)
		if len(parts) != 3 {
			continue
		}
		path := parts[2]
		if path == "" && i+2 < len(tokens) {
			i++
			i++
			path = string(tokens[i])
		}
		path = stripPrefix(path, prefix)
		if path == "" {
			continue
		}
		var add, del *int
		if parts[0] != "-" {
			v, err := strconv.Atoi(parts[0])
			if err == nil {
				add = &v
			}
		}
		if parts[1] != "-" {
			v, err := strconv.Atoi(parts[1])
			if err == nil {
				del = &v
			}
		}
		target[path] = struct{ add, del *int }{add, del}
	}
}
func sumCounts(a, b struct{ add, del *int }) struct{ add, del *int } {
	sum := func(x, y *int) *int {
		if x == nil || y == nil {
			return nil
		}
		v := *x + *y
		return &v
	}
	return struct{ add, del *int }{sum(a.add, b.add), sum(a.del, b.del)}
}
func countLines(path string) (int, bool) {
	data, err := os.ReadFile(path)
	if err != nil || len(data) > maxDiffTextBytes || bytes.Contains(data, []byte{0}) || !utf8.Valid(data) {
		return 0, false
	}
	if len(data) == 0 {
		return 0, true
	}
	count := bytes.Count(data, []byte{'\n'})
	if data[len(data)-1] != '\n' {
		count++
	}
	return count, true
}

func getDiff(cwd, requested string) (diff, error) {
	raw := strings.ReplaceAll(strings.TrimSpace(requested), "\\", "/")
	if raw == "" || strings.HasPrefix(raw, "/") || strings.ContainsRune(raw, 0) {
		return diff{}, gitErr("git_path_invalid", "Select a file inside the current Git working directory.", 400)
	}
	for _, part := range strings.Split(raw, "/") {
		if part == ".." {
			return diff{}, gitErr("git_path_invalid", "Select a file inside the current Git working directory.", 400)
		}
	}
	filePath := filepath.ToSlash(filepath.Clean(filepath.FromSlash(raw)))
	if filePath == "." || filePath == ".git" || strings.HasPrefix(filePath, ".git/") {
		return diff{}, gitErr("git_path_invalid", "Select a file inside the current Git working directory.", 400)
	}
	abs := filepath.Join(cwd, filepath.FromSlash(filePath))
	rootResolved, rootErr := filepath.EvalSymlinks(cwd)
	if rootErr != nil {
		return diff{}, rootErr
	}
	resolved, resolveErr := filepath.EvalSymlinks(abs)
	if resolveErr == nil {
		rel, relErr := filepath.Rel(rootResolved, resolved)
		if relErr != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return diff{}, gitErr("git_path_invalid", "Git diff path resolves outside the selected directory.", 400)
		}
	}
	repoStatus, err := getStatus(cwd)
	if err != nil {
		return diff{}, err
	}
	var selected *change
	for i := range repoStatus.Files {
		if repoStatus.Files[i].Path == filePath {
			selected = &repoStatus.Files[i]
			break
		}
	}
	if selected == nil {
		return diff{}, gitErr("git_file_unchanged", "This file has no current Git changes.", 404)
	}
	var patch []byte
	if selected.Status == "untracked" {
		patch, err = runGit(cwd, []string{"diff", "--no-index", "--no-ext-diff", "--no-color", "--unified=3", "--", os.DevNull, abs}, maxDiffBytes, true)
	} else {
		paths := []string{filePath}
		if selected.PreviousPath != "" {
			paths = []string{selected.PreviousPath, filePath}
		}
		patch, err = runGit(cwd, append([]string{"diff", "--no-ext-diff", "--no-color", "--unified=3", "--find-renames", "HEAD", "--"}, paths...), maxDiffBytes, true)
	}
	if err != nil {
		return diff{}, err
	}
	patchText := string(patch)
	binaryPatch := strings.Contains(patchText, "Binary files ") || strings.Contains(patchText, "GIT binary patch")
	truncated := len(patch) > maxRenderedDiffBytes
	additions, deletions := countPatch(patchText)
	var patchValue *string
	if !binaryPatch && !truncated {
		patchValue = &patchText
	}
	original := ""
	if selected.Status != "added" && selected.Status != "untracked" {
		prefix := getPrefix(cwd)
		repoPath := filePath
		if prefix != "" {
			repoPath = prefix + "/" + filePath
		}
		data, showErr := runGit(cwd, []string{"show", "HEAD:" + repoPath}, maxDiffTextBytes, false)
		if showErr == nil {
			original = string(data)
		}
	}
	modified := ""
	if selected.Status != "deleted" {
		data, readErr := os.ReadFile(abs)
		if readErr == nil {
			if len(data) > maxDiffTextBytes || bytes.Contains(data, []byte{0}) || !utf8.Valid(data) {
				binaryPatch = true
			} else {
				modified = string(data)
			}
		}
	}
	if binaryPatch {
		patchValue = nil
	}
	var previous *string
	if selected.PreviousPath != "" {
		previous = &selected.PreviousPath
	}
	var addValue, delValue *int
	if !binaryPatch {
		addValue = &additions
		delValue = &deletions
	}
	var originalValue, modifiedValue *string
	if !binaryPatch {
		originalValue = &original
		modifiedValue = &modified
	}
	return diff{Path: filePath, Status: selected.Status, PreviousPath: previous, Staged: selected.Staged, Unstaged: selected.Unstaged, Additions: addValue, Deletions: delValue, Binary: binaryPatch, Truncated: truncated, Patch: patchValue, OriginalText: originalValue, ModifiedText: modifiedValue}, nil
}
func countPatch(patch string) (int, int) {
	additions, deletions := 0, 0
	for _, line := range strings.Split(patch, "\n") {
		if strings.HasPrefix(line, "+++") || strings.HasPrefix(line, "---") {
			continue
		}
		if strings.HasPrefix(line, "+") {
			additions++
		} else if strings.HasPrefix(line, "-") {
			deletions++
		}
	}
	return additions, deletions
}
