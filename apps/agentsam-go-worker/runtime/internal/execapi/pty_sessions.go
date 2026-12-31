package execapi

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"
	"github.com/gorilla/websocket"
)

const (
	ptyOutputBufferBytes = 512 << 10
	ptySessionIdleTTL    = 24 * time.Hour
	ptyExitedSessionTTL  = 30 * time.Minute
)

type RequestAuthChecker func(*http.Request) bool

type PTYSessionSnapshot struct {
	ID        string    `json:"id"`
	State     string    `json:"state"`
	CWD       string    `json:"cwd"`
	Shell     string    `json:"shell"`
	CreatedAt time.Time `json:"created_at"`
	// StartedAt is when the daemon started the shell process; PID is that
	// process. Together they let a client prove a reattach landed on the
	// same process and recognize a daemon restart (new PID/started_at).
	PID       int        `json:"pid,omitempty"`
	StartedAt time.Time  `json:"started_at"`
	Attached  bool       `json:"attached"`
	Cols      int        `json:"cols"`
	Rows      int        `json:"rows"`
	ExitCode  *int       `json:"exit_code,omitempty"`
	ExitedAt  *time.Time `json:"exited_at,omitempty"`
}

type ptyOutputChunk struct {
	data []byte
}

type ptyClient struct {
	conn *websocket.Conn
	mu   sync.Mutex
}

func (c *ptyClient) write(kind int, data []byte) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return c.conn.WriteMessage(kind, data)
}

type managedPTYSession struct {
	id        string
	cwd       string
	shell     string
	cmd       *exec.Cmd
	master    *os.File
	createdAt time.Time

	mu              sync.Mutex
	cols            int
	rows            int
	state           string
	exitCode        *int
	exitedAt        *time.Time
	lastActive      time.Time
	clients         map[*ptyClient]struct{}
	grpcAttachments int
	outputEnded     bool
	output          []ptyOutputChunk
	outputSize      int
	outputTotal     int64
	finishOnce      sync.Once
}

type PTYSessionManager struct {
	// ensureMu serializes EnsureShell so two callers asking for the same shell
	// in the same directory get one session, not two.
	ensureMu sync.Mutex
	mu       sync.RWMutex
	sessions map[string]*managedPTYSession
	stop     chan struct{}
	stopOnce sync.Once
}

func NewPTYSessionManager() *PTYSessionManager {
	manager := &PTYSessionManager{
		sessions: make(map[string]*managedPTYSession),
		stop:     make(chan struct{}),
	}
	go manager.pruneLoop()
	return manager
}

func newPTYSessionID() (string, error) {
	var bytes [16]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return "", err
	}
	return "pty_" + hex.EncodeToString(bytes[:]), nil
}

func (m *PTYSessionManager) Create(cwd string, cols, rows int) (*managedPTYSession, error) {
	return m.create(cwd, cols, rows, nil, "")
}

// resolveShell turns a shell name (bash, zsh, fish, ...) or absolute path into
// the executable that will run. An empty name keeps the daemon's default: the
// $SHELL of the account that runs it.
func resolveShell(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		shell := strings.TrimSpace(os.Getenv("SHELL"))
		if shell == "" {
			shell = "/bin/zsh"
		}
		if _, err := os.Stat(shell); err == nil {
			return shell, nil
		}
		if resolved, err := exec.LookPath(shell); err == nil {
			return resolved, nil
		}
		if bash, err := exec.LookPath("bash"); err == nil {
			return bash, nil
		}
		return "", errors.New("terminal_shell_unavailable")
	}
	resolved, err := exec.LookPath(name)
	if err != nil {
		return "", errors.New("terminal_shell_unavailable")
	}
	return resolved, nil
}

func normalizePTYCwd(cwd string) (string, error) {
	cwd = resolvePTYCwd(strings.TrimSpace(cwd))
	if cwd == "" {
		return "", errors.New("terminal_cwd_unavailable")
	}
	return filepath.Abs(cwd)
}

