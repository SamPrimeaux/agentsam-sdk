package agentserror

import (
	_ "embed"
	"encoding/json"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/rpcpb"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

// This generated copy is verified byte-for-byte against the canonical SDK
// catalog by npm run errors:check. It is not a new runtime taxonomy.
//
//go:embed error-catalog.json
var catalogJSON []byte

type grpcCode struct {
	Name string
	GRPC int    `json:"grpc_status"`
	HTTP uint32 `json:"http_status"`
}
type reasonPolicy struct {
	Name         string
	Code         string
	Domain       string
	Severity     string
	Retryable    bool
	Owner        string `json:"resolution_owner"`
	Action       string `json:"remediation_action"`
	Stage        string `json:"default_stage"`
	FailureClass string `json:"failure_class"`
}

var catalog = func() struct {
	SchemaVersion uint32 `json:"schema_version"`
	Codes         []grpcCode
	Reasons       []reasonPolicy
} {
	var c struct {
		SchemaVersion uint32 `json:"schema_version"`
		Codes         []grpcCode
		Reasons       []reasonPolicy
	}
	if err := json.Unmarshal(catalogJSON, &c); err != nil || c.SchemaVersion != 2 || len(c.Reasons) == 0 {
		panic("invalid generated AgentSam error catalog")
	}
	return c
}()

// GRPC constructs the canonical Google status plus actual protobuf ErrorDetail.
// Never use a provider/host error directly as message: caller supplies safe text.
func GRPC(reason, message string) error {
	var policy reasonPolicy
	found := false
	for _, p := range catalog.Reasons {
		if p.Name == reason {
			policy = p
			found = true
			break
		}
	}
	if !found {
		for _, p := range catalog.Reasons {
			if p.Name == "unknown" {
				policy = p
				break
			}
		}
	}
	code := grpcCode{Name: "UNKNOWN", GRPC: int(codes.Unknown), HTTP: 500}
	for _, c := range catalog.Codes {
		if c.Name == policy.Code {
			code = c
			break
		}
	}
	st := status.New(codes.Code(code.GRPC), message)
	detail := &rpcpb.ErrorDetail{
		Code: rpcpb.ErrorCode(code.GRPC), Reason: policy.Name, Message: message, Retryable: policy.Retryable,
		Severity: proto.String(policy.Severity), Domain: proto.String(policy.Domain), ResolutionOwner: proto.String(policy.Owner),
		SourceKind: proto.String("runtime"), SourceName: proto.String("agentsam-go-runtime"), SourceService: proto.String("agentsamd"),
		Stage: proto.String(policy.Stage), RemediationAction: proto.String(policy.Action), FailureClass: proto.String(policy.FailureClass),
		HttpStatus: proto.Uint32(code.HTTP), Transport: proto.String("grpc"), Protocol: proto.String("grpc"),
		SchemaVersion: proto.Uint32(catalog.SchemaVersion),
		Retry:         &rpcpb.ErrorRetry{Allowed: policy.Retryable}, Fallback: &rpcpb.ErrorFallback{Allowed: false},
	}
	out, err := st.WithDetails(detail)
	if err != nil {
		return st.Err()
	}
	return out.Err()
}
