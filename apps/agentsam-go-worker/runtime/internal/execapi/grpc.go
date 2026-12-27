package execapi

import (
	"context"
	"io"
	"math"
	"strings"
	"time"

	"github.com/inneranimalmedia/agentsam-go-worker/internal/agentserror"
	"github.com/inneranimalmedia/agentsam-go-worker/internal/rpcpb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/metadata"
)

// NewGRPCServer exposes the existing local execution and PTY managers, not
// a separate runtime. The embedding listener must be loopback-only.
func NewGRPCServer(manager *PTYSessionManager, verify func(string) bool) *grpc.Server {
	auth := func(ctx context.Context) error {
		md, _ := metadata.FromIncomingContext(ctx)
		values := md.Get("x-agentsamd-token")
		if len(values) == 0 {
			return agentserror.GRPC("auth_missing", "pairing token required")
		}
		if len(values) != 1 || verify == nil || !verify(values[0]) {
			return agentserror.GRPC("auth_invalid", "missing or invalid pairing token")
		}
		return nil
	}
	s := grpc.NewServer(grpc.MaxRecvMsgSize(1<<20), grpc.MaxSendMsgSize(24<<20),
		grpc.UnaryInterceptor(func(ctx context.Context, req any, _ *grpc.UnaryServerInfo, next grpc.UnaryHandler) (any, error) {
			if err := auth(ctx); err != nil {
				return nil, err
			}
			return next(ctx, req)
		}),
		grpc.StreamInterceptor(func(srv any, stream grpc.ServerStream, _ *grpc.StreamServerInfo, next grpc.StreamHandler) error {
			if err := auth(stream.Context()); err != nil {
				return err
			}
			return next(srv, stream)
		}))
	rpcpb.RegisterExecServiceServer(s, &grpcExec{})
	rpcpb.RegisterPtyServiceServer(s, &grpcPTY{manager: manager, auth: auth})
	return s
}

type grpcExec struct {
	rpcpb.UnimplementedExecServiceServer
}

func (s *grpcExec) Exec(ctx context.Context, req *rpcpb.ExecRequest) (*rpcpb.ExecResponse, error) {
	command := strings.TrimSpace(req.GetCommand())
	if command == "" {
		return nil, agentserror.GRPC("input_invalid", "command is required")
	}
	r := Run(ctx, command, req.GetArgs(), req.GetCwd(), req.GetEnv(), execTimeout(int(req.GetTimeoutMs())))
	return &rpcpb.ExecResponse{Ok: r.OK, ExitCode: int32(r.ExitCode), Stdout: cleanUTF8(r.Stdout),
		Stderr: cleanUTF8(r.Stderr), Output: cleanUTF8(r.Output), DurationMs: r.DurationMS, TimedOut: r.TimedOut}, nil
}

func cleanUTF8(s string) string { return strings.ToValidUTF8(s, "\uFFFD") }

type grpcPTY struct {
	rpcpb.UnimplementedPtyServiceServer
	manager *PTYSessionManager
	auth    func(context.Context) error
}

func wireExit(exit *int) *int32 {
	if exit == nil {
		return nil
	}
	v := int32(*exit)
	return &v
}