// EnsureShell is the start-or-reuse entry point: it returns the running
// session that already holds this shell in this directory, and starts one only
// when there is none. reused tells the caller which happened. With reuse false
// it always starts a new session. A session whose shell has exited is never
// reused.
func (m *PTYSessionManager) EnsureShell(cwd string, cols, rows int, shell string, reuse bool) (PTYSessionSnapshot, bool, error) {
	m.ensureMu.Lock()
	defer m.ensureMu.Unlock()
	path, err := resolveShell(shell)
	if err != nil {
		return PTYSessionSnapshot{}, false, err
	}
	absolute, err := normalizePTYCwd(cwd)
	if err != nil {
		return PTYSessionSnapshot{}, false, err
	}
	if reuse {
		var found *managedPTYSession
		m.mu.RLock()
		for _, candidate := range m.sessions {
			snap := candidate.snapshot()
			if snap.State == "running" && snap.Shell == path && snap.CWD == absolute {
				if found == nil || snap.CreatedAt.Before(found.createdAt) {
					found = candidate
				}
			}
		}
		m.mu.RUnlock()
		if found != nil {
			return found.snapshot(), true, nil
		}
	}
	session, err := m.create(absolute, cols, rows, nil, path)
	if err != nil {
		return PTYSessionSnapshot{}, false, err
	}
	return session.snapshot(), false, nil
}

// CreateCommand starts a persistent PTY session that runs argv instead of the
// login shell, for example an interactive shell inside a container. The session
// is managed exactly like any other: list, input, output, signal and close.
func (m *PTYSessionManager) CreateCommand(cwd string, cols, rows int, argv []string) (PTYSessionSnapshot, error) {
	if len(argv) == 0 || strings.TrimSpace(argv[0]) == "" {
		return PTYSessionSnapshot{}, errors.New("terminal_command_required")
	}
	session, err := m.create(cwd, cols, rows, argv, "")
	if err != nil {
		return PTYSessionSnapshot{}, err
	}
	return session.snapshot(), nil
}

func (m *PTYSessionManager) create(cwd string, cols, rows int, argv []string, shellName string) (*managedPTYSession, error) {
	if runtime.GOOS == "windows" {
		return nil, errors.New("native_conpty_unavailable")
	}
	cwd = resolvePTYCwd(strings.TrimSpace(cwd))
	if cwd == "" {
		return nil, errors.New("terminal_cwd_unavailable")
	}
	absolute, err := filepath.Abs(cwd)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(absolute)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, errors.New("terminal_cwd_not_directory")
	}

	shell, err := resolveShell(shellName)
	if err != nil {
		return nil, err
	}
	id, err := newPTYSessionID()
	if err != nil {
		return nil, err
	}
	if cols < 1 || cols > 500 {
		cols = 80
	}
	if rows < 1 || rows > 300 {
		rows = 24
	}

	cmd := exec.Command(shell)
	if len(argv) > 0 {
		cmd = exec.Command(argv[0], argv[1:]...)
		shell = argv[0]
	}
	cmd.Dir = absolute
	cmd.Env = append(os.Environ(), "TERM=xterm-256color", "AGENTSAM_PTY_SESSION_ID="+id)
	master, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	session := &managedPTYSession{
		id: id, cwd: absolute, shell: shell, cmd: cmd, master: master, createdAt: now, cols: cols, rows: rows,
		state: "running", lastActive: now, clients: make(map[*ptyClient]struct{}),
	}
	m.mu.Lock()
	m.sessions[id] = session
	m.mu.Unlock()

	go session.readOutput()
	go func() {
		err := cmd.Wait()
		exitCode := 0
		if err != nil {
			if exit, ok := err.(*exec.ExitError); ok {
				exitCode = exit.ExitCode()
			} else {
				exitCode = -1
			}
		}
		session.finish(exitCode)
	}()
	return session, nil
}

func (s *managedPTYSession) pid() int {
	if s.cmd != nil && s.cmd.Process != nil {
		return s.cmd.Process.Pid
	}
	return 0
}

