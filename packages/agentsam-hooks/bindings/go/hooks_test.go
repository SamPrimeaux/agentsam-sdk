package agentsamhooks

import (
	"context"
	"encoding/json"
	"os"
	"reflect"
	"testing"
	"time"
)

func TestRuntimeComposesPortablePreToolHooks(t *testing.T) {
	runtime := NewRuntime(nil)
	if err := runtime.Register("pre_tool_use", Definition{
		ID: "policy", Priority: 10, Timeout: time.Second,
		Handler: func(ctx context.Context, envelope Envelope) (*Output, error) {
			args := envelope.Input["tool_args"].(map[string]any)
			args["bounded"] = true
			return &Output{PermissionDecision: "allow", ModifiedArgs: args, AdditionalContext: "Go policy"}, nil
		},
	}); err != nil { t.Fatal(err) }
	result, err := runtime.Dispatch(context.Background(), "pre_tool_use", map[string]any{
		"tool_name": "read", "tool_args": map[string]any{"value": float64(1)},
	}, Invocation{SessionID: "session-test"}, ".")
	if err != nil { t.Fatal(err) }
	if result.Output.PermissionDecision != "allow" { t.Fatalf("decision = %q", result.Output.PermissionDecision) }
	if result.Output.AdditionalContext != "Go policy" { t.Fatalf("context = %q", result.Output.AdditionalContext) }
	if result.Input["tool_args"].(map[string]any)["bounded"] != true { t.Fatal("modified args not applied") }
	if len(result.Receipts) != 1 || result.Receipts[0].Schema != ReceiptSchema { t.Fatal("receipt missing") }
}

func TestPermissionHooksFailClosed(t *testing.T) {
	runtime := NewRuntime(nil)
	_ = runtime.Register("pre_model_use", Definition{
		ID: "broken", Timeout: time.Second,
		Handler: func(context.Context, Envelope) (*Output, error) { return nil, context.DeadlineExceeded },
	})
	result, err := runtime.Dispatch(context.Background(), "pre_model_use", map[string]any{"request": map[string]any{}}, Invocation{}, ".")
	if err != nil { t.Fatal(err) }
	if result.Output.PermissionDecision != "deny" { t.Fatalf("decision = %q", result.Output.PermissionDecision) }
	failure := result.Receipts[0].Error
	if failure["error_code"] != "DEADLINE_EXCEEDED" || failure["reason"] != "hook_handler_timeout" { t.Fatalf("canonical failure = %#v", failure) }
	if failure["failure_behavior"] != "fail_closed" || failure["side_effect_state"] != "not_started" { t.Fatalf("policy semantics = %#v", failure) }
}

func TestGeneratedErrorAliasesShareCanonicalPolicy(t *testing.T) {
	reason := NormalizeErrorReason("AGENTSAM_HOOK_HTTP_FAILED")
	if reason != "hook_http_request_failed" { t.Fatalf("reason = %q", reason) }
	policy := ErrorReasonPolicies[reason]
	if policy.Code != "UNAVAILABLE" || policy.Domain != "hook" || !policy.Retryable { t.Fatalf("policy = %#v", policy) }
}

func TestLifecycleMatchesCanonicalSchema(t *testing.T) {
 const schema = "agentsam.hook.v1.schema.json"
 raw, err := os.ReadFile("../../../../protocol/hooks/" + schema)
 if os.IsNotExist(err) { raw, err = os.ReadFile("../../protocol/" + schema) }
 if err != nil { t.Fatal(err) }
 var contract struct {
  Properties struct { Hook struct { Enum []string } }
 }
 if err := json.Unmarshal(raw, &contract); err != nil { t.Fatal(err) }
 if !reflect.DeepEqual(Events, contract.Properties.Hook.Enum) {
  t.Fatalf("binding events = %v, canonical events = %v", Events, contract.Properties.Hook.Enum)
 }
}
