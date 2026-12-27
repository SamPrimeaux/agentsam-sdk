// GENERATED CODE -- DO NOT EDIT!

'use strict';
var grpc = require('@grpc/grpc-js');
var runtime_pb = require('./runtime_pb.js');

function serialize_agentsam_runtime_v1_HealthRequest(arg) {
  if (!(arg instanceof runtime_pb.HealthRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.HealthRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_HealthRequest(buffer_arg) {
  return runtime_pb.HealthRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_HealthResult(arg) {
  if (!(arg instanceof runtime_pb.HealthResult)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.HealthResult');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_HealthResult(buffer_arg) {
  return runtime_pb.HealthResult.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_VerifyRequest(arg) {
  if (!(arg instanceof runtime_pb.VerifyRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.VerifyRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_VerifyRequest(buffer_arg) {
  return runtime_pb.VerifyRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_VerifyResult(arg) {
  if (!(arg instanceof runtime_pb.VerifyResult)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.VerifyResult');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_VerifyResult(buffer_arg) {
  return runtime_pb.VerifyResult.deserializeBinary(new Uint8Array(buffer_arg));
}


var RuntimeServiceService = exports.RuntimeServiceService = {
  health: {
    path: '/agentsam.runtime.v1.RuntimeService/Health',
    requestStream: false,
    responseStream: false,
    requestType: runtime_pb.HealthRequest,
    responseType: runtime_pb.HealthResult,
    requestSerialize: serialize_agentsam_runtime_v1_HealthRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_HealthRequest,
    responseSerialize: serialize_agentsam_runtime_v1_HealthResult,
    responseDeserialize: deserialize_agentsam_runtime_v1_HealthResult,
  },
  verify: {
    path: '/agentsam.runtime.v1.RuntimeService/Verify',
    requestStream: false,
    responseStream: false,
    requestType: runtime_pb.VerifyRequest,
    responseType: runtime_pb.VerifyResult,
    requestSerialize: serialize_agentsam_runtime_v1_VerifyRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_VerifyRequest,
    responseSerialize: serialize_agentsam_runtime_v1_VerifyResult,
    responseDeserialize: deserialize_agentsam_runtime_v1_VerifyResult,
  },
};

exports.RuntimeServiceClient = grpc.makeGenericClientConstructor(RuntimeServiceService, 'RuntimeService');