func (s *managedPTYSession) snapshot() PTYSessionSnapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	return PTYSessionSnapshot{
		ID: s.id, State: s.state, CWD: s.cwd, Shell: s.shell, CreatedAt: s.createdAt,
		PID: s.pid(), StartedAt: s.createdAt,
		Attached: len(s.clients) > 0 || s.grpcAttachments > 0, Cols: s.cols, Rows: s.rows, ExitCode: s.exitCode, ExitedAt: s.exitedAt,
	}
}

func (s *managedPTYSession) readOutput() {
	defer func() { s.mu.Lock(); s.outputEnded = true; s.mu.Unlock() }()
	buffer := make([]byte, 8192)
	for {
		n, err := s.master.Read(buffer)
		if n > 0 {
			s.publish(buffer[:n])
		}
		if err != nil {
			if err != io.EOF { /* PTY commonly reports EIO after child exit. */
			}
			return
		}
	}
}

func (s *managedPTYSession) publish(data []byte) {
	chunk := append([]byte(nil), data...)
	s.mu.Lock()
	s.lastActive = time.Now().UTC()
	s.output = append(s.output, ptyOutputChunk{data: chunk})
	s.outputSize += len(chunk)
	s.outputTotal += int64(len(chunk))
	for s.outputSize > ptyOutputBufferBytes && len(s.output) > 1 {
		s.outputSize -= len(s.output[0].data)
		s.output = s.output[1:]
	}
	clients := make([]*ptyClient, 0, len(s.clients))
	for client := range s.clients {
		clients = append(clients, client)
	}
	s.mu.Unlock()
	for _, client := range clients {
		if err := client.write(websocket.BinaryMessage, chunk); err != nil {
			s.detach(client)
		}
	}
}

func (s *managedPTYSession) finish(exitCode int) {
	s.finishOnce.Do(func() {
		now := time.Now().UTC()
		s.mu.Lock()
		if s.state == "closed" {
			s.mu.Unlock()
			return
		}
		s.state = "exited"
		s.exitCode = &exitCode
		s.exitedAt = &now
		s.lastActive = now
		clients := make([]*ptyClient, 0, len(s.clients))
		for client := range s.clients {
			clients = append(clients, client)
		}
		s.mu.Unlock()
		message := mustJSON(map[string]any{"type": "exit", "session_id": s.id, "exit_code": exitCode})
		for _, client := range clients {
			if err := client.write(websocket.TextMessage, message); err != nil {
				s.detach(client)
			}
		}
	})
}

func (s *managedPTYSession) attach(conn *websocket.Conn, replay bool) {
	client := &ptyClient{conn: conn}
	s.mu.Lock()
	if s.state == "closed" {
		s.mu.Unlock()
		_ = client.write(websocket.TextMessage, mustJSON(map[string]any{"type": "error", "code": "pty_session_closed", "message": "Terminal session is closed."}))
		_ = conn.Close()
		return
	}
	s.clients[client] = struct{}{}
	s.lastActive = time.Now().UTC()
	chunks := append([]ptyOutputChunk(nil), s.output...)
	snapshot := PTYSessionSnapshot{ID: s.id, State: s.state, CWD: s.cwd, Shell: s.shell, CreatedAt: s.createdAt, PID: s.pid(), StartedAt: s.createdAt, Attached: true, Cols: s.cols, Rows: s.rows, ExitCode: s.exitCode, ExitedAt: s.exitedAt}
	s.mu.Unlock()

	// Serialize initial state and replay against live output broadcasts.
	client.mu.Lock()
	_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	_ = conn.WriteMessage(websocket.TextMessage, mustJSON(map[string]any{
		"type": "session_attached", "session_id": snapshot.ID, "state": snapshot.State,
		"cwd": snapshot.CWD, "shell": snapshot.Shell, "created_at": snapshot.CreatedAt,
		"pid": snapshot.PID, "started_at": snapshot.StartedAt,
		"exit_code": snapshot.ExitCode,
	}))
	if replay {
		for _, chunk := range chunks {
			if err := conn.WriteMessage(websocket.BinaryMessage, chunk.data); err != nil {
				break
			}
		}
	}
	client.mu.Unlock()

	defer func() { s.detach(client); _ = conn.Close() }()
	for {
		kind, data, err := conn.ReadMessage()
		if err != nil {
			return
		}
		switch kind {
		case websocket.BinaryMessage:
			s.writeInput(data)
		case websocket.TextMessage:
			var control struct {
				Type string `json:"type"`
				Cols int    `json:"cols"`
				Rows int    `json:"rows"`
			}
			if json.Unmarshal(data, &control) == nil {
				switch control.Type {
				case "resize":
					if control.Cols > 0 && control.Rows > 0 {
						_ = s.resize(control.Cols, control.Rows)
					}
					continue
				case "close":
					s.stop()
					return
				}
			}
			s.writeInput(data)
		}
	}
}

