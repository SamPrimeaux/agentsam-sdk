package pairing

import (
	"strings"
	"testing"
)

// Pairing a browser to this computer must not present Docker (or any optional
// provider) as required: AgentSam owns the connection, and optional tools are
// detected capabilities used only when the user chooses them.
func TestApprovalMessageDoesNotRequireDocker(t *testing.T) {
	msg := approvalMessage("https://agentsam.inneranimalmedia.com")
	if strings.Contains(strings.ToLower(msg), "docker") {
		t.Fatalf("approval message must not mention Docker: %q", msg)
	}
	for _, want := range []string{"https://agentsam.inneranimalmedia.com", "connect to AgentSam on this computer", "run commands here through AgentSam", "Only allow sites you trust"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("approval message missing %q: %q", want, msg)
		}
	}
}