func wireSession(s PTYSessionSnapshot) *rpcpb.PtySession {
	r := &rpcpb.PtySession{Id: s.ID, State: s.State, Cwd: cleanUTF8(s.CWD), Shell: cleanUTF8(s.Shell),
		CreatedAt: s.CreatedAt.Format(time.RFC3339Nano), StartedAt: s.StartedAt.Format(time.RFC3339Nano),
		Attached: s.Attached, Cols: uint32(s.Cols), Rows: uint32(s.Rows), ExitCode: wireExit(s.ExitCode)}
	if s.PID != 0 {
		v := int64(s.PID)
		r.Pid = &v
	}
	if s.ExitedAt != nil {
		v := s.ExitedAt.Format(time.RFC3339Nano)
		r.ExitedAt = &v
	}
	return r
}
func (s *grpcPTY) find(id string) (*managedPTYSession, error) {
	if id == "" {
		return nil, agentserror.GRPC("input_invalid", "session_id is required")
	}
	p, ok := s.manager.Get(id)
	if !ok {
		return nil, agentserror.GRPC("pty_session_not_found", "pty_session_not_found")
	}
	return p, nil
}
func (s *grpcPTY) CreateSession(ctx context.Context, r *rpcpb.CreatePtySessionRequest) (*rpcpb.CreatePtySessionResponse, error) {
	p, reused, err := s.manager.EnsureShell(r.GetCwd(), int(r.GetCols()), int(r.GetRows()), r.GetShell(), r.GetReuse())
	if err != nil {
		return nil, agentserror.GRPC("pty_create_failed", "unable to create PTY session")
	}
	return &rpcpb.CreatePtySessionResponse{Session: wireSession(p), Reused: reused}, nil
}
func (s *grpcPTY) ListSessions(context.Context, *rpcpb.ListPtySessionsRequest) (*rpcpb.ListPtySessionsResponse, error) {
	r := &rpcpb.ListPtySessionsResponse{}
	for _, p := range s.manager.List() {
		r.Sessions = append(r.Sessions, wireSession(p))
	}
	return r, nil
}
func (s *grpcPTY) GetSession(_ context.Context, r *rpcpb.PtySessionRef) (*rpcpb.PtySession, error) {
	p, err := s.find(r.GetSessionId())
	if err != nil {
		return nil, err
	}
	return wireSession(p.snapshot()), nil
}
func (s *grpcPTY) CloseSession(_ context.Context, r *rpcpb.PtySessionRef) (*rpcpb.ClosePtySessionResponse, error) {
	if _, err := s.find(r.GetSessionId()); err != nil {
		return nil, err
	}
	return &rpcpb.ClosePtySessionResponse{Closed: s.manager.Close(r.GetSessionId()), SessionId: r.GetSessionId()}, nil
}
func (s *grpcPTY) ReadOutput(_ context.Context, r *rpcpb.ReadPtyOutputRequest) (*rpcpb.PtyOutput, error) {
	p, err := s.find(r.GetSessionId())
	if err != nil {
		return nil, err
	}
	offset := int64(-1)
	if r.Offset != nil {
		if r.GetOffset() > math.MaxInt64 {
			return nil, agentserror.GRPC("input_invalid", "offset_invalid")
		}
		offset = int64(r.GetOffset())
	}
	limit := ptyOutputDefaultLimit
	if r.GetLimit() > 0 {
		limit = min(int(r.GetLimit()), ptyOutputMaxLimit)
	}
	data, start, next, total, trunc := p.readOutputFrom(offset, limit)
	snap := p.snapshot()
	return &rpcpb.PtyOutput{SessionId: snap.ID, State: snap.State, ExitCode: wireExit(snap.ExitCode), Data: cleanUTF8(string(data)),
		Offset: uint64(start), NextOffset: uint64(next), Total: uint64(total), Truncated: trunc}, nil
}
func (s *grpcPTY) WriteInput(_ context.Context, r *rpcpb.WritePtyInputRequest) (*rpcpb.WritePtyInputResponse, error) {
	p, err := s.find(r.GetSessionId())
	if err != nil {
		return nil, err
	}
	if len(r.GetData()) > ptyInputMaxBytes {
		return nil, agentserror.GRPC("input_invalid", "input_invalid")
	}
	payload := r.GetData()
	if r.GetEnter() {
		payload += "\n"
	}
	if err := grpcWrite(p, []byte(payload)); err != nil {
		return nil, err
	}
	return &rpcpb.WritePtyInputResponse{SessionId: r.GetSessionId(), Written: uint32(len(payload))}, nil
}
func grpcWrite(p *managedPTYSession, data []byte) error {
	if len(data) > ptyInputMaxBytes+1 {
		return agentserror.GRPC("input_invalid", "input_invalid")
	}
	if p.snapshot().State != "running" {
		return agentserror.GRPC("precondition_failed", "pty_session_not_running")
	}
	if err := p.writeInputChecked(data); err != nil {
		return agentserror.GRPC("precondition_failed", "pty_input_failed")
	}
	return nil
}
func (s *grpcPTY) Signal(_ context.Context, r *rpcpb.SignalPtyRequest) (*rpcpb.SignalPtyResponse, error) {
	p, err := s.find(r.GetSessionId())
	if err != nil {
		return nil, err
	}
	if err := p.signal(r.GetSignal()); err != nil {
		if err.Error() == "pty_session_not_running" {
			return nil, agentserror.GRPC("precondition_failed", "pty_session_not_running")
		}
		return nil, agentserror.GRPC("input_invalid", "signal_invalid")
	}
	return &rpcpb.SignalPtyResponse{SessionId: r.GetSessionId(), Signal: strings.ToLower(r.GetSignal())}, nil
}
func (s *grpcPTY) Resize(_ context.Context, r *rpcpb.ResizePtyRequest) (*rpcpb.ResizePtyResponse, error) {
	p, err := s.find(r.GetSessionId())
	if err != nil {
		return nil, err
	}
	if err := p.resize(int(r.GetCols()), int(r.GetRows())); err != nil {
		return nil, agentserror.GRPC("precondition_failed", "resize_failed")
	}
	v := p.snapshot()
	return &rpcpb.ResizePtyResponse{SessionId: v.ID, Cols: uint32(v.Cols), Rows: uint32(v.Rows)}, nil
}