// resize applies a new window size and records it so the session snapshot
// (and therefore the terminal_sessions row the Worker maintains) stays
// truthful about the size the shell actually sees.
func (s *managedPTYSession) resize(cols, rows int) error {
	if cols < 1 || cols > 500 {
		cols = 80
	}
	if rows < 1 || rows > 300 {
		rows = 24
	}
	if err := pty.Setsize(s.master, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)}); err != nil {
		return err
	}
	s.mu.Lock()
	s.cols = cols
	s.rows = rows
	s.lastActive = time.Now().UTC()
	s.mu.Unlock()
	return nil
}

func (s *managedPTYSession) writeInput(data []byte) {
	_ = s.writeInputChecked(data)
}

func (s *managedPTYSession) writeInputChecked(data []byte) error {
	s.mu.Lock()
	running := s.state == "running"
	s.lastActive = time.Now().UTC()
	s.mu.Unlock()
	if !running {
		return errors.New("pty_session_not_running")
	}
	n, err := s.master.Write(data)
	if err == nil && n != len(data) {
		return io.ErrShortWrite
	}
	return err
}

func (s *managedPTYSession) detach(client *ptyClient) {
	s.mu.Lock()
	delete(s.clients, client)
	s.lastActive = time.Now().UTC()
	s.mu.Unlock()
}

func (s *managedPTYSession) stop() {
	s.mu.Lock()
	if s.state == "closed" {
		s.mu.Unlock()
		return
	}
	s.state = "closed"
	cmd := s.cmd
	master := s.master
	clients := make([]*ptyClient, 0, len(s.clients))
	for client := range s.clients {
		clients = append(clients, client)
	}
	s.mu.Unlock()
	for _, client := range clients {
		_ = client.write(websocket.TextMessage, mustJSON(map[string]any{"type": "closed", "session_id": s.id}))
		_ = client.conn.Close()
	}
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	if master != nil {
		_ = master.Close()
	}
}

func (m *PTYSessionManager) Get(id string) (*managedPTYSession, bool) {
	m.mu.RLock()
	session, ok := m.sessions[id]
	m.mu.RUnlock()
	return session, ok
}

func (m *PTYSessionManager) List() []PTYSessionSnapshot {
	m.mu.RLock()
	sessions := make([]*managedPTYSession, 0, len(m.sessions))
	for _, session := range m.sessions {
		sessions = append(sessions, session)
	}
	m.mu.RUnlock()
	result := make([]PTYSessionSnapshot, 0, len(sessions))
	for _, session := range sessions {
		result = append(result, session.snapshot())
	}
	return result
}

func (m *PTYSessionManager) Close(id string) bool {
	m.mu.Lock()
	session, ok := m.sessions[id]
	if ok {
		delete(m.sessions, id)
	}
	m.mu.Unlock()
	if ok {
		session.stop()
	}
	return ok
}

