package execapi

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"

	"github.com/gorilla/websocket"
)

// PTYAuthChecker verifies the machine pairing token carried on the WebSocket
// handshake. Browsers cannot set custom headers on a WebSocket upgrade.
type PTYAuthChecker func(token string) bool

var upgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	WriteBufferSize: 4096,
	// Pairing-token authentication is the security boundary; packaged and
	// file-origin clients do not necessarily have a conventional web Origin.
	CheckOrigin: func(r *http.Request) bool { return true },
}

func resolvePTYCwd(requested string) string {
	if cwd := strings.TrimSpace(requested); cwd != "" {
		return cwd
	}
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		if info, statErr := os.Stat(home); statErr == nil && info.IsDir() {
			return home
		}
	}
	if cwd, err := os.Getwd(); err == nil && strings.TrimSpace(cwd) != "" {
		return cwd
	}
	return ""
}

func mustJSON(value any) []byte {
	data, err := json.Marshal(value)
	if err != nil {
		return []byte(`{"type":"error","message":"internal json error"}`)
	}
	return data
}