func (s *grpcPTY) Attach(stream grpc.BidiStreamingServer[rpcpb.AttachPtyRequest, rpcpb.AttachPtyResponse]) error {
	first, err := stream.Recv()
	if err == io.EOF {
		return agentserror.GRPC("input_invalid", "attach frame required")
	}
	if err != nil {
		return err
	}
	if first.GetAttach() == nil {
		return agentserror.GRPC("input_invalid", "attach frame required")
	}
	p, err := s.find(first.GetAttach().GetSessionId())
	if err != nil {
		return err
	}
	p.mu.Lock()
	p.grpcAttachments++
	p.lastActive = time.Now().UTC()
	offset := p.outputTotal - int64(p.outputSize)
	p.mu.Unlock()
	defer func() { p.mu.Lock(); p.grpcAttachments--; p.lastActive = time.Now().UTC(); p.mu.Unlock() }()
	if err := stream.Send(&rpcpb.AttachPtyResponse{Frame: &rpcpb.AttachPtyResponse_Attached{Attached: &rpcpb.PtyAttached{SessionId: p.id, State: p.snapshot().State}}}); err != nil {
		return err
	}
	type received struct {
		frame *rpcpb.AttachPtyRequest
		err   error
	}
	in := make(chan received, 1)
	go func() {
		for {
			f, e := stream.Recv()
			select {
			case in <- received{f, e}:
			case <-stream.Context().Done():
				return
			}
			if e != nil {
				return
			}
		}
	}()
	ticker := time.NewTicker(30 * time.Millisecond)
	defer ticker.Stop()
	for {
		if err := s.auth(stream.Context()); err != nil {
			return err
		}
		data, _, next, total, truncated := p.readOutputFrom(offset, 64<<10)
		if truncated {
			return agentserror.GRPC("data_loss", "PTY replay window exceeded; reattach to retained output")
		}
		if len(data) > 0 {
			if err := stream.Send(&rpcpb.AttachPtyResponse{Frame: &rpcpb.AttachPtyResponse_Output{Output: data}}); err != nil {
				return err
			}
			offset = next
		}
		// Take the final snapshot only after the process and reader finish.
		snap := p.snapshot()
		if snap.State == "closed" {
			return stream.Send(&rpcpb.AttachPtyResponse{Frame: &rpcpb.AttachPtyResponse_Closed{Closed: &rpcpb.PtyClosed{SessionId: p.id}}})
		}
		if snap.State == "exited" && next == total {
			_, _, _, finalTotal, _ := p.readOutputFrom(offset, 1)
			p.mu.Lock()
			ended := p.outputEnded
			p.mu.Unlock()
			if ended && finalTotal == offset {
				return stream.Send(&rpcpb.AttachPtyResponse{Frame: &rpcpb.AttachPtyResponse_Exited{Exited: &rpcpb.PtyExited{SessionId: p.id, ExitCode: wireExit(snap.ExitCode)}}})
			}
			if !ended && snap.ExitedAt != nil && time.Since(*snap.ExitedAt) > 2*time.Second {
				return agentserror.GRPC("data_loss", "PTY output did not drain after exit")
			}
		}
		select {
		case <-stream.Context().Done():
			return stream.Context().Err()
		case <-ticker.C:
		case got := <-in:
			if got.err == io.EOF {
				return nil
			}
			if got.err != nil {
				return got.err
			}
			if err := s.auth(stream.Context()); err != nil {
				return err
			}
			switch f := got.frame.Frame.(type) {
			case *rpcpb.AttachPtyRequest_Input:
				if err := grpcWrite(p, f.Input); err != nil {
					return err
				}
			case *rpcpb.AttachPtyRequest_Resize:
				if f.Resize == nil {
					return agentserror.GRPC("input_invalid", "resize required")
				}
				if err := p.resize(int(f.Resize.GetCols()), int(f.Resize.GetRows())); err != nil {
					return agentserror.GRPC("precondition_failed", "resize_failed")
				}
			case *rpcpb.AttachPtyRequest_Close:
				s.manager.Close(p.id)
				return stream.Send(&rpcpb.AttachPtyResponse{Frame: &rpcpb.AttachPtyResponse_Closed{Closed: &rpcpb.PtyClosed{SessionId: p.id}}})
			default:
				return agentserror.GRPC("input_invalid", "invalid attach frame")
			}
		}
	}
}
