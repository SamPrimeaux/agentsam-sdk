package gitapi

import (
	"bytes"
	"context"
	"strconv"
	"strings"
	"unicode/utf8"
)

const showFormat = "%H%x00%T%x00%P%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%s%x00%B"

func parseNameStatus(raw []byte) []map[string]any {
	tokens := strings.Split(strings.TrimSuffix(string(raw), "\x00"), "\x00")
	rows := []map[string]any{}
	for i := 0; i < len(tokens); {
		status := tokens[i]
		i++
		if status == "" {
			continue
		}
		row := map[string]any{"status": status[:1]}
		if len(status) > 1 {
			if score, err := strconv.Atoi(status[1:]); err == nil {
				row["similarity"] = score
			}
		}
		if (status[0] == 'R' || status[0] == 'C') && i+1 < len(tokens) {
			row["previousPath"], row["path"] = tokens[i], tokens[i+1]
			i += 2
		} else if i < len(tokens) {
			row["path"] = tokens[i]
			i++
		}
		rows = append(rows, row)
	}
	return rows
}

// showCommit returns one commit's metadata and changed files (against its first parent).
func showCommit(ctx context.Context, cwd, ref string) (map[string]any, error) {
	id, err := resolveCommit(ctx, cwd, ref)
	if err != nil {
		return nil, err
	}
	raw, err := runGitContext(ctx, cwd, []string{"show", "-s", "--no-show-signature", "--no-notes", "--format=" + showFormat, id}, maxDiffBytes, false)
	if err != nil {
		return nil, err
	}
	fields := strings.SplitN(string(raw), "\x00", 11)
	if len(fields) != 11 {
		return nil, gitErr("git_output_invalid", "unexpected Git show output", 502)
	}
	parents := strings.Fields(fields[2])
	base := []string{"diff-tree", "-r", "-z", "--no-commit-id", "-M"}
	target := []string{"--root", id}
	if len(parents) > 0 {
		target = []string{parents[0], id}
	}
	names, err := runGitContext(ctx, cwd, append(append([]string{}, base...), append([]string{"--name-status"}, target...)...), maxDiffBytes, false)
	if err != nil {
		return nil, err
	}
	numbers, err := runGitContext(ctx, cwd, append(append([]string{}, base...), append([]string{"--numstat"}, target...)...), maxDiffBytes, false)
	if err != nil {
		return nil, err
	}
	counts := map[string]struct{ add, del *int }{}
	parseNumstat(numbers, "", counts)
	files := parseNameStatus(names)
	truncated := len(files) > 1000
	if truncated {
		files = files[:1000]
	}
	for _, file := range files {
		if c, ok := counts[file["path"].(string)]; ok {
			file["additions"], file["deletions"] = c.add, c.del
		}
	}
	return map[string]any{
		"commit": fields[0], "tree": fields[1], "parents": parents,
		"author":    map[string]string{"name": fields[3], "email": fields[4], "date": fields[5]},
		"committer": map[string]string{"name": fields[6], "email": fields[7], "date": fields[8]},
		"subject":   fields[9], "message": strings.TrimRight(fields[10], "\n"),
		"files": files, "filesTruncated": truncated,
	}, nil
}

// listTree lists a tree-ish's entries (git ls-tree) with object ids and sizes.
func listTree(ctx context.Context, cwd, ref, path string, recursive bool, limit int) (map[string]any, error) {
	if ref == "" {
		ref = "HEAD"
	}
	if err := validRef(ref); err != nil {
		return nil, err
	}
	treeish, err := runGitContext(ctx, cwd, []string{"rev-parse", "--verify", "--end-of-options", ref + "^{tree}"}, 1024, false)
	if err != nil {
		return nil, err
	}
	args := []string{"ls-tree", "-z", "-l"}
	if recursive {
		args = append(args, "-r")
	}
	args = append(args, strings.TrimSpace(string(treeish)), "--")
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
	truncated := false
	for _, record := range strings.Split(strings.TrimSuffix(string(raw), "\x00"), "\x00") {
		meta, name, ok := strings.Cut(record, "\t")
		fields := strings.Fields(meta)
		if !ok || len(fields) != 4 {
			continue
		}
		if len(entries) >= limit {
			truncated = true
			break
		}
		entry := map[string]any{"mode": fields[0], "type": fields[1], "object": fields[2], "path": name}
		if size, err := strconv.ParseInt(fields[3], 10, 64); err == nil {
			entry["size"] = size
		}
		entries = append(entries, entry)
	}
	return map[string]any{"ref": ref, "tree": strings.TrimSpace(string(treeish)), "entries": entries, "truncated": truncated}, nil
}

// readObject returns an object's type, size and content. Blobs are bounded by maxBytes.
func readObject(ctx context.Context, cwd, ref string, maxBytes int) (map[string]any, error) {
	if err := validRef(ref); err != nil || ref == "" {
		return nil, gitErr("git_ref_invalid", "ref is required: an object id or revision such as HEAD:path/to/file", 400)
	}
	oidRaw, err := runGitContext(ctx, cwd, []string{"rev-parse", "--verify", "--end-of-options", ref}, 1024, false)
	if err != nil {
		return nil, err
	}
	oid := strings.TrimSpace(string(oidRaw))
	typeRaw, err := runGitContext(ctx, cwd, []string{"cat-file", "-t", oid}, 64, false)
	if err != nil {
		return nil, err
	}
	sizeRaw, err := runGitContext(ctx, cwd, []string{"cat-file", "-s", oid}, 64, false)
	if err != nil {
		return nil, err
	}
	objectType := strings.TrimSpace(string(typeRaw))
	size, _ := strconv.ParseInt(strings.TrimSpace(string(sizeRaw)), 10, 64)
	args := []string{"cat-file", "-p", oid}
	if objectType == "blob" {
		args = []string{"cat-file", "blob", oid}
	}
	run, err := runProcess(ctx, cwd, args, "", maxBytes, defaultExecTimeout)
	if err != nil {
		return nil, err
	}
	if run.ExitCode != 0 {
		return nil, gitErr("git_command_failed", strings.TrimSpace(string(run.Stderr)), 400)
	}
	result := map[string]any{"object": oid, "type": objectType, "size": size, "truncated": run.StdoutTruncated}
	if utf8.Valid(run.Stdout) && !bytes.Contains(run.Stdout, []byte{0}) {
		result["encoding"], result["content"] = "utf8", string(run.Stdout)
	} else {
		result["encoding"], result["content"] = "base64", encodeBase64(run.Stdout)
	}
	return result, nil
}