func (m *PTYSessionManager) CloseAll() {
	m.stopOnce.Do(func() { close(m.stop) })
	m.mu.Lock()
	sessions := make([]*managedPTYSession, 0, len(m.sessions))
	for _, session := range m.sessions {
		sessions = append(sessions, session)
	}
	m.sessions = make(map[string]*managedPTYSession)
	m.mu.Unlock()
	for _, session := range sessions {
		session.stop()
	}
}

func (m *PTYSessionManager) pruneLoop() {
	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-m.stop:
			return
		case now := <-ticker.C:
			m.mu.Lock()
			var expired []*managedPTYSession
			for id, session := range m.sessions {
				session.mu.Lock()
				state, attached, lastActive, exitedAt := session.state, len(session.clients) > 0 || session.grpcAttachments > 0, session.lastActive, session.exitedAt
				session.mu.Unlock()
				expiredSession := state == "exited" && exitedAt != nil && now.Sub(*exitedAt) > ptyExitedSessionTTL
				idleSession := !attached && state == "running" && now.Sub(lastActive) > ptySessionIdleTTL
				if expiredSession || idleSession {
					delete(m.sessions, id)
					expired = append(expired, session)
				}
			}
			m.mu.Unlock()
			for _, session := range expired {
				session.stop()
			}
		}
	}
}

// PersistentPTYHandler attaches to an existing machine-owned PTY session or
// creates one when session_id is omitted. WebSocket disconnect only detaches.
func PersistentPTYHandler(checkAuth PTYAuthChecker, manager *PTYSessionManager) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if checkAuth == nil || !checkAuth(r.URL.Query().Get("token")) {
			http.Error(w, "missing or invalid pairing token", http.StatusUnauthorized)
			return
		}
		sessionID := strings.TrimSpace(r.URL.Query().Get("session_id"))
		var session *managedPTYSession
		if sessionID == "" {
			created, err := manager.create(r.URL.Query().Get("cwd"), intQuery(r, "cols", 80), intQuery(r, "rows", 24), nil, r.URL.Query().Get("shell"))
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			session = created
		} else {
			found, ok := manager.Get(sessionID)
			if !ok {
				// The daemon no longer owns this session (restart, close, or
				// prune). Never silently substitute a fresh shell for the
				// persisted identity: upgrade so the client can read the
				// reason, then let it offer a new session explicitly.
				conn, err := upgrader.Upgrade(w, r, nil)
				if err != nil {
					return
				}
				_ = conn.WriteMessage(websocket.TextMessage, mustJSON(map[string]any{
					"type": "error", "code": "pty_session_not_found",
					"session_id": sessionID,
					"message":    "Terminal session is gone (the daemon restarted or the session was closed). Start a new shell to continue.",
				}))
				_ = conn.Close()
				return
			}
			session = found
		}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		session.attach(conn, r.URL.Query().Get("replay") != "0")
	}
}

func PTYSessionsHandler(checkAuth RequestAuthChecker, manager *PTYSessionManager) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if checkAuth == nil || !checkAuth(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "auth_required"})
			return
		}
		path := strings.Trim(strings.TrimPrefix(r.URL.Path, "/v1/pty/sessions"), "/")
		if path == "" {
			switch r.Method {
			case http.MethodGet:
				writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sessions": manager.List()})
			case http.MethodPost:
				var input struct {
					CWD  string `json:"cwd"`
					Cols int    `json:"cols"`
					Rows int    `json:"rows"`
					// Shell picks bash, zsh, fish, ... (name or absolute path); empty keeps the default.
					Shell string `json:"shell"`
					// Reuse returns the running session that already holds this shell in this directory.
					Reuse bool `json:"reuse"`
				}
				if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&input); err != nil {
					writeJSON(w, 400, map[string]any{"ok": false, "error": "input_invalid"})
					return
				}
				session, reused, err := manager.EnsureShell(input.CWD, input.Cols, input.Rows, input.Shell, input.Reuse)
				if err != nil {
					writeJSON(w, 400, map[string]any{"ok": false, "error": err.Error()})
					return
				}
				status := 201
				if reused {
					status = 200
				}
				writeJSON(w, status, map[string]any{"ok": true, "session": session, "reused": reused})
			default:
				w.Header().Set("Allow", "GET, POST")
				writeJSON(w, 405, map[string]any{"ok": false, "error": "method_not_allowed"})
			}
			return
		}
		parts := strings.Split(path, "/")
		id := parts[0]
		if id == "" {
			writeJSON(w, 400, map[string]any{"ok": false, "error": "session_id_required"})
			return
		}
		if len(parts) > 1 && parts[1] != "" {
			handlePTYSessionAction(w, r, manager, id, parts[1])
			return
		}
		switch r.Method {
		case http.MethodGet:
			session, ok := manager.Get(id)
			if !ok {
				writeJSON(w, 404, map[string]any{"ok": false, "error": "pty_session_not_found"})
				return
			}
			writeJSON(w, 200, map[string]any{"ok": true, "session": session.snapshot()})
		case http.MethodDelete:
			if !manager.Close(id) {
				writeJSON(w, 404, map[string]any{"ok": false, "error": "pty_session_not_found"})
				return
			}
			writeJSON(w, 200, map[string]any{"ok": true, "closed": true, "session_id": id})
		default:
			w.Header().Set("Allow", "GET, DELETE")
			writeJSON(w, 405, map[string]any{"ok": false, "error": "method_not_allowed"})
		}
	})
}

