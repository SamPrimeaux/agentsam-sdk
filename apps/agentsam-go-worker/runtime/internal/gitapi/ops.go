package gitapi

import (
	"context"
	"encoding/json"
	"os/exec"
	"strconv"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/runtimeops"
)

// opInput is the union of fields the Git operations accept. Multi-word fields
// are accepted in camelCase and snake_case so every client convention works.
type opInput struct {
	CWD         string   `json:"cwd"`
	Ref         string   `json:"ref"`
	Path        string   `json:"path"`
	Limit       int      `json:"limit"`
	Namespaces  []string `json:"namespaces"`
	Recursive   bool     `json:"recursive"`
	StartLine   int      `json:"startLine"`
	EndLine     int      `json:"endLine"`
	Args        []string `json:"args"`
	Stdin       string   `json:"stdin"`
	Interactive bool     `json:"interactive"`
	Encoding    string   `json:"encoding"`

	MaxBytes           int  `json:"maxBytes"`
	TimeoutMs          int  `json:"timeoutMs"`
	MaxOutputBytes     int  `json:"maxOutputBytes"`
	AllowCodeExecution bool `json:"allowCodeExecution"`

	MaxBytesSnake           int  `json:"max_bytes"`
	TimeoutMsSnake          int  `json:"timeout_ms"`
	MaxOutputBytesSnake     int  `json:"max_output_bytes"`
	AllowCodeExecutionSnake bool `json:"allow_code_execution"`
	StartLineSnake          int  `json:"start_line"`
	EndLineSnake            int  `json:"end_line"`
}

func (in *opInput) normalize() {
	in.MaxBytes = max(in.MaxBytes, in.MaxBytesSnake)
	in.TimeoutMs = max(in.TimeoutMs, in.TimeoutMsSnake)
	in.MaxOutputBytes = max(in.MaxOutputBytes, in.MaxOutputBytesSnake)
	in.StartLine = max(in.StartLine, in.StartLineSnake)
	in.EndLine = max(in.EndLine, in.EndLineSnake)
	in.AllowCodeExecution = in.AllowCodeExecution || in.AllowCodeExecutionSnake
}

type operation func(ctx context.Context, in opInput) (any, error)

func inRepo(fn func(ctx context.Context, cwd string, in opInput) (any, error)) operation {
	return func(ctx context.Context, in opInput) (any, error) {
		cwd, err := resolveCWD(in.CWD)
		if err != nil {
			return nil, gitErr("git_cwd_invalid", err.Error(), 400)
		}
		return fn(ctx, cwd, in)
	}
}

func inspection(action string) operation {
	return inRepo(func(ctx context.Context, cwd string, in opInput) (any, error) {
		limit := ""
		if in.Limit > 0 {
			limit = strconv.Itoa(in.Limit)
		}
		return inspectRepository(ctx, cwd, action, in.Ref, limit)
	})
}

// fixedCommand accepts subcommand arguments only and shares the native execution
// policy, cancellation, output limits and receipt with git.execute.
func fixedCommand(command string) operation {
	return func(ctx context.Context, in opInput) (any, error) {
		in.Args = append([]string{command}, in.Args...)
		return execute(ctx, in)
	}
}

func handlers() map[string]operation {
	table := map[string]operation{
		"git.discover": func(ctx context.Context, in opInput) (any, error) { return discover(ctx, in.CWD) },
		"git.execute":  execute,
		"git.add": fixedCommand("add"),
		"git.commit": fixedCommand("commit"),
		"git.push": fixedCommand("push"),
		"git.pull": fixedCommand("pull"),
		"git.checkout": fixedCommand("checkout"),
		"git.stash": fixedCommand("stash"),
		"git.merge": fixedCommand("merge"),

		"git.inspect":  inRepo(func(ctx context.Context, cwd string, _ opInput) (any, error) { return inspectRepo(ctx, cwd) }),
		"git.status":   inRepo(func(_ context.Context, cwd string, _ opInput) (any, error) { return getStatus(cwd) }),
		"git.diff":     inRepo(func(_ context.Context, cwd string, in opInput) (any, error) { return getDiff(cwd, in.Path) }),
		"git.log":      inspection("log"), "git.resolve": inspection("resolve"), "git.worktrees": inspection("worktrees"),
		"git.branches": inRepo(func(ctx context.Context, cwd string, _ opInput) (any, error) { return listBranches(ctx, cwd) }),
		"git.refs": inRepo(func(ctx context.Context, cwd string, in opInput) (any, error) {
			prefixes, err := refPrefixes(in.Namespaces)
			if err != nil {
				return nil, err
			}
			rows, err := listRefs(ctx, cwd, prefixes, clampLimit(in.Limit, 500, 5000))
			return map[string]any{"refs": rows}, err
		}),
		"git.show": inRepo(func(ctx context.Context, cwd string, in opInput) (any, error) { return showCommit(ctx, cwd, in.Ref) }),
		"git.tree": inRepo(func(ctx context.Context, cwd string, in opInput) (any, error) {
			return listTree(ctx, cwd, in.Ref, in.Path, in.Recursive, clampLimit(in.Limit, 1000, 10000))
		}),
		"git.object": inRepo(func(ctx context.Context, cwd string, in opInput) (any, error) {
			return readObject(ctx, cwd, in.Ref, clampLimit(in.MaxBytes, 1<<20, 8<<20))
		}),
		"git.index": inRepo(func(ctx context.Context, cwd string, in opInput) (any, error) {
			return listIndex(ctx, cwd, in.Path, clampLimit(in.Limit, 2000, 50000))
		}),
		"git.reflog": inRepo(func(ctx context.Context, cwd string, in opInput) (any, error) {
			return listReflog(ctx, cwd, in.Ref, clampLimit(in.Limit, 50, 1000))
		}),
		"git.blame": inRepo(func(ctx context.Context, cwd string, in opInput) (any, error) {
			return blameFile(ctx, cwd, in.Ref, in.Path, in.StartLine, in.EndLine, clampLimit(in.Limit, 2000, 20000))
		}),
	}
	for name, command := range nativeCommands {
		table[name] = fixedCommand(command)
	}
	return table
}

// OperationAvailable distinguishes installed commands from the contract inventory.
func OperationAvailable(name string) bool {
	if command, ok := nativeCommands[name]; ok {
		return installedCommands(context.Background())[command]
	}
	return true
}

func toRuntimeError(err error) error {
	if failure, ok := err.(*gitFailure); ok {
		return runtimeops.NewError(failure.status, failure.code, failure.message)
	}
	return err
}

// Register adds every canonical Git operation to the runtime operation registry.
func Register(registry *runtimeops.Registry) {
	table := handlers()
	for _, name := range Operations {
		run, ok := table[name]
		if !ok {
			panic("gitapi: no handler for " + name)
		}
		registry.Register(name, func(ctx context.Context, raw json.RawMessage) (any, error) {
			var in opInput
			if err := json.Unmarshal(raw, &in); err != nil {
				return nil, runtimeops.NewError(400, "invalid_input", "input must be a JSON object: "+err.Error())
			}
			in.normalize()
			result, err := run(ctx, in)
			return result, toRuntimeError(err)
		})
	}
}

// Capabilities reports whether native Git is usable. The operation list itself
// is advertised from the registry, not duplicated here.
func Capabilities() map[string]any {
	_, err := exec.LookPath("git")
	return map[string]any{"git": err == nil}
}
