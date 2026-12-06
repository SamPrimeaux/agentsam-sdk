// Package imessage is the macOS Messages.app transport for agentsamd.
//
// It is deliberately a dumb transport: send a text, list inbound texts after
// a row id, report which macOS permissions are missing. Policy (who an
// approval reply belongs to, what "approve <token>" means) lives in the host
// notification spine, never here.
//
// Two macOS permission gates decide what works, and only the machine owner can
// grant them. Both are detected and reported, never worked around:
//
//   - Full Disk Access (reading ~/Library/Messages/chat.db) is per binary.
//   - Automation (driving Messages.app) prompts on the first send.
package imessage

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/localauth"
)

// Typed failures. The string is the stable machine-readable code the HTTP
// layer returns and Settings maps to a real control.
var (
	ErrUnsupported      = errors.New("unsupported_platform")
	ErrNotConfigured    = errors.New("messages_not_configured")
	ErrFullDiskAccess   = errors.New("needs_full_disk_access")
	ErrAutomation       = errors.New("needs_automation_permission")
	ErrHandleNotAllowed = errors.New("handle_not_allowed")
	ErrInvalidHandle    = errors.New("invalid_handle")
	ErrInvalidText      = errors.New("invalid_text")
	ErrSelfUnknown      = errors.New("self_handle_unknown")
)

const (
	maxTextBytes  = 4000
	maxInbound    = 200
	sendTimeout   = 25 * time.Second
	readTimeout   = 15 * time.Second
	coreDataEpoch = 978307200 // 2001-01-01 in unix seconds
)

// Runner executes a process. Injected so tests never touch Messages.app.
type Runner func(ctx context.Context, name string, args ...string) (stdout, stderr []byte, err error)

// Config wires the service. Zero values select production defaults.
type Config struct {
	GOOS      string
	ChatDB    string // default ~/Library/Messages/chat.db
	StatePath string // default <agentsam dir>/imessage.json
	SQLite    string // default sqlite3
	OSAScript string // default osascript
	Run       Runner
}

type state struct {
	Checkpoint     int64    `json:"checkpoint"`
	SelfHandle     string   `json:"self_handle,omitempty"`
	AllowedHandles []string `json:"allowed_handles"`
}

// Service is safe for concurrent use.
type Service struct {
	cfg Config
	mu  sync.Mutex
	// lastAutomation is "unknown" until a send proves or denies the grant.
	lastAutomation string
}

// New applies defaults. It never touches the filesystem or Messages.app.
func New(cfg Config) (*Service, error) {
	if cfg.GOOS == "" {
		cfg.GOOS = runtime.GOOS
	}
	if cfg.ChatDB == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		cfg.ChatDB = filepath.Join(home, "Library", "Messages", "chat.db")
	}
	if cfg.StatePath == "" {
		dir, err := localauth.Dir()
		if err != nil {
			return nil, err
		}
		cfg.StatePath = filepath.Join(dir, "imessage.json")
	}
	if cfg.SQLite == "" {
		cfg.SQLite = "sqlite3"
	}
	if cfg.OSAScript == "" {
		cfg.OSAScript = "osascript"
	}
	if cfg.Run == nil {
		cfg.Run = execRunner
	}
	return &Service{cfg: cfg, lastAutomation: "unknown"}, nil
}

func execRunner(ctx context.Context, name string, args ...string) ([]byte, []byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	err := cmd.Run()
	return out.Bytes(), errb.Bytes(), err
}

// Inbound is one received text.
type Inbound struct {
	RowID   int64  `json:"row_id"`
	Handle  string `json:"handle"`
	Text    string `json:"text"`
	Service string `json:"service"`
	At      int64  `json:"at"` // unix seconds
}

