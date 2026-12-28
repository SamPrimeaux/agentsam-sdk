// GENERATED CODE -- DO NOT EDIT!

'use strict';
var grpc = require('@grpc/grpc-js');
var device_pb = require('./device_pb.js');

function serialize_agentsam_runtime_v1_ActivateEnrollmentRequest(arg) {
  if (!(arg instanceof device_pb.ActivateEnrollmentRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ActivateEnrollmentRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ActivateEnrollmentRequest(buffer_arg) {
  return device_pb.ActivateEnrollmentRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_ActivateEnrollmentResponse(arg) {
  if (!(arg instanceof device_pb.ActivateEnrollmentResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ActivateEnrollmentResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ActivateEnrollmentResponse(buffer_arg) {
  return device_pb.ActivateEnrollmentResponse.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_BeginEnrollmentRequest(arg) {
  if (!(arg instanceof device_pb.BeginEnrollmentRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.BeginEnrollmentRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_BeginEnrollmentRequest(buffer_arg) {
  return device_pb.BeginEnrollmentRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_BeginEnrollmentResponse(arg) {
  if (!(arg instanceof device_pb.BeginEnrollmentResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.BeginEnrollmentResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_BeginEnrollmentResponse(buffer_arg) {
  return device_pb.BeginEnrollmentResponse.deserializeBinary(new Uint8Array(buffer_arg));
}


// Device key custody. Two boundaries, both public material only:
// there is deliberately no field anywhere for a private key.
//
// 1) Server enrollment (apps/local-studio/backend/worker/device-enrollment.js).
//    JSON names match the existing request/response bodies.
var DeviceEnrollmentServiceService = exports.DeviceEnrollmentServiceService = {
  begin: {
    path: '/agentsam.runtime.v1.DeviceEnrollmentService/Begin',
    requestStream: false,
    responseStream: false,
    requestType: device_pb.BeginEnrollmentRequest,
    responseType: device_pb.BeginEnrollmentResponse,
    requestSerialize: serialize_agentsam_runtime_v1_BeginEnrollmentRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_BeginEnrollmentRequest,
    responseSerialize: serialize_agentsam_runtime_v1_BeginEnrollmentResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_BeginEnrollmentResponse,
  },
  activate: {
    path: '/agentsam.runtime.v1.DeviceEnrollmentService/Activate',
    requestStream: false,
    responseStream: false,
    requestType: device_pb.ActivateEnrollmentRequest,
    responseType: device_pb.ActivateEnrollmentResponse,
    requestSerialize: serialize_agentsam_runtime_v1_ActivateEnrollmentRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_ActivateEnrollmentRequest,
    responseSerialize: serialize_agentsam_runtime_v1_ActivateEnrollmentResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_ActivateEnrollmentResponse,
  },
};

exports.DeviceEnrollmentServiceClient = grpc.makeGenericClientConstructor(DeviceEnrollmentServiceService, 'DeviceEnrollmentService');