func intQuery(r *http.Request, key string, fallback int) int {
	value, err := strconv.Atoi(r.URL.Query().Get(key))
	if err != nil || value < 1 {
		return fallback
	}
	return value
}

// readOutputFrom returns buffered output starting at an absolute byte offset.
// Offsets count every byte the session has produced since it started, so a
// caller keeps next_offset and asks only for what is new. When the requested
// offset has already been dropped from the ring buffer, reading starts at the
// oldest byte still held and truncated is true.
func (s *managedPTYSession) readOutputFrom(offset int64, limit int) (data []byte, start, next, total int64, truncated bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	total = s.outputTotal
	oldest := total - int64(s.outputSize)
	if offset < 0 {
		offset = total - int64(limit)
	}
	if offset < oldest {
		offset = oldest
		truncated = true
	}
	if offset > total {
		offset = total
	}
	if offset == total {
		return nil, offset, offset, total, truncated
	}
	joined := make([]byte, 0, s.outputSize)
	for _, chunk := range s.output {
		joined = append(joined, chunk.data...)
	}
	from := int(offset - oldest)
	end := from + limit
	if end > len(joined) {
		end = len(joined)
	}
	data = append([]byte(nil), joined[from:end]...)
	return data, offset, offset + int64(len(data)), total, truncated
}

func (s *managedPTYSession) signal(name string) error {
	s.mu.Lock()
	cmd := s.cmd
	master := s.master
	running := s.state == "running"
	s.mu.Unlock()
	if !running || cmd == nil || cmd.Process == nil {
		return errors.New("pty_session_not_running")
	}
	switch strings.ToLower(strings.TrimPrefix(strings.ToLower(name), "sig")) {
	case "int":
		// Interrupt whatever is in the foreground (Ctrl-C semantics); fall back
		// to the shell when the foreground group cannot be determined.
		if err := signalForeground(master, syscall.SIGINT); err == nil {
			return nil
		}
		return cmd.Process.Signal(syscall.SIGINT)
	case "term":
		return cmd.Process.Signal(syscall.SIGTERM)
	case "hup":
		return cmd.Process.Signal(syscall.SIGHUP)
	case "kill":
		return cmd.Process.Signal(syscall.SIGKILL)
	}
	return errors.New("signal_unsupported")
}

const (
	ptyOutputDefaultLimit = 16000
	ptyOutputMaxLimit     = 64000
	ptyInputMaxBytes      = 64 << 10
)