// Status is the machine-readable permission and readiness report.
type Status struct {
	Platform       string   `json:"platform"`
	CanSend        bool     `json:"can_send"`
	CanReceive     bool     `json:"can_receive"`
	Blockers       []string `json:"blockers"`
	FullDiskAccess string   `json:"full_disk_access"` // granted | denied | unknown
	Automation     string   `json:"automation"`       // granted | denied | unknown
	SelfHandle     string   `json:"self_handle,omitempty"`
	Checkpoint     int64    `json:"checkpoint"`
	AllowedHandles []string `json:"allowed_handles"`
}

// CapabilityState is the single word reported in /v1/capabilities.
func (s *Service) CapabilityState(ctx context.Context) string {
	st := s.Status(ctx)
	switch {
	case st.Platform != "darwin":
		return "unavailable"
	case st.CanSend && st.CanReceive:
		return "ready"
	default:
		return "needs_permission"
	}
}

// Status never fails; every problem becomes a blocker.
func (s *Service) Status(ctx context.Context) Status {
	st := s.loadState()
	out := Status{
		Platform:       s.cfg.GOOS,
		Blockers:       []string{},
		FullDiskAccess: "unknown",
		Automation:     s.automation(),
		SelfHandle:     st.SelfHandle,
		Checkpoint:     st.Checkpoint,
		AllowedHandles: nonNil(st.AllowedHandles),
	}
	if s.cfg.GOOS != "darwin" {
		out.Blockers = append(out.Blockers, ErrUnsupported.Error())
		return out
	}
	if _, err := os.Stat(s.cfg.ChatDB); err != nil {
		out.Blockers = append(out.Blockers, ErrNotConfigured.Error())
		return out
	}
	if h, err := s.discoverSelf(ctx); err == nil {
		out.FullDiskAccess = "granted"
		if h != "" && h != st.SelfHandle {
			out.SelfHandle = h
			st.SelfHandle = h
			_ = s.saveState(st)
		}
	} else if errors.Is(err, ErrFullDiskAccess) {
		out.FullDiskAccess = "denied"
		out.Blockers = append(out.Blockers, ErrFullDiskAccess.Error())
	} else {
		out.Blockers = append(out.Blockers, err.Error())
	}
	out.CanReceive = out.FullDiskAccess == "granted"
	if out.Automation == "denied" {
		out.Blockers = append(out.Blockers, ErrAutomation.Error())
	}
	out.CanSend = out.Automation != "denied"
	return out
}

// Inbound lists received texts with ROWID > after, oldest first. next is the
// highest ROWID scanned, including rows without text (attachments, tapbacks),
// so callers advance past them.
func (s *Service) Inbound(ctx context.Context, after int64, limit int) (msgs []Inbound, next int64, err error) {
	if s.cfg.GOOS != "darwin" {
		return nil, after, ErrUnsupported
	}
	if _, err := os.Stat(s.cfg.ChatDB); err != nil {
		return nil, after, ErrNotConfigured
	}
	if limit <= 0 || limit > maxInbound {
		limit = maxInbound
	}
	if after < 0 {
		after = 0
	}
	q := fmt.Sprintf(`SELECT m.ROWID AS rowid, COALESCE(h.id,'') AS handle, COALESCE(m.text,'') AS text, hex(m.attributedBody) AS body_hex, COALESCE(m.service,'') AS service, COALESCE(m.date,0) AS date FROM message m LEFT JOIN handle h ON h.ROWID = m.handle_id WHERE m.is_from_me = 0 AND m.ROWID > %d ORDER BY m.ROWID ASC LIMIT %d`, after, limit)
	var rows []struct {
		RowID   int64  `json:"rowid"`
		Handle  string `json:"handle"`
		Text    string `json:"text"`
		BodyHex string `json:"body_hex"`
		Service string `json:"service"`
		Date    int64  `json:"date"`
	}
	if err := s.query(ctx, q, &rows); err != nil {
		return nil, after, err
	}
	next = after
	for _, r := range rows {
		if r.RowID > next {
			next = r.RowID
		}
		text := strings.TrimSpace(r.Text)
		if text == "" {
			text = decodeAttributedBody(r.BodyHex)
		}
		if text == "" {
			continue
		}
		msgs = append(msgs, Inbound{RowID: r.RowID, Handle: normalizeHandle(r.Handle), Text: text, Service: r.Service, At: coreDataToUnix(r.Date)})
	}
	return msgs, next, nil
}

