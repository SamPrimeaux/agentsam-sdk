// GENERATED CODE -- DO NOT EDIT!

'use strict';
var grpc = require('@grpc/grpc-js');
var pty_pb = require('./pty_pb.js');

function serialize_agentsam_runtime_v1_AttachPtyRequest(arg) {
  if (!(arg instanceof pty_pb.AttachPtyRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.AttachPtyRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_AttachPtyRequest(buffer_arg) {
  return pty_pb.AttachPtyRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_AttachPtyResponse(arg) {
  if (!(arg instanceof pty_pb.AttachPtyResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.AttachPtyResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_AttachPtyResponse(buffer_arg) {
  return pty_pb.AttachPtyResponse.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_ClosePtySessionResponse(arg) {
  if (!(arg instanceof pty_pb.ClosePtySessionResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ClosePtySessionResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ClosePtySessionResponse(buffer_arg) {
  return pty_pb.ClosePtySessionResponse.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_CreatePtySessionRequest(arg) {
  if (!(arg instanceof pty_pb.CreatePtySessionRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.CreatePtySessionRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_CreatePtySessionRequest(buffer_arg) {
  return pty_pb.CreatePtySessionRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_CreatePtySessionResponse(arg) {
  if (!(arg instanceof pty_pb.CreatePtySessionResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.CreatePtySessionResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_CreatePtySessionResponse(buffer_arg) {
  return pty_pb.CreatePtySessionResponse.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_ListPtySessionsRequest(arg) {
  if (!(arg instanceof pty_pb.ListPtySessionsRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ListPtySessionsRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ListPtySessionsRequest(buffer_arg) {
  return pty_pb.ListPtySessionsRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_ListPtySessionsResponse(arg) {
  if (!(arg instanceof pty_pb.ListPtySessionsResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ListPtySessionsResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ListPtySessionsResponse(buffer_arg) {
  return pty_pb.ListPtySessionsResponse.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_PtyOutput(arg) {
  if (!(arg instanceof pty_pb.PtyOutput)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.PtyOutput');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_PtyOutput(buffer_arg) {
  return pty_pb.PtyOutput.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_PtySession(arg) {
  if (!(arg instanceof pty_pb.PtySession)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.PtySession');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_PtySession(buffer_arg) {
  return pty_pb.PtySession.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_PtySessionRef(arg) {
  if (!(arg instanceof pty_pb.PtySessionRef)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.PtySessionRef');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_PtySessionRef(buffer_arg) {
  return pty_pb.PtySessionRef.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_ReadPtyOutputRequest(arg) {
  if (!(arg instanceof pty_pb.ReadPtyOutputRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ReadPtyOutputRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ReadPtyOutputRequest(buffer_arg) {
  return pty_pb.ReadPtyOutputRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_ResizePtyRequest(arg) {
  if (!(arg instanceof pty_pb.ResizePtyRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ResizePtyRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ResizePtyRequest(buffer_arg) {
  return pty_pb.ResizePtyRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_ResizePtyResponse(arg) {
  if (!(arg instanceof pty_pb.ResizePtyResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ResizePtyResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ResizePtyResponse(buffer_arg) {
  return pty_pb.ResizePtyResponse.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_SignalPtyRequest(arg) {
  if (!(arg instanceof pty_pb.SignalPtyRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.SignalPtyRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_SignalPtyRequest(buffer_arg) {
  return pty_pb.SignalPtyRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_SignalPtyResponse(arg) {
  if (!(arg instanceof pty_pb.SignalPtyResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.SignalPtyResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_SignalPtyResponse(buffer_arg) {
  return pty_pb.SignalPtyResponse.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_WritePtyInputRequest(arg) {
  if (!(arg instanceof pty_pb.WritePtyInputRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.WritePtyInputRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_WritePtyInputRequest(buffer_arg) {
  return pty_pb.WritePtyInputRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_WritePtyInputResponse(arg) {
  if (!(arg instanceof pty_pb.WritePtyInputResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.WritePtyInputResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_WritePtyInputResponse(buffer_arg) {
  return pty_pb.WritePtyInputResponse.deserializeBinary(new Uint8Array(buffer_arg));
}


// Mirrors the agentsamd PTY spine (protocol/runtime/pty-sessions.conformance.v1.json).
// The daemon owns the live process; the Worker owns the terminal_sessions row.
var PtyServiceService = exports.PtyServiceService = {
  createSession: {
    path: '/agentsam.runtime.v1.PtyService/CreateSession',
    requestStream: false,
    responseStream: false,
    requestType: pty_pb.CreatePtySessionRequest,
    responseType: pty_pb.CreatePtySessionResponse,
    requestSerialize: serialize_agentsam_runtime_v1_CreatePtySessionRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_CreatePtySessionRequest,
    responseSerialize: serialize_agentsam_runtime_v1_CreatePtySessionResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_CreatePtySessionResponse,
  },
  listSessions: {
    path: '/agentsam.runtime.v1.PtyService/ListSessions',
    requestStream: false,
    responseStream: false,
    requestType: pty_pb.ListPtySessionsRequest,
    responseType: pty_pb.ListPtySessionsResponse,
    requestSerialize: serialize_agentsam_runtime_v1_ListPtySessionsRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_ListPtySessionsRequest,
    responseSerialize: serialize_agentsam_runtime_v1_ListPtySessionsResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_ListPtySessionsResponse,
  },
  getSession: {
    path: '/agentsam.runtime.v1.PtyService/GetSession',
    requestStream: false,
    responseStream: false,
    requestType: pty_pb.PtySessionRef,
    responseType: pty_pb.PtySession,
    requestSerialize: serialize_agentsam_runtime_v1_PtySessionRef,
    requestDeserialize: deserialize_agentsam_runtime_v1_PtySessionRef,
    responseSerialize: serialize_agentsam_runtime_v1_PtySession,
    responseDeserialize: deserialize_agentsam_runtime_v1_PtySession,
  },
  closeSession: {
    path: '/agentsam.runtime.v1.PtyService/CloseSession',
    requestStream: false,
    responseStream: false,
    requestType: pty_pb.PtySessionRef,
    responseType: pty_pb.ClosePtySessionResponse,
    requestSerialize: serialize_agentsam_runtime_v1_PtySessionRef,
    requestDeserialize: deserialize_agentsam_runtime_v1_PtySessionRef,
    responseSerialize: serialize_agentsam_runtime_v1_ClosePtySessionResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_ClosePtySessionResponse,
  },
  readOutput: {
    path: '/agentsam.runtime.v1.PtyService/ReadOutput',
    requestStream: false,
    responseStream: false,
    requestType: pty_pb.ReadPtyOutputRequest,
    responseType: pty_pb.PtyOutput,
    requestSerialize: serialize_agentsam_runtime_v1_ReadPtyOutputRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_ReadPtyOutputRequest,
    responseSerialize: serialize_agentsam_runtime_v1_PtyOutput,
    responseDeserialize: deserialize_agentsam_runtime_v1_PtyOutput,
  },
  writeInput: {
    path: '/agentsam.runtime.v1.PtyService/WriteInput',
    requestStream: false,
    responseStream: false,
    requestType: pty_pb.WritePtyInputRequest,
    responseType: pty_pb.WritePtyInputResponse,
    requestSerialize: serialize_agentsam_runtime_v1_WritePtyInputRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_WritePtyInputRequest,
    responseSerialize: serialize_agentsam_runtime_v1_WritePtyInputResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_WritePtyInputResponse,
  },
  signal: {
    path: '/agentsam.runtime.v1.PtyService/Signal',
    requestStream: false,
    responseStream: false,
    requestType: pty_pb.SignalPtyRequest,
    responseType: pty_pb.SignalPtyResponse,
    requestSerialize: serialize_agentsam_runtime_v1_SignalPtyRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_SignalPtyRequest,
    responseSerialize: serialize_agentsam_runtime_v1_SignalPtyResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_SignalPtyResponse,
  },
  resize: {
    path: '/agentsam.runtime.v1.PtyService/Resize',
    requestStream: false,
    responseStream: false,
    requestType: pty_pb.ResizePtyRequest,
    responseType: pty_pb.ResizePtyResponse,
    requestSerialize: serialize_agentsam_runtime_v1_ResizePtyRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_ResizePtyRequest,
    responseSerialize: serialize_agentsam_runtime_v1_ResizePtyResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_ResizePtyResponse,
  },
  // Live attach, the gRPC form of the /v1/pty WebSocket. The first client
// message must be `attach`. Ending the stream detaches; only `close` kills.
attach: {
    path: '/agentsam.runtime.v1.PtyService/Attach',
    requestStream: true,
    responseStream: true,
    requestType: pty_pb.AttachPtyRequest,
    responseType: pty_pb.AttachPtyResponse,
    requestSerialize: serialize_agentsam_runtime_v1_AttachPtyRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_AttachPtyRequest,
    responseSerialize: serialize_agentsam_runtime_v1_AttachPtyResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_AttachPtyResponse,
  },
};

exports.PtyServiceClient = grpc.makeGenericClientConstructor(PtyServiceService, 'PtyService');
