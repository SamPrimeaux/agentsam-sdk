package execapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	procDefaultLimit = 200
	procMaxLimit     = 2000
)

type ProcessEntry struct {
	PID     int     `json:"pid"`
	PPID    int     `json:"ppid"`
	User    string  `json:"user"`
	CPU     float64 `json:"cpu_percent"`
	Mem     float64 `json:"mem_percent"`
	Elapsed string  `json:"elapsed"`
	Command string  `json:"command"`
}

// listProcesses reads the OS process table through ps(1). Windows has no ps,
// so it reports process_list_unsupported instead of guessing.
func listProcesses(ctx context.Context) ([]ProcessEntry, error) {
	if runtime.GOOS == "windows" {
		return nil, errors.New("process_list_unsupported")
	}
	out, err := exec.CommandContext(ctx, "ps", "-axo", "pid=,ppid=,user=,pcpu=,pmem=,etime=,command=").Output()
	if err != nil {
		return nil, err
	}
	return parseProcessTable(string(out)), nil
}

func parseProcessTable(table string) []ProcessEntry {
	entries := make([]ProcessEntry, 0, 256)
	for _, line := range strings.Split(table, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 7 {
			continue
		}
		pid, err1 := strconv.Atoi(fields[0])
		ppid, err2 := strconv.Atoi(fields[1])
		if err1 != nil || err2 != nil {
			continue
		}
		cpu, _ := strconv.ParseFloat(fields[3], 64)
		mem, _ := strconv.ParseFloat(fields[4], 64)
		entries = append(entries, ProcessEntry{
			PID: pid, PPID: ppid, User: fields[2], CPU: cpu, Mem: mem, Elapsed: fields[5],
			Command: strings.Join(fields[6:], " "),
		})
	}
	return entries
}

func signalFor(name string) (os.Signal, bool) {
	switch strings.ToLower(strings.TrimPrefix(strings.ToLower(strings.TrimSpace(name)), "sig")) {
	case "", "term":
		return syscall.SIGTERM, true
	case "int":
		return syscall.SIGINT, true
	case "hup":
		return syscall.SIGHUP, true
	case "kill":
		return syscall.SIGKILL, true
	}
	return nil, false
}

// ProcHandler lists and signals machine processes.
//
//	GET  /v1/proc?q=&limit=            filter by command substring
//	POST /v1/proc  {"pid":123,"signal":"term|int|hup|kill"}
//
// pid <= 1 and the daemon's own pid are refused.
func ProcHandler(checkAuth RequestAuthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if checkAuth == nil || !checkAuth(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "auth_required"})
			return
		}
		switch r.Method {
		case http.MethodGet:
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			defer cancel()
			entries, err := listProcesses(ctx)
			if err != nil {
				status := 500
				if err.Error() == "process_list_unsupported" {
					status = 501
				}
				writeJSON(w, status, map[string]any{"ok": false, "error": err.Error()})
				return
			}
			filter := strings.ToLower(r.URL.Query().Get("q"))
			limit := intQuery(r, "limit", procDefaultLimit)
			if limit > procMaxLimit {
				limit = procMaxLimit
			}
			out := make([]ProcessEntry, 0, limit)
			total := 0
			for _, entry := range entries {
				if filter != "" && !strings.Contains(strings.ToLower(entry.Command), filter) {
					continue
				}
				total++
				if len(out) < limit {
					out = append(out, entry)
				}
			}
			writeJSON(w, 200, map[string]any{"ok": true, "processes": out, "count": len(out), "total": total, "truncated": total > len(out)})
		case http.MethodPost:
			var input struct {
				PID    int    `json:"pid"`
				Signal string `json:"signal"`
			}
			if err := json.NewDecoder(io.LimitReader(r.Body, 4<<10)).Decode(&input); err != nil || input.PID == 0 {
				writeJSON(w, 400, map[string]any{"ok": false, "error": "input_invalid"})
				return
			}
			if input.PID <= 1 || input.PID == os.Getpid() {
				writeJSON(w, 400, map[string]any{"ok": false, "error": "pid_protected"})
				return
			}
			sig, ok := signalFor(input.Signal)
			if !ok {
				writeJSON(w, 400, map[string]any{"ok": false, "error": "signal_unsupported"})
				return
			}
			proc, err := os.FindProcess(input.PID)
			if err == nil {
				err = proc.Signal(sig)
			}
			if err != nil {
				status := 500
				code := "process_signal_failed"
				switch {
				case errors.Is(err, os.ErrProcessDone), strings.Contains(err.Error(), "no such process"):
					status, code = 404, "process_not_found"
				case errors.Is(err, os.ErrPermission), strings.Contains(err.Error(), "operation not permitted"):
					status, code = 403, "process_signal_not_permitted"
				}
				writeJSON(w, status, map[string]any{"ok": false, "error": code})
				return
			}
			name := strings.ToLower(strings.TrimPrefix(strings.ToLower(strings.TrimSpace(input.Signal)), "sig"))
			if name == "" {
				name = "term"
			}
			writeJSON(w, 200, map[string]any{"ok": true, "pid": input.PID, "signal": name})
		default:
			w.Header().Set("Allow", "GET, POST")
			writeJSON(w, 405, map[string]any{"ok": false, "error": "method_not_allowed"})
		}
	}
}
