package gitapi

import (
	"context"
	"encoding/base64"
	"strconv"
	"strings"
)

func encodeBase64(data []byte) string { return base64.StdEncoding.EncodeToString(data) }

// listIndex returns the staged index (git ls-files --stage), including unmerged stages.
func listIndex(ctx context.Context, cwd, path string, limit int) (map[string]any, error) {
	args := []string{"ls-files", "-z", "--stage", "--"}
	if path != "" {
		clean, err := repoRelativePath(path)
		if err != nil {
			return nil, err
		}
		args = append(args, clean)
	}
	raw, err := runGitContext(ctx, cwd, args, maxStatusBytes, false)
	if err != nil {
		return nil, err
	}
	entries := []map[string]any{}
	unmerged, truncated := 0, false
	for _, record := range strings.Split(strings.TrimSuffix(string(raw), "\x00"), "\x00") {
		meta, name, ok := strings.Cut(record, "\t")
		fields := strings.Fields(meta)
		if !ok || len(fields) != 3 {
			continue
		}
		stage, _ := strconv.Atoi(fields[2])
		if stage > 0 {
			unmerged++
		}
		if len(entries) >= limit {
			truncated = true
			continue
		}
		entries = append(entries, map[string]any{"mode": fields[0], "object": fields[1], "stage": stage, "path": name})
	}
	return map[string]any{"entries": entries, "unmerged": unmerged, "truncated": truncated}, nil
}

// listReflog returns the local movement history of a reference (default HEAD).
func listReflog(ctx context.Context, cwd, ref string, limit int) (map[string]any, error) {
	if ref == "" {
		ref = "HEAD"
	}
	if err := validRef(ref); err != nil {
		return nil, err
	}
	raw, err := runGitContext(ctx, cwd, []string{"log", "-g", "--no-show-signature", "-z", "-n", strconv.Itoa(limit), "--format=%H%x00%gd%x00%gs%x00%cI", ref, "--"}, maxStatusBytes, false)
	if err != nil {
		return nil, err
	}
	fields := strings.Split(strings.TrimSuffix(string(raw), "\x00"), "\x00")
	if len(raw) > 0 && len(fields)%4 != 0 {
		return nil, gitErr("git_output_invalid", "unexpected Git reflog output", 502)
	}
	entries := []map[string]any{}
	for i := 0; i+3 < len(fields); i += 4 {
		entries = append(entries, map[string]any{"commit": fields[i], "selector": fields[i+1], "message": fields[i+2], "date": fields[i+3]})
	}
	return map[string]any{"ref": ref, "entries": entries, "limit": limit}, nil
}

func isHexID(value string) bool {
	if len(value) != 40 && len(value) != 64 {
		return false
	}
	for _, r := range value {
		if !(r >= '0' && r <= '9' || r >= 'a' && r <= 'f') {
			return false
		}
	}
	return true
}

// blameFile returns per-line attribution (git blame --porcelain) for a file at ref.
func blameFile(ctx context.Context, cwd, ref, path string, start, end, limit int) (map[string]any, error) {
	clean, err := repoRelativePath(path)
	if err != nil {
		return nil, err
	}
	if ref != "" {
		if err := validRef(ref); err != nil {
			return nil, err
		}
	}
	args := []string{"blame", "--porcelain"}
	if start > 0 {
		last := end
		if last < start {
			last = start + limit - 1
		}
		args = append(args, "-L", strconv.Itoa(start)+","+strconv.Itoa(last))
	}
	if ref != "" {
		args = append(args, "--end-of-options", ref)
	}
	args = append(args, "--", clean)
	raw, err := runGitContext(ctx, cwd, args, maxDiffBytes, false)
	if err != nil {
		return nil, err
	}
	type commitMeta struct {
		author, email, summary string
		time                   int64
		boundary               bool
	}
	metas := map[string]*commitMeta{}
	var current string
	finalLine := 0
	lines := []map[string]any{}
	truncated := false
	for _, line := range strings.Split(string(raw), "\n") {
		if strings.HasPrefix(line, "\t") {
			if len(lines) >= limit {
				truncated = true
				break
			}
			meta := metas[current]
			lines = append(lines, map[string]any{"line": finalLine, "commit": current, "author": meta.author, "email": meta.email, "authoredAt": meta.time, "summary": meta.summary, "boundary": meta.boundary, "content": line[1:]})
			continue
		}
		fields := strings.Fields(line)
		if len(fields) >= 3 && isHexID(fields[0]) {
			current = fields[0]
			finalLine, _ = strconv.Atoi(fields[2])
			if metas[current] == nil {
				metas[current] = &commitMeta{}
			}
			continue
		}
		meta := metas[current]
		if meta == nil {
			continue
		}
		key, value, _ := strings.Cut(line, " ")
		switch key {
		case "author":
			meta.author = value
		case "author-mail":
			meta.email = strings.Trim(value, "<>")
		case "author-time":
			meta.time, _ = strconv.ParseInt(value, 10, 64)
		case "summary":
			meta.summary = value
		case "boundary":
			meta.boundary = true
		}
	}
	return map[string]any{"path": clean, "ref": ref, "lines": lines, "truncated": truncated}, nil
}
