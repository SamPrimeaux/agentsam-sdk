package gitapi

import (
	"context"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

func validRef(ref string) error {
	if len(ref) > 1024 || strings.HasPrefix(ref, "-") || strings.ContainsAny(ref, "\x00\r\n") {
		return gitErr("git_ref_invalid", "invalid Git revision", 400)
	}
	return nil
}

// repoRelativePath validates a slash-separated path inside the repository.
func repoRelativePath(raw string) (string, error) {
	raw = strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/")
	bad := gitErr("git_path_invalid", "Select a path inside the current Git working directory.", 400)
	if raw == "" || strings.HasPrefix(raw, "/") || strings.ContainsRune(raw, 0) {
		return "", bad
	}
	for _, part := range strings.Split(raw, "/") {
		if part == ".." {
			return "", bad
		}
	}
	clean := filepath.ToSlash(filepath.Clean(filepath.FromSlash(raw)))
	if clean == ".git" || strings.HasPrefix(clean, ".git/") {
		return "", bad
	}
	return clean, nil
}

func resolveCommit(ctx context.Context, cwd, ref string) (string, error) {
	if ref == "" {
		ref = "HEAD"
	}
	if err := validRef(ref); err != nil {
		return "", err
	}
	id, err := runGitContext(ctx, cwd, []string{"rev-parse", "--verify", "--end-of-options", ref + "^{commit}"}, 1024, false)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(id)), nil
}

func clampLimit(requested, fallback, ceiling int) int {
	if requested <= 0 {
		return fallback
	}
	return min(requested, ceiling)
}

// redactRemote removes credentials embedded in a remote URL, including tokens used as the user name.
func redactRemote(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.User == nil {
		return raw
	}
	parsed.User = nil
	return parsed.String()
}

// inspectRepo reports repository identity and state: where it is, what HEAD is,
// what operation is half-finished, the remotes, hooks that will run, and object database size.
func inspectRepo(ctx context.Context, cwd string) (map[string]any, error) {
	bareRaw, err := runGitContext(ctx, cwd, []string{"rev-parse", "--is-bare-repository"}, 64, false)
	if err != nil {
		return nil, err
	}
	bare := strings.TrimSpace(string(bareRaw)) == "true"
	value := func(args ...string) string {
		raw, err := runGitContext(ctx, cwd, args, maxStatusBytes, true)
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(raw))
	}
	out := map[string]any{"bare": bare}
	if !bare {
		out["topLevel"] = value("rev-parse", "--show-toplevel")
	}
	gitDir := value("rev-parse", "--absolute-git-dir")
	out["gitDir"] = gitDir
	out["commonDir"] = value("rev-parse", "--path-format=absolute", "--git-common-dir")
	out["shallow"] = value("rev-parse", "--is-shallow-repository") == "true"
	out["objectFormat"] = value("rev-parse", "--show-object-format")

	headRef := value("symbolic-ref", "-q", "HEAD")
	headCommit := value("rev-parse", "--verify", "-q", "HEAD")
	head := map[string]any{"commit": nil, "ref": nil, "detached": headRef == "" && headCommit != "", "unborn": headCommit == ""}
	if headRef != "" {
		head["ref"] = headRef
	}
	if headCommit != "" {
		head["commit"] = headCommit
	}
	out["head"] = head

	state := []string{}
	for name, label := range map[string]string{"MERGE_HEAD": "merge", "CHERRY_PICK_HEAD": "cherry-pick", "REVERT_HEAD": "revert", "BISECT_LOG": "bisect", "rebase-merge": "rebase", "rebase-apply": "rebase", "sequencer": "sequencer"} {
		if _, err := os.Stat(filepath.Join(gitDir, name)); err == nil && !slices.Contains(state, label) {
			state = append(state, label)
		}
	}
	slices.Sort(state)
	out["operationsInProgress"] = state

	remotes := map[string]map[string]string{}
	if raw := value("config", "--local", "--get-regexp", `^remote\..*\.(pushurl|url)$`); raw != "" {
		for _, line := range strings.Split(raw, "\n") {
			key, target, ok := strings.Cut(line, " ")
			if !ok {
				continue
			}
			key = strings.TrimPrefix(key, "remote.")
			for _, kind := range []string{"pushurl", "url"} {
				if name, found := strings.CutSuffix(key, "."+kind); found {
					if remotes[name] == nil {
						remotes[name] = map[string]string{}
					}
					remotes[name][kind] = redactRemote(target)
				}
			}
		}
	}
	out["remotes"] = remotes
	out["identity"] = map[string]bool{
		"userName": value("config", "--get", "user.name") != "", "userEmail": value("config", "--get", "user.email") != "",
		"signing": value("config", "--type=bool", "--get", "commit.gpgsign") == "true",
	}

	counts := map[string]int64{}
	for _, line := range strings.Split(value("count-objects", "-v"), "\n") {
		key, raw, ok := strings.Cut(line, ": ")
		if !ok {
			continue
		}
		if n, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64); err == nil {
			counts[key] = n
		}
	}
	out["objects"] = map[string]int64{
		"loose": counts["count"], "looseSizeKiB": counts["size"], "packed": counts["in-pack"], "packs": counts["packs"],
		"packSizeKiB": counts["size-pack"], "prunePackable": counts["prune-packable"], "garbage": counts["garbage"],
	}

	hooks := []string{}
	if hooksDir := value("rev-parse", "--git-path", "hooks"); hooksDir != "" {
		if !filepath.IsAbs(hooksDir) {
			hooksDir = filepath.Join(cwd, hooksDir)
		}
		if entries, err := os.ReadDir(hooksDir); err == nil {
			for _, entry := range entries {
				info, err := entry.Info()
				if err == nil && !entry.IsDir() && !strings.HasSuffix(entry.Name(), ".sample") && info.Mode()&0o111 != 0 {
					hooks = append(hooks, entry.Name())
				}
			}
		}
	}
	out["activeHooks"] = hooks
	stashes := 0
	if raw, err := runGitContext(ctx, cwd, []string{"rev-list", "-g", "--count", "refs/stash"}, 64, false); err == nil {
		stashes, _ = strconv.Atoi(strings.TrimSpace(string(raw)))
	}
	out["stashes"] = stashes
	return out, nil
}