// handlePTYSessionAction serves the request/response surface of a session so
// clients without a websocket (the RC MCP server, the CLI) can drive it:
//
//	GET  /v1/pty/sessions/{id}/output?offset=&limit=
//	POST /v1/pty/sessions/{id}/input   {"data": "...", "enter": true}
//	POST /v1/pty/sessions/{id}/signal  {"signal": "int|term|hup|kill"}
//	POST /v1/pty/sessions/{id}/resize  {"cols": 120, "rows": 40}
//
// This is the canonical PTY session surface every agentsamd implementation
// (Go, Rust, Python) serves identically; see
// protocol/runtime/pty-sessions.conformance.v1.json.
func handlePTYSessionAction(w http.ResponseWriter, r *http.Request, manager *PTYSessionManager, id, action string) {
	session, ok := manager.Get(id)
	if !ok {
		writeJSON(w, 404, map[string]any{"ok": false, "error": "pty_session_not_found"})
		return
	}
	switch action {
	case "output":
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			writeJSON(w, 405, map[string]any{"ok": false, "error": "method_not_allowed"})
			return
		}
		limit := intQuery(r, "limit", ptyOutputDefaultLimit)
		if limit > ptyOutputMaxLimit {
			limit = ptyOutputMaxLimit
		}
		offset := int64(-1)
		if raw := r.URL.Query().Get("offset"); raw != "" {
			parsed, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || parsed < 0 {
				writeJSON(w, 400, map[string]any{"ok": false, "error": "offset_invalid"})
				return
			}
			offset = parsed
		}
		data, start, next, total, truncated := session.readOutputFrom(offset, limit)
		snap := session.snapshot()
		writeJSON(w, 200, map[string]any{
			"ok": true, "session_id": id, "state": snap.State, "exit_code": snap.ExitCode,
			"data":   strings.ToValidUTF8(string(data), "\uFFFD"),
			"offset": start, "next_offset": next, "total": total, "truncated": truncated,
		})
	case "input":
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			writeJSON(w, 405, map[string]any{"ok": false, "error": "method_not_allowed"})
			return
		}
		var input struct {
			Data  string `json:"data"`
			Enter bool   `json:"enter"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, ptyInputMaxBytes+1024)).Decode(&input); err != nil || len(input.Data) > ptyInputMaxBytes {
			writeJSON(w, 400, map[string]any{"ok": false, "error": "input_invalid"})
			return
		}
		if snap := session.snapshot(); snap.State != "running" {
			writeJSON(w, 409, map[string]any{"ok": false, "error": "pty_session_not_running", "state": snap.State})
			return
		}
		payload := input.Data
		if input.Enter {
			payload += "\n"
		}
		session.writeInput([]byte(payload))
		writeJSON(w, 200, map[string]any{"ok": true, "session_id": id, "written": len(payload)})
	case "signal":
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			writeJSON(w, 405, map[string]any{"ok": false, "error": "method_not_allowed"})
			return
		}
		var input struct {
			Signal string `json:"signal"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 4<<10)).Decode(&input); err != nil || input.Signal == "" {
			writeJSON(w, 400, map[string]any{"ok": false, "error": "input_invalid"})
			return
		}
		if err := session.signal(input.Signal); err != nil {
			status := 400
			if err.Error() == "pty_session_not_running" {
				status = 409
			}
			writeJSON(w, status, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "session_id": id, "signal": strings.ToLower(input.Signal)})
	case "resize":
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			writeJSON(w, 405, map[string]any{"ok": false, "error": "method_not_allowed"})
			return
		}
		var input struct {
			Cols int `json:"cols"`
			Rows int `json:"rows"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 4<<10)).Decode(&input); err != nil {
			writeJSON(w, 400, map[string]any{"ok": false, "error": "input_invalid"})
			return
		}
		if err := session.resize(input.Cols, input.Rows); err != nil {
			writeJSON(w, 500, map[string]any{"ok": false, "error": "resize_failed"})
			return
		}
		snap := session.snapshot()
		writeJSON(w, 200, map[string]any{"ok": true, "session_id": id, "cols": snap.Cols, "rows": snap.Rows})
	default:
		writeJSON(w, 404, map[string]any{"ok": false, "error": "pty_session_action_unknown"})
	}
}