// Ack persists the checkpoint so a restart does not replay messages.
func (s *Service) Ack(rowID int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.loadStateLocked()
	if rowID > st.Checkpoint {
		st.Checkpoint = rowID
	}
	return s.saveStateLocked(st)
}

// SetAllowedHandles replaces the extra send allowlist. Sending is limited to
// the account's own handle plus this list, so a compromised agent cannot
// message arbitrary numbers through a trusted machine.
func (s *Service) SetAllowedHandles(handles []string) ([]string, error) {
	clean := make([]string, 0, len(handles))
	seen := map[string]bool{}
	for _, h := range handles {
		n, err := validateHandle(h)
		if err != nil {
			return nil, fmt.Errorf("%w: %q", ErrInvalidHandle, h)
		}
		if !seen[n] {
			seen[n] = true
			clean = append(clean, n)
		}
	}
	sort.Strings(clean)
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.loadStateLocked()
	st.AllowedHandles = clean
	return clean, s.saveStateLocked(st)
}

// Send delivers text to handle. An empty handle means the account's own.
// Text and handle travel as argv, never interpolated into the script.
func (s *Service) Send(ctx context.Context, to, text string) error {
	if s.cfg.GOOS != "darwin" {
		return ErrUnsupported
	}
	text = strings.TrimSpace(text)
	if text == "" || len(text) > maxTextBytes || strings.ContainsRune(text, 0) {
		return ErrInvalidText
	}
	handle, err := s.resolveRecipient(ctx, to)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, sendTimeout)
	defer cancel()
	_, stderr, err := s.cfg.Run(ctx, s.cfg.OSAScript, "-e", sendScript, handle, text)
	if err != nil {
		low := strings.ToLower(string(stderr))
		if strings.Contains(low, "-1743") || strings.Contains(low, "not authorized") {
			s.setAutomation("denied")
			return ErrAutomation
		}
		return fmt.Errorf("messages send failed: %s", strings.TrimSpace(string(stderr)))
	}
	s.setAutomation("granted")
	return nil
}

const sendScript = `on run argv
	set theHandle to item 1 of argv
	set theText to item 2 of argv
	tell application "Messages"
		set svc to 1st service whose service type = iMessage
		set theBuddy to buddy theHandle of svc
		send theText to theBuddy
	end tell
end run`

func (s *Service) resolveRecipient(ctx context.Context, to string) (string, error) {
	st := s.loadState()
	to = strings.TrimSpace(to)
	if to == "" {
		if st.SelfHandle != "" {
			return st.SelfHandle, nil
		}
		h, err := s.discoverSelf(ctx)
		if err != nil || h == "" {
			return "", ErrSelfUnknown
		}
		st.SelfHandle = h
		_ = s.saveState(st)
		return h, nil
	}
	n, err := validateHandle(to)
	if err != nil {
		return "", err
	}
	if n == st.SelfHandle {
		return n, nil
	}
	for _, a := range st.AllowedHandles {
		if a == n {
			return n, nil
		}
	}
	return "", ErrHandleNotAllowed
}

func (s *Service) discoverSelf(ctx context.Context) (string, error) {
	var rows []struct {
		Login string `json:"login"`
	}
	q := `SELECT account_login AS login FROM chat WHERE account_login IS NOT NULL AND account_login != '' GROUP BY account_login ORDER BY count(*) DESC LIMIT 1`
	if err := s.query(ctx, q, &rows); err != nil {
		return "", err
	}
	if len(rows) == 0 {
		return "", nil
	}
	login := strings.TrimSpace(rows[0].Login)
	if len(login) > 2 && login[1] == ':' {
		login = login[2:]
	}
	return normalizeHandle(login), nil
}

