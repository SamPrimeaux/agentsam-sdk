// GENERATED CODE -- DO NOT EDIT!

'use strict';
var grpc = require('@grpc/grpc-js');
var filesystem_pb = require('./filesystem_pb.js');

function serialize_agentsam_runtime_v1_FileMutation(arg) {
  if (!(arg instanceof filesystem_pb.FileMutation)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.FileMutation');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_FileMutation(buffer_arg) {
  return filesystem_pb.FileMutation.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_HashResponse(arg) {
  if (!(arg instanceof filesystem_pb.HashResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.HashResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_HashResponse(buffer_arg) {
  return filesystem_pb.HashResponse.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_ListDirectoryRequest(arg) {
  if (!(arg instanceof filesystem_pb.ListDirectoryRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ListDirectoryRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ListDirectoryRequest(buffer_arg) {
  return filesystem_pb.ListDirectoryRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_ListDirectoryResponse(arg) {
  if (!(arg instanceof filesystem_pb.ListDirectoryResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ListDirectoryResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ListDirectoryResponse(buffer_arg) {
  return filesystem_pb.ListDirectoryResponse.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_MkdirRequest(arg) {
  if (!(arg instanceof filesystem_pb.MkdirRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.MkdirRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_MkdirRequest(buffer_arg) {
  return filesystem_pb.MkdirRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_PatchFileRequest(arg) {
  if (!(arg instanceof filesystem_pb.PatchFileRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.PatchFileRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_PatchFileRequest(buffer_arg) {
  return filesystem_pb.PatchFileRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_PathRef(arg) {
  if (!(arg instanceof filesystem_pb.PathRef)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.PathRef');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_PathRef(buffer_arg) {
  return filesystem_pb.PathRef.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_ReadFileRequest(arg) {
  if (!(arg instanceof filesystem_pb.ReadFileRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ReadFileRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ReadFileRequest(buffer_arg) {
  return filesystem_pb.ReadFileRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_ReadFileResponse(arg) {
  if (!(arg instanceof filesystem_pb.ReadFileResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.ReadFileResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_ReadFileResponse(buffer_arg) {
  return filesystem_pb.ReadFileResponse.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_RemoveRequest(arg) {
  if (!(arg instanceof filesystem_pb.RemoveRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.RemoveRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_RemoveRequest(buffer_arg) {
  return filesystem_pb.RemoveRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_RenameRequest(arg) {
  if (!(arg instanceof filesystem_pb.RenameRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.RenameRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_RenameRequest(buffer_arg) {
  return filesystem_pb.RenameRequest.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_StatResponse(arg) {
  if (!(arg instanceof filesystem_pb.StatResponse)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.StatResponse');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_StatResponse(buffer_arg) {
  return filesystem_pb.StatResponse.deserializeBinary(new Uint8Array(buffer_arg));
}

function serialize_agentsam_runtime_v1_WriteFileRequest(arg) {
  if (!(arg instanceof filesystem_pb.WriteFileRequest)) {
    throw new Error('Expected argument of type agentsam.runtime.v1.WriteFileRequest');
  }
  return Buffer.from(arg.serializeBinary());
}

function deserialize_agentsam_runtime_v1_WriteFileRequest(buffer_arg) {
  return filesystem_pb.WriteFileRequest.deserializeBinary(new Uint8Array(buffer_arg));
}


// Mirrors agentsamd /v1/fs/* (internal/fsapi). `expected_sha256` is the
// optimistic-concurrency guard; `base` scopes relative paths.
var FilesystemServiceService = exports.FilesystemServiceService = {
  list: {
    path: '/agentsam.runtime.v1.FilesystemService/List',
    requestStream: false,
    responseStream: false,
    requestType: filesystem_pb.ListDirectoryRequest,
    responseType: filesystem_pb.ListDirectoryResponse,
    requestSerialize: serialize_agentsam_runtime_v1_ListDirectoryRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_ListDirectoryRequest,
    responseSerialize: serialize_agentsam_runtime_v1_ListDirectoryResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_ListDirectoryResponse,
  },
  stat: {
    path: '/agentsam.runtime.v1.FilesystemService/Stat',
    requestStream: false,
    responseStream: false,
    requestType: filesystem_pb.PathRef,
    responseType: filesystem_pb.StatResponse,
    requestSerialize: serialize_agentsam_runtime_v1_PathRef,
    requestDeserialize: deserialize_agentsam_runtime_v1_PathRef,
    responseSerialize: serialize_agentsam_runtime_v1_StatResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_StatResponse,
  },
  read: {
    path: '/agentsam.runtime.v1.FilesystemService/Read',
    requestStream: false,
    responseStream: false,
    requestType: filesystem_pb.ReadFileRequest,
    responseType: filesystem_pb.ReadFileResponse,
    requestSerialize: serialize_agentsam_runtime_v1_ReadFileRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_ReadFileRequest,
    responseSerialize: serialize_agentsam_runtime_v1_ReadFileResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_ReadFileResponse,
  },
  hash: {
    path: '/agentsam.runtime.v1.FilesystemService/Hash',
    requestStream: false,
    responseStream: false,
    requestType: filesystem_pb.PathRef,
    responseType: filesystem_pb.HashResponse,
    requestSerialize: serialize_agentsam_runtime_v1_PathRef,
    requestDeserialize: deserialize_agentsam_runtime_v1_PathRef,
    responseSerialize: serialize_agentsam_runtime_v1_HashResponse,
    responseDeserialize: deserialize_agentsam_runtime_v1_HashResponse,
  },
  write: {
    path: '/agentsam.runtime.v1.FilesystemService/Write',
    requestStream: false,
    responseStream: false,
    requestType: filesystem_pb.WriteFileRequest,
    responseType: filesystem_pb.FileMutation,
    requestSerialize: serialize_agentsam_runtime_v1_WriteFileRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_WriteFileRequest,
    responseSerialize: serialize_agentsam_runtime_v1_FileMutation,
    responseDeserialize: deserialize_agentsam_runtime_v1_FileMutation,
  },
  create: {
    path: '/agentsam.runtime.v1.FilesystemService/Create',
    requestStream: false,
    responseStream: false,
    requestType: filesystem_pb.WriteFileRequest,
    responseType: filesystem_pb.FileMutation,
    requestSerialize: serialize_agentsam_runtime_v1_WriteFileRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_WriteFileRequest,
    responseSerialize: serialize_agentsam_runtime_v1_FileMutation,
    responseDeserialize: deserialize_agentsam_runtime_v1_FileMutation,
  },
  patch: {
    path: '/agentsam.runtime.v1.FilesystemService/Patch',
    requestStream: false,
    responseStream: false,
    requestType: filesystem_pb.PatchFileRequest,
    responseType: filesystem_pb.FileMutation,
    requestSerialize: serialize_agentsam_runtime_v1_PatchFileRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_PatchFileRequest,
    responseSerialize: serialize_agentsam_runtime_v1_FileMutation,
    responseDeserialize: deserialize_agentsam_runtime_v1_FileMutation,
  },
  mkdir: {
    path: '/agentsam.runtime.v1.FilesystemService/Mkdir',
    requestStream: false,
    responseStream: false,
    requestType: filesystem_pb.MkdirRequest,
    responseType: filesystem_pb.FileMutation,
    requestSerialize: serialize_agentsam_runtime_v1_MkdirRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_MkdirRequest,
    responseSerialize: serialize_agentsam_runtime_v1_FileMutation,
    responseDeserialize: deserialize_agentsam_runtime_v1_FileMutation,
  },
  rename: {
    path: '/agentsam.runtime.v1.FilesystemService/Rename',
    requestStream: false,
    responseStream: false,
    requestType: filesystem_pb.RenameRequest,
    responseType: filesystem_pb.FileMutation,
    requestSerialize: serialize_agentsam_runtime_v1_RenameRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_RenameRequest,
    responseSerialize: serialize_agentsam_runtime_v1_FileMutation,
    responseDeserialize: deserialize_agentsam_runtime_v1_FileMutation,
  },
  remove: {
    path: '/agentsam.runtime.v1.FilesystemService/Remove',
    requestStream: false,
    responseStream: false,
    requestType: filesystem_pb.RemoveRequest,
    responseType: filesystem_pb.FileMutation,
    requestSerialize: serialize_agentsam_runtime_v1_RemoveRequest,
    requestDeserialize: deserialize_agentsam_runtime_v1_RemoveRequest,
    responseSerialize: serialize_agentsam_runtime_v1_FileMutation,
    responseDeserialize: deserialize_agentsam_runtime_v1_FileMutation,
  },
};

exports.FilesystemServiceClient = grpc.makeGenericClientConstructor(FilesystemServiceService, 'FilesystemService');
