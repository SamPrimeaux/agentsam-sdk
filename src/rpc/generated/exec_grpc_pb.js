// GENERATED CODE -- DO NOT EDIT!

'use strict';
var grpc = require('@grpc/grpc-js');
var exec_pb = require('./exec_pb.js');

function serialize_agentsam_runtime_v1_ExecRequest(arg) {
  if (!(arg instanceof exec_pb.ExecRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ExecRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ExecRequest(buffer_arg) {
  return exec_pb.ExecRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_ExecResponse(arg) {
  if (!(arg instanceof exec_pb.ExecResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ExecResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ExecResponse(buffer_arg) {
  return exec_pb.ExecResponse.deserializeBinary(new Uint8Array(buffer_arg));
}


// Mirrors agentsamd POST /v1/exec (internal/execapi/exec.go).
// argv only: command is never a shell string.
var ExecServiceService = exports.ExecServiceService = {
  exec: {
    path: '/agentsam.runtime.v1.ExecService/Exec',
    requestStream: false,
    responseStream: false,
    requestType: exec_pb.ExecRequest,
    responseType: exec_pb.ExecResponse,
    requestSerialize: serialize_agentsam_runtime_v1_ExecRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_ExecRequest,
    responseSerialize: serialize_agentsam_runtime_v1_ExecResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_ExecResponse,
  },
};

exports.ExecServiceClient = grpc.makeGenericClientConstructor(ExecServiceService, 'ExecService');