func (s *Service) query(ctx context.Context, q string, into any) error {
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	out, stderr, err := s.cfg.Run(ctx, s.cfg.SQLite, "-readonly", "-json", s.cfg.ChatDB, q)
	if err != nil {
		low := strings.ToLower(string(stderr))
		if strings.Contains(low, "authorization denied") || strings.Contains(low, "operation not permitted") || strings.Contains(low, "not authorized") {
			return ErrFullDiskAccess
		}
		msg := strings.TrimSpace(string(stderr))
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("chat.db: %s", msg)
	}
	out = bytes.TrimSpace(out)
	if len(out) == 0 {
		return nil
	}
	return json.Unmarshal(out, into)
}

func (s *Service) automation() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.lastAutomation
}

func (s *Service) setAutomation(v string) {
	s.mu.Lock()
	s.lastAutomation = v
	s.mu.Unlock()
}

func (s *Service) loadState() state {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadStateLocked()
}

func (s *Service) saveState(st state) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveStateLocked(st)
}

func (s *Service) loadStateLocked() state {
	var st state
	if b, err := os.ReadFile(s.cfg.StatePath); err == nil {
		_ = json.Unmarshal(b, &st)
	}
	return st
}

func (s *Service) saveStateLocked(st state) error {
	st.AllowedHandles = nonNil(st.AllowedHandles)
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.cfg.StatePath), 0o700); err != nil {
		return err
	}
	tmp := s.cfg.StatePath + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.cfg.StatePath)
}

func nonNil(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

var (
	emailRe = regexp.MustCompile(`^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$`)
	phoneRe = regexp.MustCompile(`^\+?[0-9]{7,15}$`)
)

// normalizeHandle lowercases emails and strips phone formatting.
func normalizeHandle(h string) string {
	h = strings.TrimSpace(h)
	if strings.Contains(h, "@") {
		return strings.ToLower(h)
	}
	var b strings.Builder
	for i, r := range h {
		if r >= '0' && r <= '9' || (r == '+' && i == 0) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func validateHandle(h string) (string, error) {
	n := normalizeHandle(h)
	if emailRe.MatchString(n) || phoneRe.MatchString(n) {
		return n, nil
	}
	return "", ErrInvalidHandle
}

func coreDataToUnix(d int64) int64 {
	if d == 0 {
		return 0
	}
	if d > 1_000_000_000_000 { // nanoseconds since 2001-01-01
		return d/1_000_000_000 + coreDataEpoch
	}
	return d + coreDataEpoch
}

// decodeAttributedBody extracts the message text from the typedstream blob
// macOS stores when the plain text column is empty (Ventura and later).
func decodeAttributedBody(hexStr string) string {
	if hexStr == "" {
		return ""
	}
	b, err := hex.DecodeString(hexStr)
	if err != nil {
		return ""
	}
	i := bytes.Index(b, []byte("NSString"))
	if i < 0 {
		return ""
	}
	i += len("NSString")
	j := bytes.IndexByte(b[i:], 0x2b)
	if j < 0 || j > 8 {
		return ""
	}
	i += j + 1
	if i >= len(b) {
		return ""
	}
	n := int(b[i])
	i++
	switch n {
	case 0x81:
		if i+2 > len(b) {
			return ""
		}
		n = int(b[i]) | int(b[i+1])<<8
		i += 2
	case 0x82:
		if i+4 > len(b) {
			return ""
		}
		n = int(b[i]) | int(b[i+1])<<8 | int(b[i+2])<<16 | int(b[i+3])<<24
		i += 4
	}
	if n < 0 || i+n > len(b) {
		return ""
	}
	return strings.TrimSpace(strings.ToValidUTF8(string(b[i:i+n]), ""))
}
