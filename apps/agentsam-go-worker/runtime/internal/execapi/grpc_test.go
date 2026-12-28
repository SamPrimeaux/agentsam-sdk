package execapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/rpcpb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

// Exercise the actual HTTP/2 transport on a loopback port, alongside the
// legacy HTTP/1 endpoint, using one real process/session manager.
func TestNativeGRPCExecAndPTY(t *testing.T) {
	m := NewPTYSessionManager()
	defer m.CloseAll()
	var valid atomic.Bool
	valid.Store(true)
	s := NewGRPCServer(m, func(token string) bool { return valid.Load() && token == "test-token" })
	defer s.Stop()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/exec", ExecHandler(func(r *http.Request) bool { return r.Header.Get("X-Agentsamd-Token") == "test-token" }))
	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)
	protocols.SetUnencryptedHTTP2(true)
	server := &http.Server{Protocols: protocols, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ProtoMajor == 2 && strings.HasPrefix(r.Header.Get("Content-Type"), "application/grpc") {
			s.ServeHTTP(w, r)
			return
		}
		mux.ServeHTTP(w, r)
	})}
	defer server.Close()
	go server.Serve(ln)
	conn, err := grpc.NewClient(ln.Addr().String(), grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	ex := rpcpb.NewExecServiceClient(conn)
	if _, err := ex.Exec(ctx, &rpcpb.ExecRequest{Command: "printf"}); status.Code(err) != codes.Unauthenticated {
		t.Fatalf("missing authentication: %v", err)
	}
	_, err = ex.Exec(ctx, &rpcpb.ExecRequest{Command: "printf"})
	st, _ := status.FromError(err)
	details := st.Details()
	if len(details) != 1 {
		t.Fatalf("missing typed error detail: %v", st)
	}
	detail, ok := details[0].(*rpcpb.ErrorDetail)
	if !ok || detail.GetReason() != "auth_missing" || detail.GetCode() != rpcpb.ErrorCode_ERROR_CODE_UNAUTHENTICATED || detail.GetSchemaVersion() != 2 {
		t.Fatalf("canonical wire error: %v", details)
	}
	auth := metadata.AppendToOutgoingContext(ctx, "x-agentsamd-token", "test-token")
	if _, err := ex.Exec(auth, &rpcpb.ExecRequest{}); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("empty command: %v", err)
	}
	resp, err := ex.Exec(auth, &rpcpb.ExecRequest{Command: "printf", Args: []string{"grpc-proof"}})
	if err != nil || !resp.GetOk() || resp.GetStdout() != "grpc-proof" {
		t.Fatalf("actual exec: %v %v", resp, err)
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://"+ln.Addr().String()+"/v1/exec", bytes.NewBufferString(`{"command":"printf","args":["grpc-proof"]}`))
	if err != nil {
		t.Fatal(err)
	}
	httpReq.Header.Set("X-Agentsamd-Token", "test-token")
	httpResp, err := http.DefaultClient.Do(httpReq)
	if err != nil {
		t.Fatal(err)
	}
	defer httpResp.Body.Close()
	var legacy execResponse
	if err := json.NewDecoder(httpResp.Body).Decode(&legacy); err != nil {
		t.Fatal(err)
	}
	if httpResp.StatusCode != 200 || legacy.Stdout != resp.GetStdout() || legacy.ExitCode != int(resp.GetExitCode()) {
		t.Fatalf("HTTP and gRPC differ: %+v / %v", legacy, resp)
	}

	// Nonzero exits are outcomes, not transport failures.
	resp, err = ex.Exec(auth, &rpcpb.ExecRequest{Command: "false"})
	if err != nil || resp.GetOk() || resp.GetExitCode() == 0 {
		t.Fatalf("nonzero: %v %v", resp, err)
	}
	p := rpcpb.NewPtyServiceClient(conn)
	created, err := p.CreateSession(auth, &rpcpb.CreatePtySessionRequest{Cwd: t.TempDir(), Shell: "sh", Cols: 80, Rows: 24})
	if err != nil {
		t.Fatal(err)
	}
	id := created.GetSession().GetId()
	ref := &rpcpb.PtySessionRef{SessionId: id}
	attach := func() grpc.BidiStreamingClient[rpcpb.AttachPtyRequest, rpcpb.AttachPtyResponse] {
		stream, err := p.Attach(auth)
		if err != nil {
			t.Fatal(err)
		}
		if err := stream.Send(&rpcpb.AttachPtyRequest{Frame: &rpcpb.AttachPtyRequest_Attach{Attach: ref}}); err != nil {
			t.Fatal(err)
		}
		frame, err := stream.Recv()
		if err != nil || frame.GetAttached().GetSessionId() != id {
			t.Fatalf("attach: %v %v", frame, err)
		}
		return stream
	}
	stream := attach()
	if err := stream.Send(&rpcpb.AttachPtyRequest{Frame: &rpcpb.AttachPtyRequest_Input{Input: []byte("printf '%s%s\\n' 'wire-' 'proof'\n")}}); err != nil {
		t.Fatal(err)
	}
	var output strings.Builder
	for !strings.Contains(output.String(), "wire-proof") {
		frame, err := stream.Recv()
		if err != nil {
			t.Fatal(err)
		}
		output.Write(frame.GetOutput())
	}
	if err := stream.CloseSend(); err != nil {
		t.Fatal(err)
	}
	for {
		_, err := stream.Recv()
		if err != nil {
			break
		}
	}
	snap, err := p.GetSession(auth, ref)
	if err != nil || snap.GetAttached() || snap.GetState() != "running" || snap.GetPid() != created.GetSession().GetPid() {
		t.Fatalf("detach: %v %v", snap, err)
	}
	stream = attach()
	if err := stream.Send(&rpcpb.AttachPtyRequest{Frame: &rpcpb.AttachPtyRequest_Resize{Resize: &rpcpb.PtySize{Cols: 100, Rows: 40}}}); err != nil {
		t.Fatal(err)
	}
	for {
		snap, err = p.GetSession(auth, ref)
		if err != nil {
			t.Fatal(err)
		}
		if snap.GetCols() == 100 && snap.GetRows() == 40 {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(20 * time.Millisecond):
		}
	}
	// Explicitly test revocation of an already connected stream.
	valid.Store(false)
	for {
		_, err := stream.Recv()
		if err != nil {
			if status.Code(err) != codes.Unauthenticated {
				t.Fatal(err)
			}
			break
		}
	}
	valid.Store(true)
	stream = attach()
	if err := stream.Send(&rpcpb.AttachPtyRequest{Frame: &rpcpb.AttachPtyRequest_Close{Close: &rpcpb.ClosePty{}}}); err != nil {
		t.Fatal(err)
	}
	for {
		f, err := stream.Recv()
		if err != nil {
			t.Fatal(err)
		}
		if f.GetClosed() != nil {
			break
		}
	}
	if _, err := p.GetSession(auth, ref); status.Code(err) != codes.NotFound {
		t.Fatalf("close: %v", err)
	}
	created, err = p.CreateSession(auth, &rpcpb.CreatePtySessionRequest{Cwd: t.TempDir(), Shell: "sh"})
	if err != nil {
		t.Fatal(err)
	}
	id = created.GetSession().GetId()
	ref = &rpcpb.PtySessionRef{SessionId: id}
	stream = attach()
	if err := stream.Send(&rpcpb.AttachPtyRequest{Frame: &rpcpb.AttachPtyRequest_Input{Input: []byte("printf '%s%s' 'last-' 'output'; exit 7\n")}}); err != nil {
		t.Fatal(err)
	}
	output.Reset()
	for {
		f, err := stream.Recv()
		if err != nil {
			t.Fatal(err)
		}
		output.Write(f.GetOutput())
		if exit := f.GetExited(); exit != nil {
			if exit.GetExitCode() != 7 || !strings.Contains(output.String(), "last-output") {
				t.Fatalf("final output/exit: %q, %v", output.String(), exit)
			}
			break
		}
	}

}