const refFormat = "%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(HEAD)%00%(upstream)%00%(upstream:track)%00%(creatordate:iso-strict)%00%(subject)"

var namespacePrefixes = map[string][]string{
	"heads": {"refs/heads"}, "remotes": {"refs/remotes"}, "tags": {"refs/tags"},
	"notes": {"refs/notes"}, "stash": {"refs/stash"}, "all": nil,
}

// refPrefixes maps namespace names to ref prefixes; an empty result means every ref.
func refPrefixes(namespaces []string) ([]string, error) {
	if len(namespaces) == 0 {
		namespaces = []string{"heads", "remotes", "tags"}
	}
	var prefixes []string
	for _, name := range namespaces {
		group, ok := namespacePrefixes[name]
		if !ok {
			return nil, gitErr("git_namespace_invalid", "namespaces may contain heads, remotes, tags, notes, stash or all", 400)
		}
		if name == "all" {
			return nil, nil
		}
		prefixes = append(prefixes, group...)
	}
	return prefixes, nil
}

// listRefs is the single reference lister: git.refs and git.branches both project from it.
func listRefs(ctx context.Context, cwd string, prefixes []string, limit int) ([]map[string]any, error) {
	args := append([]string{"for-each-ref", "--sort=refname", "--count=" + strconv.Itoa(limit), "--format=" + refFormat}, prefixes...)
	raw, err := runGitContext(ctx, cwd, args, maxStatusBytes, false)
	if err != nil {
		return nil, err
	}
	rows := []map[string]any{}
	for _, line := range strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n") {
		if line == "" {
			continue
		}
		parts := strings.Split(line, "\x00")
		if len(parts) != 9 {
			return nil, gitErr("git_output_invalid", "unexpected Git ref output", 502)
		}
		ref := parts[0]
		commit := parts[1]
		if parts[3] != "" {
			commit = parts[3]
		}
		short := ref
		for _, prefix := range []string{"refs/heads/", "refs/remotes/", "refs/tags/"} {
			short = strings.TrimPrefix(short, prefix)
		}
		row := map[string]any{
			"ref": ref, "shortName": short, "object": parts[1], "type": parts[2], "commit": commit,
			"current": parts[4] == "*", "remote": strings.HasPrefix(ref, "refs/remotes/"),
			"tag": strings.HasPrefix(ref, "refs/tags/"), "annotated": parts[3] != "",
			"date": parts[7], "subject": parts[8],
		}
		if parts[5] != "" {
			row["upstream"], row["track"] = parts[5], strings.Trim(parts[6], "[]")
		}
		rows = append(rows, row)
	}
	return rows, nil
}

func listBranches(ctx context.Context, cwd string) (map[string]any, error) {
	rows, err := listRefs(ctx, cwd, []string{"refs/heads", "refs/remotes"}, 5000)
	if err != nil {
		return nil, err
	}
	branches := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		branches = append(branches, map[string]any{"ref": row["ref"], "commit": row["object"], "current": row["current"], "remote": row["remote"]})
	}
	return map[string]any{"branches": branches}, nil
}
